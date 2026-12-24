import * as grpc from "@grpc/grpc-js";
import { match } from "ts-pattern";
import type {
  ExtAuthzDecision,
  ExtAuthzGate,
  GatewayBody,
  InjectedCredential,
} from "../../modules/approvals/compose.js";
import {
  parseSpendMetadata,
  SPEND_METADATA_NAMESPACE,
  type SpendIngest,
} from "../../modules/spend/index.js";
import { securityLog } from "../../core/security-log.js";
import {
  CONNECTION_EGRESS_ADDRESS_HEADER,
  canonicalEgressHost,
  stripConnectionEgressPrefix,
} from "api-server-api";
import {
  AuthorizationService,
  type AuthorizationServer,
  type CheckResponse,
} from "../../proto-gen/external_auth.gen.js";
import { AccessLogServiceService } from "../../proto-gen/accesslog.gen.js";
import { createSpendRecordStreams } from "./spend-records.js";
import { SecretDiscoveryServiceService } from "../../proto-gen/secret_discovery.gen.js";
import type { CertificateIssuer } from "../../modules/gateway-certificates/index.js";
import { createCertificateStreams } from "./certificates.js";

/* UNIT_BOUNDARY_DESCRIPTION: the issuer of a server started with none: it signs for no gateway. */
const NO_CERTIFICATES: CertificateIssuer = {
  issue: async () => ({ ok: false, reason: "no-authority" }),
};

const GRPC_STATUS_OK = 0;
const GRPC_STATUS_PERMISSION_DENIED = 7;

// UNIT_BOUNDARY_DESCRIPTION: the largest Check the server takes: a gateway sends a model call's whole body when web search control is on, up to 32 MiB, the Messages API's own limit, and a request's whole body to a host whose Connection can be read only, up to 4 MiB; the request's attributes ride beside it.
const MAX_CHECK_BYTES = 33 << 20;
const PARTIAL_BODY_HEADER = "x-envoy-auth-partial-body";

// UNIT_BOUNDARY_DESCRIPTION: where the route a request took names the Connection credentials the gateway injects on it: `<connection>=<key>` entries, comma-separated, with an empty key for a Connection's own Secret. An empty value injects none.
const CREDENTIALS_CONTEXT_KEY = "platform.credentials";
const CREDENTIAL_ENTRY = /^([A-Za-z0-9._~-]+)=([A-Za-z0-9._-]*)$/u;

export interface ExtAuthzGrpcAppDeps {
  port: number;
  holdSeconds: number;
  gate: ExtAuthzGate;
  spend: SpendIngest;
  certificates?: CertificateIssuer;
  releaseName: string;
}

