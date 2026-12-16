import { createHash } from "node:crypto";
import { SESSION_REF_HEADER, SESSION_TOKEN_HEADER } from "agent-runtime-api";
import type { EgressRequestContent } from "api-server-api";
import type { GatewayBody } from "./check-body.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

/* UNIT_BOUNDARY_DESCRIPTION: the names the gateway writes itself on the way to the check. The gateway removes these three headers from the request it sends on, so a value the agent wrote under one of them never leaves. Every other header is shown, but the Session's own two, below. */
const GATEWAY_HEADER =
  /^(:|x-envoy-auth-partial-body$|x-forwarded-proto$|x-request-id$)/;

/* UNIT_BOUNDARY_DESCRIPTION: the two headers a Session's own MCP entries carry, its reference and its token. The gateway removes both from every request it reads, so neither leaves, and neither is part of what the owner is shown, of the stored content or of the key. */
const SESSION_HEADERS: ReadonlySet<string> = new Set([
  SESSION_REF_HEADER,
  SESSION_TOKEN_HEADER,
]);

const notShown = (name: string) =>
  GATEWAY_HEADER.test(name) || SESSION_HEADERS.has(name);

/* UNIT_BOUNDARY_DESCRIPTION: the most of a body the gateway hands to the check. A body of this size may be the start of a longer one, so it is not shown as whole. */
const BODY_LIMIT_BYTES = 64 << 10;

export type ShownRequest =
  | { kind: "whole"; key: string; content: EgressRequestContent }
  | { kind: "too-large" }
  | { kind: "stream" }
  | { kind: "unseen" };

// UNIT_BOUNDARY_DESCRIPTION: a request as its owner is shown it before answering, or why it cannot be shown. `whole` carries every header the agent sent and the whole body, with a key that is a digest of all of it and of the method and address, so two requests share a key only when they are the same request. `too-large` is a request whose body the gateway sent in part, or declared and did not send: an answer to it would cover bytes nobody read. `stream` is a request that asks to change the connection's protocol, such as a WebSocket: what follows it is no request, and no approval would cover it. `unseen` is a request the gateway did not decrypt, or one that came over a chain that hands the check no body, so what it carries is not known.
export function shownRequestOf(input: {
  method: string;
  host: string;
  port: number;
  path: string;
  headers: Readonly<Record<string, string>> | undefined;
  body: GatewayBody | undefined;
  decrypted: boolean;
}): ShownRequest {
  if (
    !input.decrypted ||
    !input.headers ||
    input.method === "*" ||
    input.method === "CONNECT"
  )
    return { kind: "unseen" };
  if (
    Object.keys(input.headers).some((name) => name.toLowerCase() === "upgrade")
  )
    return { kind: "stream" };
  if (input.body?.sent === false && input.body.declared)
    return { kind: "too-large" };
  if (input.body?.sent && input.body.partial) return { kind: "too-large" };
  const bytes = input.body?.sent ? input.body.bytes : new Uint8Array();
  if (bytes.length >= BODY_LIMIT_BYTES) return { kind: "too-large" };
  const headers = Object.entries(input.headers)
    .filter(([name]) => !notShown(name.toLowerCase()))
    .map(([name, value]): [string, string] => [name.toLowerCase(), value])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        input.method,
        input.host,
        input.port,
        input.path,
        headers,
      ]),
    )
    .update("\0")
    .update(bytes)
    .digest("hex");
  return {
    kind: "whole",
    key,
    content: { headers, body: bodyOf(bytes), bodyBytes: bytes.length },
  };
}

function bodyOf(bytes: Uint8Array): EgressRequestContent["body"] {
  if (bytes.length === 0) return null;
  try {
    return { text: decoder.decode(bytes) };
  } catch {
    return { base64: Buffer.from(bytes).toString("base64") };
  }
}
