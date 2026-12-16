import * as grpc from "@grpc/grpc-js";
import { formatError } from "../../core/format-error.js";
import { getLogger } from "../../core/logger.js";
import type { CertificateIssuer } from "../../modules/gateway-certificates/index.js";
import {
  Secret,
  type SecretDiscoveryServiceServer,
} from "../../proto-gen/secret_discovery.gen.js";

const SECRET_TYPE_URL =
  "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.Secret";
/* UNIT_BOUNDARY_DESCRIPTION: how long before a leaf ends its stream sends the next one, so a gateway that runs for days never serves an expired certificate. */
const REFRESH_BEFORE_END_MS = 24 * 60 * 60 * 1000;
const MIN_REFRESH_MS = 60 * 1000;

export interface CertificateStreams {
  service: SecretDiscoveryServiceServer;
  endAll(): void;
}

// UNIT_BOUNDARY_DESCRIPTION: the endpoint a Restricted Agent's gateway asks for a serving certificate per host name, as Envoy's secret discovery stream. The gateway opens one stream per name and keeps it open; the endpoint answers with the certificate and its key, and sends a fresh one on the same stream before the first ends. The Agent is read from the authority the gateway dialled, as the egress check reads it. A name the issuer refuses gets no answer and the stream stays open: the gateway then ends the agent's handshake at its own deadline, and an answer or an error would only make it ask again. The key is never logged.
export function createCertificateStreams(deps: {
  agentFromAuthority(authority: string): string | null;
  issuer: CertificateIssuer;
}): CertificateStreams {
  const open = new Set<() => void>();
  return {
    service: {
      streamSecrets(call) {
        const authority = call.getHost();
        const agentId = deps.agentFromAuthority(authority);
        if (!agentId) {
          getLogger().warn({ authority }, "gateway_certificates.refused");
          call.emit("error", {
            code: grpc.status.PERMISSION_DENIED,
            details: `unable to derive instance from :authority='${authority}'`,
          });
          return;
        }
        let version = 0;
        let names: string[] = [];
        let refresh: NodeJS.Timeout | null = null;
        let ended = false;
        const end = () => {
          if (ended) return;
          ended = true;
          open.delete(end);
          if (refresh) clearTimeout(refresh);
          call.end();
        };
        open.add(end);

        const send = async () => {
          const asked = names;
          const resources: { typeUrl: string; value: Uint8Array }[] = [];
          let earliestEnd = Number.POSITIVE_INFINITY;
          for (const name of asked) {
            const result = await deps.issuer.issue(agentId, name);
            if (!result.ok) {
              getLogger().warn(
                { agentId, name: name.slice(0, 253), reason: result.reason },
                "gateway_certificates.not_issued",
              );
              continue;
            }
            getLogger().info({ agentId, name }, "gateway_certificates.issued");
            earliestEnd = Math.min(
              earliestEnd,
              result.certificate.notAfter.getTime(),
            );
            resources.push({
              typeUrl: SECRET_TYPE_URL,
              value: Secret.encode({
                name,
                tlsCertificate: {
                  certificateChain: {
                    inlineBytes: Buffer.from(result.certificate.chainPem),
                  },
                  privateKey: {
                    inlineBytes: Buffer.from(result.certificate.keyPem),
                  },
                },
              }).finish(),
            });
          }
          if (ended || asked !== names || resources.length === 0) return;
          version += 1;
          call.write({
            versionInfo: String(version),
            resources,
            typeUrl: SECRET_TYPE_URL,
            nonce: String(version),
          });
          if (refresh) clearTimeout(refresh);
          refresh = setTimeout(
            () => void send().catch(failed),
            Math.max(
              MIN_REFRESH_MS,
              earliestEnd - Date.now() - REFRESH_BEFORE_END_MS,
            ),
          );
          refresh.unref();
        };
        const failed = (err: unknown) =>
          getLogger().error(
            { agentId, err: formatError(err) },
            "gateway_certificates.failed",
          );

        call.on("data", (request) => {
          if (request.errorDetail) {
            getLogger().warn(
              {
                agentId,
                names: request.resourceNames.slice(0, 5),
                detail: request.errorDetail.message.slice(0, 300),
              },
              "gateway_certificates.rejected_by_gateway",
            );
            return;
          }
          const same =
            request.resourceNames.length === names.length &&
            request.resourceNames.every((name: string) => names.includes(name));
          if (same && version > 0) return;
          names = [...request.resourceNames];
          void send().catch(failed);
        });
        call.on("end", end);
        call.on("error", end);
        call.on("cancelled", end);
      },
    },
    endAll() {
      for (const end of [...open]) end();
    },
  };
}