export async function startExtAuthzGrpcApp(
  deps: ExtAuthzGrpcAppDeps,
): Promise<{ port: number; stop(deadlineMs: number): Promise<void> }> {
  const server = new grpc.Server({
    "grpc.keepalive_time_ms": Math.min(60_000, deps.holdSeconds * 1000),
    "grpc.keepalive_timeout_ms": 20_000,
    "grpc.keepalive_permit_without_calls": 1,
    "grpc.max_receive_message_length": MAX_CHECK_BYTES,
  });

  const expectedPrefix = `${deps.releaseName}-extauthz-`;
  const spendRecords = createSpendRecordStreams({
    agentFromAuthority: (authority) =>
      parseInstanceFromAuthority(authority, expectedPrefix),
    ingest: deps.spend,
  });

  const certificates = createCertificateStreams({
    agentFromAuthority: (authority) =>
      parseInstanceFromAuthority(authority, expectedPrefix),
    issuer: deps.certificates ?? NO_CERTIFICATES,
  });

  const impl: AuthorizationServer = {
    check: async (call, callback) => {
      try {
        const authority = call.getHost();
        const agentId = parseInstanceFromAuthority(authority, expectedPrefix);
        if (!agentId) {
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: null,
            actorKind: "agent",
            surface: "ext-authz",
            decision: "deny",
            reason: "unparsable-authority",
            detail: { authority },
          });
          callback(
            null,
            denied(`unable to derive instance from :authority='${authority}'`),
          );
          return;
        }

        const sentHttp = call.request.attributes?.request?.http;
        const raw = sentHttp?.headerMap
          ? readRawHeaders(sentHttp.headerMap.headers)
          : null;
        const httpReq =
          sentHttp && raw ? { ...sentHttp, headers: raw.headers } : sentHttp;
        const sni = call.request.attributes?.tlsSession?.sni ?? null;
        const rawHost = httpReq?.host || sni;
        const host = rawHost ? stripPort(rawHost) : null;
        const method = httpReq?.method?.toUpperCase() || "*";
        const tls =
          !httpReq || method === "CONNECT" || httpReq.scheme === "https";
        const portText = rawHost?.slice(host?.length ?? 0).replace(/^:/, "");
        const port = !portText
          ? tls
            ? 443
            : 80
          : /^\d{1,5}$/.test(portText)
            ? Number(portText)
            : 0;
        if (!host || port < 1 || port > 65535) {
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: null,
            actorKind: "agent",
            surface: "ext-authz",
            agentId,
            decision: "deny",
            reason: "missing-host",
          });
          callback(null, denied("missing or malformed host/sni"));
          return;
        }

        // UNIT_BOUNDARY_DESCRIPTION: the gateway picks the chain and its credential by the TLS server name, and the agent writes the Host header. A Check that names both must name one host, or the agent would have its request judged under one host's rules and forwarded with another host's credential.
        if (
          sni &&
          httpReq?.host &&
          canonicalEgressHost(sni) !== canonicalEgressHost(host)
        ) {
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: null,
            actorKind: "agent",
            surface: "ext-authz",
            agentId,
            decision: "deny",
            reason: "host-sni-mismatch",
            detail: { host, sni },
          });
          callback(null, denied("Host and TLS server name disagree"));
          return;
        }

        const injects = injectedCredentialsOf(
          sentHttp !== undefined,
          call.request.attributes?.contextExtensions,
        );
        if (injects === "malformed") {
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: null,
            actorKind: "agent",
            surface: "ext-authz",
            agentId,
            target: host,
            decision: "deny",
            reason: "malformed-credentials",
          });
          callback(null, denied("malformed credentials context"));
          return;
        }

        const meter =
          call.request.attributes?.metadataContext?.filterMetadata[
            SPEND_METADATA_NAMESPACE
          ];
        const spend = parseSpendMetadata(meter);
        const cancelled = new AbortController();
        if (call.cancelled) cancelled.abort();
        else call.once("cancelled", () => cancelled.abort());
        const decision = await deps.gate.gateRequest({
          agentId,
          host,
          port,
          tls,
          method,
          path: httpReq?.path ? stripConnectionEgressPrefix(httpReq.path) : "*",
          whole: raw
            ? {
                readable:
                  raw.readable &&
                  stripConnectionEgressPrefix(httpReq?.path ?? "") ===
                    (httpReq?.path ?? ""),
              }
            : undefined,
          modelCall: meter
            ? { sessionId: spend?.sessionId ?? null }
            : undefined,
          body: httpReq ? gatewayBodyOf(httpReq) : undefined,
          headers: httpReq?.headers,
          connectionId:
            httpReq?.headers[CONNECTION_EGRESS_ADDRESS_HEADER] ?? null,
          tlsHost: sni ? stripPort(sni) : null,
          injects,
          signal: cancelled.signal,
          spendCall: spend && {
            callId: spend.callId,
            connectionId: spend.connectionId,
            providers: spend.providers,
            sessionId: spend.sessionId,
            harness: spend.harness,
            routerCallId: spend.routerCallId,
            dialect: spend.dialect,
          },
        });
        callback(null, checkResponseOf(decision));
      } catch (err) {
        securityLog("error", "egress.decision", {
          category: "egress",
          actor: null,
          actorKind: "agent",
          surface: "ext-authz",
          decision: "deny",
          result: "failure",
          reason: "internal-error",
          detail: { error: err instanceof Error ? err.message : "unknown" },
        });
        callback(
          null,
          denied(err instanceof Error ? err.message : "internal error"),
        );
      }
    },
  };

  server.addService(AuthorizationService, impl);
  server.addService(AccessLogServiceService, spendRecords.service);
  server.addService(SecretDiscoveryServiceService, certificates.service);

  const port = await new Promise<number>((res, rej) => {
    server.bindAsync(
      `0.0.0.0:${deps.port}`,
      grpc.ServerCredentials.createInsecure(),
      (err, boundPort) => {
        if (err) {
          rej(err);
          return;
        }
        process.stderr.write(
          `ext-authz gRPC listening on 0.0.0.0:${boundPort}\n`,
        );
        res(boundPort);
      },
    );
  });

  const stop = async (deadlineMs: number) => {
    const drained = new Promise<boolean>((res) =>
      server.tryShutdown(() => res(true)),
    );
    spendRecords.endAll();
    certificates.endAll();
    const deadline = new Promise<boolean>((res) =>
      setTimeout(() => res(false), deadlineMs).unref(),
    );
    if (!(await Promise.race([drained, deadline]))) server.forceShutdown();
  };
  return { port, stop };
}

