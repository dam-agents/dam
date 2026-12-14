import { connect as tlsConnect } from "node:tls";
import type { ClusterCaProbe } from "api-server-api";
import {
  isIpLiteral,
  parseClusterEndpoint,
} from "../domain/kubernetes-contributions.js";
import {
  RefusedTarget,
  connectLookup,
  refusedTargetReason,
} from "./refused-target.js";

const PROBE_TIMEOUT_MS = 5000;

const RECOGNIZED_TLS_ERROR_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_SIGNATURE_FAILURE",
  "CERT_UNTRUSTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPROTO",
]);

function probeErrorReason(err: Error, tcpConnected: boolean): string {
  if (err instanceof RefusedTarget) return err.message;
  const code = (err as { code?: unknown }).code;
  const knownCode =
    typeof code === "string" && RECOGNIZED_TLS_ERROR_CODES.has(code)
      ? code
      : undefined;
  const base = tcpConnected ? "TLS handshake failed" : "connection failed";
  return knownCode ? `${base} (${knownCode})` : base;
}

export async function probeClusterCa(
  host: string,
  refuse: (
    host: string,
    deadline: AbortSignal,
  ) => Promise<string | null> = refusedTargetReason,
): Promise<ClusterCaProbe> {
  let parsed: { host: string; port?: number };
  try {
    parsed = parseClusterEndpoint(host);
  } catch (err) {
    return {
      reachable: false,
      trusted: false,
      error: err instanceof Error ? err.message : "invalid host",
    };
  }
  const hostname = parsed.host;
  const port = parsed.port ?? 443;
  const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const refused = await refuse(hostname, deadline);
  if (refused !== null)
    return { reachable: false, trusted: false, error: refused };
  return new Promise<ClusterCaProbe>((resolve) => {
    let settled = false;
    let tcpConnected = false;
    const done = (r: ClusterCaProbe) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(r);
    };

    const socket = tlsConnect(
      {
        host: hostname,
        port,
        servername: isIpLiteral(hostname) ? undefined : hostname,
        lookup: connectLookup,
        timeout: PROBE_TIMEOUT_MS,
      },
      () => done({ reachable: true, trusted: true }),
    );

    socket.on("connect", () => {
      tcpConnected = true;
    });
    socket.on("timeout", () =>
      done({
        reachable: tcpConnected,
        trusted: false,
        error: tcpConnected
          ? "TLS handshake timed out"
          : "connection timed out",
      }),
    );
    socket.on("error", (err: Error) =>
      done({
        reachable: tcpConnected,
        trusted: false,
        error: probeErrorReason(err, tcpConnected),
      }),
    );
  });
}
