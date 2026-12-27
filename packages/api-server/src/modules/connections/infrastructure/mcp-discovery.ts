import { outboundFetch, type OutboundFetch } from "./outbound-fetch.js";

export interface DiscoveredMcpAuth {
  source: "protected-resource" | "authorization-server";
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  clientIdMetadataDocumentSupported?: boolean;
  scopes?: string[];
}

interface AuthServerMetadata {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
  client_id_metadata_document_supported?: boolean;
  grant_types_supported?: string[];
}

interface ProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
}

function protectedResourceCandidates(mcpUrl: URL): string[] {
  const originWellKnown = `${mcpUrl.protocol}//${mcpUrl.host}/.well-known/oauth-protected-resource`;
  const resourcePath = mcpUrl.pathname.replace(/\/$/, "");
  return resourcePath
    ? [`${originWellKnown}${resourcePath}`, originWellKnown]
    : [originWellKnown];
}

function canonicalResource(url: URL): string {
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export class DiscoveryEndpointCredentialsError extends Error {
  readonly field: string;

  constructor(field: string) {
    super(`OAuth metadata ${field} must not contain embedded credentials`);
    this.name = "DiscoveryEndpointCredentialsError";
    this.field = field;
  }
}

function hasUrlCredentials(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
}

export async function discoverMcpAuth(
  mcpUrl: URL,
  fetchImpl: OutboundFetch = outboundFetch,
): Promise<DiscoveredMcpAuth | null> {
  if (mcpUrl.username !== "" || mcpUrl.password !== "") {
    throw new Error("MCP URL must not contain embedded credentials");
  }
  const base = `${mcpUrl.protocol}//${mcpUrl.host}`;
  const expectedResource = canonicalResource(mcpUrl);
  let credentialError: DiscoveryEndpointCredentialsError | null = null;

  for (const candidate of protectedResourceCandidates(mcpUrl)) {
    try {
      const res = await fetchImpl(candidate, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as ProtectedResourceMetadata;
      if (data.resource !== undefined) {
        if (typeof data.resource !== "string") continue;
        const resourceUrl = new URL(data.resource);
        if (resourceUrl.username || resourceUrl.password) {
          credentialError ??= new DiscoveryEndpointCredentialsError("resource");
          continue;
        }
        const declaredResource = canonicalResource(resourceUrl);
        const originCandidate =
          candidate === `${base}/.well-known/oauth-protected-resource`;
        const matchesResource =
          declaredResource === expectedResource ||
          (originCandidate && declaredResource === mcpUrl.origin);
        if (
          resourceUrl.hash ||
          (resourceUrl.search && resourceUrl.search !== mcpUrl.search) ||
          !matchesResource
        )
          continue;
      }
      const asUrl = data.authorization_servers?.[0];
      if (asUrl) {
        const meta = await fetchAuthServerMetadata(asUrl, fetchImpl);
        if (meta) {
          return {
            ...meta,
            source: "protected-resource",
            resource: data.resource ?? expectedResource,
            ...(data.scopes_supported !== undefined
              ? { scopes: data.scopes_supported }
              : {}),
          };
        }
      }
    } catch (err) {
      if (err instanceof DiscoveryEndpointCredentialsError) {
        credentialError ??= err;
      }
    }
  }

  try {
    const metadata = await fetchAuthServerMetadata(base, fetchImpl);
    if (metadata) {
      return {
        ...metadata,
        source: "authorization-server",
        resource: expectedResource,
      };
    }
  } catch (err) {
    if (err instanceof DiscoveryEndpointCredentialsError) {
      credentialError ??= err;
    }
  }

  if (credentialError !== null) throw credentialError;
  return null;
}

function wellKnownCandidates(asUrl: string): string[] {
  return [
    `${asUrl.replace(/\/$/, "")}/.well-known/oauth-authorization-server`,
    `${asUrl.replace(/\/$/, "")}/.well-known/openid-configuration`,
  ];
}

function isCleanHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

async function fetchAuthServerMetadata(
  asUrl: string,
  fetchImpl: OutboundFetch,
): Promise<Omit<DiscoveredMcpAuth, "resource" | "scopes" | "source"> | null> {
  if (hasUrlCredentials(asUrl)) {
    throw new DiscoveryEndpointCredentialsError("authorization_servers");
  }
  if (!isCleanHttpUrl(asUrl)) return null;
  let credentialField: string | null = null;
  for (const url of wellKnownCandidates(asUrl)) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const data = (await res.json()) as AuthServerMetadata;
      const badField = hasUrlCredentials(data.authorization_endpoint)
        ? "authorization_endpoint"
        : hasUrlCredentials(data.token_endpoint)
          ? "token_endpoint"
          : hasUrlCredentials(data.registration_endpoint)
            ? "registration_endpoint"
            : null;
      if (badField !== null) {
        credentialField ??= badField;
        continue;
      }
      if (
        isCleanHttpUrl(data.authorization_endpoint) &&
        isCleanHttpUrl(data.token_endpoint) &&
        (data.registration_endpoint === undefined ||
          isCleanHttpUrl(data.registration_endpoint))
      ) {
        return {
          authorizationEndpoint: data.authorization_endpoint,
          tokenEndpoint: data.token_endpoint,
          ...(data.registration_endpoint
            ? { registrationEndpoint: data.registration_endpoint }
            : {}),
          ...(data.client_id_metadata_document_supported === true
            ? { clientIdMetadataDocumentSupported: true }
            : {}),
        };
      }
    } catch {}
  }
  if (credentialField !== null) {
    throw new DiscoveryEndpointCredentialsError(credentialField);
  }
  return null;
}