function parseInstanceFromAuthority(
  authority: string,
  expectedPrefix: string,
): string | null {
  if (!authority) return null;
  const stripped = stripPort(authority);
  const firstLabel = stripped.split(".")[0] ?? "";
  if (!firstLabel.startsWith(expectedPrefix)) return null;
  const id = firstLabel.slice(expectedPrefix.length);
  return id || null;
}

// UNIT_BOUNDARY_DESCRIPTION: the body a Check carries, as the gateway sent it. Only a gateway that reads bodies fills it, and the agent can set any header but never the body field, so an empty body on a request whose length headers say it has one is a body the gateway did not read. A body shorter than its declared length, or one Envoy marks as partial, was read in part.
const headerDecoder = new TextDecoder("utf-8", { fatal: true });

// UNIT_BOUNDARY_DESCRIPTION: the headers of a check that carries them raw, as one value per name: lines of one name are joined with a comma, as the gateway joins them on a chain that does not send them raw. `readable` is false when a value is not UTF-8 text: such a value cannot be shown to a person as the bytes the upstream gets.
export function readRawHeaders(
  lines: readonly { key: string; value: string; rawValue: Uint8Array }[],
): { headers: Record<string, string>; readable: boolean } {
  const headers: Record<string, string> = {};
  let readable = true;
  for (const line of lines) {
    let value = line.value;
    if (line.rawValue.length > 0) {
      try {
        value = headerDecoder.decode(line.rawValue);
      } catch {
        readable = false;
        value = Buffer.from(line.rawValue).toString("latin1");
      }
    }
    const name = line.key.toLowerCase();
    headers[name] = name in headers ? `${headers[name]},${value}` : value;
  }
  return { headers, readable };
}

export function gatewayBodyOf(httpReq: {
  headers: Record<string, string>;
  rawBody: Uint8Array;
}): GatewayBody {
  const bytes = httpReq.rawBody;
  const length = httpReq.headers["content-length"];
  const chunked = httpReq.headers["transfer-encoding"] !== undefined;
  if (bytes.length === 0)
    return {
      sent: false,
      declared: chunked || (length !== undefined && Number(length) !== 0),
    };
  return {
    sent: true,
    partial:
      httpReq.headers[PARTIAL_BODY_HEADER] === "true" ||
      (length !== undefined && Number(length) !== bytes.length),
    bytes,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the Connection credentials the gateway says it injects on a request. A connection it passes on without opening takes no credential, so it injects none. An opened request with no such context comes from a gateway rendered before it said so, and reads as null. A value that is not a well-formed list is malformed, and the caller refuses it.
export function injectedCredentialsOf(
  opened: boolean,
  context: Readonly<Record<string, string>> | undefined,
): readonly InjectedCredential[] | null | "malformed" {
  if (!opened) return [];
  const value = context?.[CREDENTIALS_CONTEXT_KEY];
  if (value === undefined) return null;
  if (value === "") return [];
  const injects: InjectedCredential[] = [];
  for (const entry of value.split(",")) {
    const found = CREDENTIAL_ENTRY.exec(entry);
    if (!found?.[1]) return "malformed";
    injects.push({ connectionId: found[1], key: found[2] || null });
  }
  return injects;
}

function stripPort(host: string): string {
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end === -1 ? host : host.slice(0, end + 1);
  }
  const idx = host.lastIndexOf(":");
  return idx === -1 ? host : host.slice(0, idx);
}

function denied(message: string): CheckResponse {
  return {
    status: { code: GRPC_STATUS_PERMISSION_DENIED, message },
    deniedResponse: undefined,
  };
}

function checkResponseOf(decision: ExtAuthzDecision): CheckResponse {
  return match(decision)
    .with("allow", () => ({
      status: { code: GRPC_STATUS_OK, message: "" },
      deniedResponse: undefined,
    }))
    .with("deny", () => denied("policy denied"))
    .with({ verdict: "refuse" }, ({ basis, response }) => ({
      status: {
        code: GRPC_STATUS_PERMISSION_DENIED,
        message: basis === "spend" ? "spend limit" : "policy denied",
      },
      deniedResponse: {
        status: { code: response.status },
        headers: Object.entries(response.headers).map(([key, value]) => ({
          header: { key, value, rawValue: new Uint8Array() },
        })),
        body: response.body,
      },
    }))
    .exhaustive();
}
