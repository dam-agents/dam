import { z } from "zod";

import { RESERVED_MCP_SERVER_NAMES, resourceNameSchema } from "../shared.js";
import {
  grantScope,
  grantToolAccess,
  toolAnswerRule,
  toolMode,
} from "./types.js";

const GATEWAY_HOST =
  /^(?:\*\.)?[a-zA-Z0-9](?:[-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)*$/;

export const isGatewayHostname = (hostname: string): boolean =>
  hostname.length <= 253 && GATEWAY_HOST.test(hostname);

export const connectionHostSchema = z
  .string()
  .min(1)
  .refine((raw) => {
    const trimmed = raw.trim();
    try {
      const url = new URL(
        trimmed.includes("://") ? trimmed : `https://${trimmed}`,
      );
      return (
        url.username === "" &&
        url.password === "" &&
        isGatewayHostname(url.hostname)
      );
    } catch {
      return false;
    }
  }, "host must be a DNS hostname or a *.wildcard such as *.example.com, optionally with https:// and a port, and no embedded credentials");

const hasUrlCredentials = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
};

const connectionUrlSchema = z
  .string()
  .url()
  .refine(
    (url) => URL.canParse(url) && isGatewayHostname(new URL(url).hostname),
    "URL host must be a DNS hostname",
  )
  .refine(
    (url) => !hasUrlCredentials(url),
    "URL must not contain embedded credentials",
  );

export const connectionHeaderNameSchema = z
  .string()
  .regex(
    /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/,
    "header name must be letters, digits or !#$%&'*+-.^_`|~ only, with no spaces or colons",
  );

export const connectionValueFormatSchema = z
  .string()
  .refine(
    (format) => format.includes("{value}"),
    "value format must contain {value} where the secret goes",
  );

export const connectionIdInputSchema = z.object({
  id: z.string().min(1),
});

const connectionCredentialValue = z.object({
  value: z.string().min(1),
});

const connectionCredentialKeyPair = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

const connectionConfigInputsUpdate = z.object({
  configInputs: z.record(z.string(), z.string()),
  value: z.string().min(1).optional(),
});

export const connectionCredentialUpdateSchema = z.union([
  connectionConfigInputsUpdate,
  connectionCredentialValue,
  connectionCredentialKeyPair,
]);
export type ConnectionCredentialUpdate = z.infer<
  typeof connectionCredentialUpdateSchema
>;

export const connectionUpdateInputSchema = z.union([
  connectionIdInputSchema.merge(connectionConfigInputsUpdate),
  connectionIdInputSchema.merge(connectionCredentialValue),
  connectionIdInputSchema.merge(connectionCredentialKeyPair),
]);
export type ConnectionUpdateInput = z.infer<typeof connectionUpdateInputSchema>;

export const connectionFinishOAuthInputSchema = z.object({
  ticket: z.string().min(1),
});

export const connectionStartOAuthInputSchema = z.object({
  connectionId: z.string().min(1),
  returnTo: z
    .string()
    .regex(
      /^\/(?!\/)/,
      "returnTo must be a relative path starting with a single /",
    )
    .optional(),
  popup: z.boolean().optional(),
});

export const connectionDiscoverMcpInputSchema = z.object({
  url: z
    .string()
    .url()
    .refine(
      (url) => !hasUrlCredentials(url),
      "URL must not contain embedded credentials",
    ),
});

export const connectionProbeClusterCaInputSchema = z.object({
  host: connectionHostSchema,
});

export const connectionGetAgentConnectionsInputSchema = z.object({
  agentId: z.string().min(1),
});

export const connectionAgentCatalogInputSchema = z.object({
  agentId: z.string().min(1),
  unattached: z.boolean().optional(),
});

export const connectionUpdateAgentConnectionsInputSchema = z.object({
  agentId: z.string().min(1),
  grant: z.array(z.string().min(1)).default([]),
  revoke: z.array(z.string().min(1)).default([]),
});

