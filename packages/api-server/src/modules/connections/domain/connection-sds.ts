import { DEFAULT_ENV_PLACEHOLDER } from "api-server-api";
import type { Contribution } from "api-server-api";

export const CONNECTION_TOKEN_PLACEHOLDER = DEFAULT_ENV_PLACEHOLDER;

export const UPSTREAM_CA_SECRET_FIELD = "upstream-ca.crt";

export const AWS_CREDENTIALS_SECRET_FIELD = "aws-credentials";

export function sdsFileKeyForHost(host: string): string {
  const slug = Buffer.from(host, "utf8").toString("base64url");
  return `host-${slug}.sds.yaml`;
}

function sdsFileKeyForInjection(c: {
  host: string;
  headerName: string;
  queryParamName?: string;
}): string {
  if (!c.queryParamName) return sdsFileKeyForHost(c.host);
  const slug = Buffer.from(`${c.host}\n${c.headerName}`, "utf8").toString(
    "base64url",
  );
  return `host-${slug}.sds.yaml`;
}

function sdsYamlContent(inlineString: string): string {
  return [
    "resources:",
    '- "@type": type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.Secret',
    "  name: credential",
    "  generic_secret:",
    "    secret:",
    `      inline_string: ${JSON.stringify(inlineString)}`,
    "",
  ].join("\n");
}

export function buildConnectionSdsFields(
  contributions: Contribution[],
  accessToken: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of contributions) {
    if (c.kind !== "egress-inject") continue;
    const encoded =
      c.encoding === "basic-x-access-token"
        ? Buffer.from(`x-access-token:${accessToken}`, "utf8").toString(
            "base64",
          )
        : accessToken;
    const inlineString = c.queryParamName
      ? accessToken
      : c.valueFormat.replaceAll("{value}", encoded);
    out[sdsFileKeyForInjection(c)] = sdsYamlContent(inlineString);
  }
  return out;
}

// UNIT_BOUNDARY_DESCRIPTION: the Secret fields for injections added to a Connection after its token was written. Each copies the field of an injection the Connection already has with the same header format and encoding, since every injection of a Connection carries the one token; an added injection with no such twin gets no field until the next token write.
export function sdsFieldsForAddedInjections(
  current: readonly Contribution[],
  added: readonly Contribution[],
  fields: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of added) {
    if (c.kind !== "egress-inject" || c.queryParamName) continue;
    const twin = current.find(
      (e) =>
        e.kind === "egress-inject" &&
        !e.queryParamName &&
        e.valueFormat === c.valueFormat &&
        e.encoding === c.encoding &&
        fields[sdsFileKeyForHost(e.host)] !== undefined,
    );
    if (twin?.kind !== "egress-inject") continue;
    out[sdsFileKeyForHost(c.host)] = fields[sdsFileKeyForHost(twin.host)]!;
  }
  return out;
}

// UNIT_BOUNDARY_DESCRIPTION: the annotations of a per-Connection Secret, which tell the gateway how to build each host's chain. An entry of a host in `checkBodyHosts` carries `checkBody`, so the gateway sends every request's whole body to that host with its ext_authz check, where a read-only Connection's tool calls are refused.
export function connectionSecretAnnotations(
  contributions: Contribution[],
  checkBodyHosts: readonly string[],
): Record<string, string> {
  const injectionHosts = contributions
    .filter(
      (c): c is Extract<Contribution, { kind: "egress-inject" }> =>
        c.kind === "egress-inject",
    )
    .map((c) => ({
      host: c.host,
      ...(c.pathPattern ? { pathPattern: c.pathPattern } : {}),
      ...(c.pathRewrites ? { pathRewrites: c.pathRewrites } : {}),
      headerName: c.headerName,
      valueFormat: c.valueFormat,
      ...(c.encoding ? { encoding: c.encoding } : {}),
      ...(c.queryParamName ? { queryParamName: c.queryParamName } : {}),
      ...(c.http2 ? { http2: c.http2 } : {}),
      ...(c.port ? { port: c.port } : {}),
      ...(c.upgrades ? { upgrades: c.upgrades } : {}),
      ...(c.upstreamCa ? { caKey: UPSTREAM_CA_SECRET_FIELD } : {}),
      sdsKey: sdsFileKeyForInjection(c),
      ...(checkBodyHosts.includes(c.host) ? { checkBody: true } : {}),
    }));

  const signingHosts = contributions
    .filter(
      (c): c is Extract<Contribution, { kind: "egress-sign" }> =>
        c.kind === "egress-sign",
    )
    .map((c) => ({
      host: c.host,
      ...(c.port ? { port: c.port } : {}),
      ...(c.pathPattern ? { pathPattern: c.pathPattern } : {}),
      signing: {
        region: c.region,
        service: c.service,
        credentialsKey: AWS_CREDENTIALS_SECRET_FIELD,
      },
    }));

  const entries = [...injectionHosts, ...signingHosts];
  const out: Record<string, string> = {};
  if (entries.length > 0) {
    out["agent-platform.ai/injection-hosts"] = JSON.stringify(entries);
  }
  return out;
}