export interface DiscoveredIssuerMetadata {
  tokenEndpoint: string;
  grantTypesSupported?: string[];
}

export async function discoverIssuerMetadata(
  issuerUrl: string,
  fetchImpl: OutboundFetch = outboundFetch,
): Promise<DiscoveredIssuerMetadata | null> {
  if (hasUrlCredentials(issuerUrl)) {
    throw new DiscoveryEndpointCredentialsError("issuer");
  }
  if (!isCleanHttpUrl(issuerUrl)) return null;
  let credentialField: string | null = null;
  for (const url of wellKnownCandidates(issuerUrl)) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const data = (await res.json()) as AuthServerMetadata;
      if (hasUrlCredentials(data.token_endpoint)) {
        credentialField ??= "token_endpoint";
        continue;
      }
      if (isCleanHttpUrl(data.token_endpoint)) {
        return {
          tokenEndpoint: data.token_endpoint,
          ...(data.grant_types_supported
            ? { grantTypesSupported: data.grant_types_supported }
            : {}),
        };
      }
    } catch {}
  }
  if (credentialField !== null) {
    throw new DiscoveryEndpointCredentialsError(credentialField);
  }
  return null;
}

export interface DiscoveredIssuer extends DiscoveredIssuerMetadata {
  issuerUrl: string;
}

export async function discoverIssuerFromResourceHost(
  origin: string,
  fetchImpl: OutboundFetch = outboundFetch,
): Promise<DiscoveredIssuer | null> {
  if (!isCleanHttpUrl(origin)) return null;
  let credentialError: DiscoveryEndpointCredentialsError | null = null;
  try {
    const res = await fetchImpl(
      `${origin.replace(/\/$/, "")}/.well-known/oauth-protected-resource`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (res.ok) {
      const data = (await res.json()) as ProtectedResourceMetadata;
      const asUrl = data.authorization_servers?.[0];
      if (asUrl) {
        const meta = await discoverIssuerMetadata(asUrl, fetchImpl);
        if (meta) return { issuerUrl: asUrl, ...meta };
      }
    }
  } catch (err) {
    if (err instanceof DiscoveryEndpointCredentialsError) {
      credentialError ??= err;
    }
  }

  try {
    const meta = await discoverIssuerMetadata(origin, fetchImpl);
    if (meta) return { issuerUrl: origin, ...meta };
  } catch (err) {
    if (err instanceof DiscoveryEndpointCredentialsError) {
      credentialError ??= err;
    }
  }

  if (credentialError !== null) throw credentialError;
  return null;
}

export interface DcrResult {
  clientId: string;
  clientSecret?: string;
}

export class ClientRegistrationError extends Error {
  readonly refused: boolean;

  constructor(status: number) {
    super(
      `The sign-in service answered client registration with HTTP ${status}`,
    );
    this.name = "ClientRegistrationError";
    this.refused =
      status >= 400 && status < 500 && status !== 408 && status !== 429;
  }
}

export async function registerOAuthClient(opts: {
  registrationEndpoint: string;
  clientName: string;
  redirectUris: string[];
}): Promise<DcrResult> {
  const res = await outboundFetch(opts.registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: opts.clientName,
      redirect_uris: opts.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) throw new ClientRegistrationError(res.status);
  const data = (await res.json().catch(() => null)) as {
    client_id?: string;
    client_secret?: string;
  } | null;
  if (!data?.client_id)
    throw new Error(
      "The sign-in service answered client registration without a client_id",
    );
  return {
    clientId: data.client_id,
    ...(data.client_secret ? { clientSecret: data.client_secret } : {}),
  };
}