export const connectionSetAgentConnectionsInputSchema = z.object({
  agentId: z.string().min(1),
  connectionIds: z.array(z.string().min(1)),
});

export const connectionSetPreferredConnectionInputSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
});

export const connectionNameSchema = resourceNameSchema("my-mcp-server").refine(
  (name) => !RESERVED_MCP_SERVER_NAMES.includes(name),
  {
    message: "that name is reserved for the platform's own tools",
  },
);

export const CONNECTION_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const CONNECTION_ENV_NAME_HINT =
  "env var name must be letters, digits, and underscores (not starting with a digit)";

const commonFields = {
  templateId: z.string().min(1),
  name: connectionNameSchema,
  toolMode: toolMode.optional(),
};

const oauthCreateInput = z.object({
  ...commonFields,
  authKind: z.literal("oauth"),
  url: connectionUrlSchema.optional(),
  host: connectionHostSchema.optional(),
  clientId: z.string().min(1).optional(),
  clientSecret: z.string().min(1).optional(),
  appSlug: z.string().min(1).optional(),
});

const headerCreateInput = z.object({
  ...commonFields,
  authKind: z.literal("header"),
  host: connectionHostSchema.optional(),
  headerName: connectionHeaderNameSchema.optional(),
  valueFormat: connectionValueFormatSchema.optional(),
  envName: z
    .string()
    .regex(CONNECTION_ENV_NAME_RE, CONNECTION_ENV_NAME_HINT)
    .optional(),
  configInputs: z.record(z.string(), z.string()).optional(),
  value: z.string().min(1),
  caData: z.string().optional(),
});

const sigv4CreateInput = z.object({
  ...commonFields,
  authKind: z.literal("sigv4"),
  endpoint: z.string().min(1),
  region: z.string().min(1).optional(),
  bucket: z.string().min(1).optional(),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

const clientCredentialsCreateInput = z.object({
  ...commonFields,
  authKind: z.literal("client-credentials"),
  host: connectionHostSchema.optional(),
  issuerUrl: z
    .string()
    .url()
    .refine(
      (url) => !hasUrlCredentials(url),
      "URL must not contain embedded credentials",
    )
    .optional(),
  clientId: z.string().min(1).optional(),
  clientSecret: z.string().min(1).optional(),
  scopes: z.string().optional(),
  audience: z.string().min(1).optional(),
  headerName: connectionHeaderNameSchema.optional(),
  valueFormat: connectionValueFormatSchema.optional(),
  envName: z
    .string()
    .regex(CONNECTION_ENV_NAME_RE, CONNECTION_ENV_NAME_HINT)
    .optional(),
});

const githubAppCreateInput = z.object({
  ...commonFields,
  authKind: z.literal("github-app"),
  host: connectionHostSchema.optional(),
  appId: z.string().min(1),
  installationId: z.string().min(1),
  privateKey: z.string().min(1),
  repositories: z.string().optional(),
  permissions: z.string().optional(),
  repositoryIds: z.string().optional(),
  fullAccess: z.boolean().optional(),
});

export const connectionProbeGitHubAppInputSchema = z.object({
  templateId: z.string().min(1),
  appId: z.string().min(1),
  installationId: z.string().min(1),
  privateKey: z.string().min(1),
  host: connectionHostSchema.optional(),
});

export const connectionProbeGitHubAppForConnectionInputSchema = z.object({
  connectionId: z.string().min(1),
});

export const connectionProbeGitHubUserTokenInputSchema = z.object({
  connectionId: z.string().min(1),
});

export const connectionSetGrantScopeInputSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
  scope: grantScope.nullable(),
});

/* UNIT_BOUNDARY_DESCRIPTION: a Slack channel id, which is what a channel limit stores and what Slack names a conversation by. */
export const SLACK_CHANNEL_ID_RE = /^[CG][A-Z0-9]{2,30}$/;

export const connectionSetGrantChannelsInputSchema = z.strictObject({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
  channels: z
    .array(z.string().regex(SLACK_CHANNEL_ID_RE))
    .min(1)
    .max(100)
    .nullable(),
});

export const connectionListSlackChannelsInputSchema = z.object({
  connectionId: z.string().min(1),
});

export const connectionSetToolModeInputSchema = z.object({
  id: z.string().min(1),
  mode: toolMode,
});

const MAX_NAMED_SCOPES = 502;

export const connectionSetGrantToolAccessInputSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
  access: grantToolAccess,
  chosen: z.array(toolAnswerRule).max(MAX_NAMED_SCOPES).optional(),
  resetToDescription: z.array(toolAnswerRule).max(MAX_NAMED_SCOPES).optional(),
  startedFrom: grantToolAccess.optional(),
});

export const connectionResetToolAnswerInputSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
  rule: toolAnswerRule,
});

export const connectionMoveToHostInputSchema = z.object({
  id: z.string().min(1),
  host: connectionHostSchema,
});

const noneCreateInput = z.object({
  ...commonFields,
  authKind: z.literal("none"),
  url: connectionUrlSchema.optional(),
  headerName: connectionHeaderNameSchema.optional(),
  value: z.string().min(1).optional(),
});

export const connectionCreateInputSchema = z.discriminatedUnion("authKind", [
  oauthCreateInput,
  clientCredentialsCreateInput,
  githubAppCreateInput,
  headerCreateInput,
  sigv4CreateInput,
  noneCreateInput,
]);
export type ConnectionCreateInput = z.infer<typeof connectionCreateInputSchema>;

export const secretlessConnectionCreateInputSchema = z.discriminatedUnion(
  "authKind",
  [
    headerCreateInput.omit({ value: true }),
    clientCredentialsCreateInput.omit({ clientSecret: true }),
    githubAppCreateInput.omit({ privateKey: true }),
    sigv4CreateInput.omit({ accessKeyId: true, secretAccessKey: true }),
  ],
);
export type SecretlessConnectionCreateInput = z.infer<
  typeof secretlessConnectionCreateInputSchema
>;

export const connectionRequestSecretInputSchema = z.discriminatedUnion(
  "action",
  [
    z.object({
      action: z.literal("create"),
      connection: secretlessConnectionCreateInputSchema,
    }),
    z.object({ action: z.literal("update"), connectionId: z.string().min(1) }),
  ],
);
export type ConnectionRequestSecretInput = z.infer<
  typeof connectionRequestSecretInputSchema
>;

export const secretRequestIdInputSchema = z.object({
  requestId: z.string().min(1).max(128),
});

const agentIdInput = { agentId: z.string().min(1) };

export const agentSecretOptionsInputSchema = z.object(agentIdInput);

/* UNIT_BOUNDARY_DESCRIPTION: what an Agent's owner is asked to type on the secret page for that Agent: a new secret for one of the Agent's own Connections, or a new Connection made from a template, with the template's inputs that are no secret. The secret itself is never an input. */
export const agentSecretRequestInputSchema = z.union([
  z.object({ ...agentIdInput, connectionId: z.string().min(1).max(128) }),
  z.object({
    ...agentIdInput,
    templateId: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    inputs: z
      .record(z.string().min(1).max(64), z.string().max(4096))
      .optional(),
  }),
]);
export type AgentSecretRequestInput = z.infer<
  typeof agentSecretRequestInputSchema
>;

export const agentSecretRequestStatusInputSchema =
  secretRequestIdInputSchema.extend(agentIdInput);

export const secretRequestSubmitInputSchema = secretRequestIdInputSchema.extend(
  {
    fields: z.record(z.string().max(64), z.string().min(1).max(65_536)),
    saveAnyway: z.boolean().optional(),
  },
);
export type SecretRequestSubmitInput = z.infer<
  typeof secretRequestSubmitInputSchema
>;
