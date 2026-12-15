import {
  CONNECTION_ENV_NAME_HINT,
  CONNECTION_ENV_NAME_RE,
  type Contribution,
  type ConnectionAuthConfig,
  type ConnectionCategory,
  type ConnectionTemplateInput,
  type ConnectionTemplateView,
  type ToolMode,
  ToolOperationsDefinition,
} from "api-server-api";
import type { CredentialCheckKind } from "./credential-check.js";
import { applyCallbackAlias } from "./oauth-callback-url.js";
import { templateToolAccessOf } from "./tool-access.js";

export type ConnectionTemplate =
  | OAuthConnectionTemplate
  | ClientCredentialsConnectionTemplate
  | GitHubAppConnectionTemplate
  | HeaderConnectionTemplate
  | Sigv4ConnectionTemplate
  | NoneConnectionTemplate;

export interface ConnectionFamily {
  id: string;
  title: string;
}

// UNIT_BOUNDARY_DESCRIPTION: a Template's own read list for its MCP server, which wins over the hints the server sets. `readTools` are the only tools a read-only Connection may call there. A tool the server adds later is not in the list, so a read-only Connection cannot call it. `channelReads` names, for each tool that reads one Slack channel, the argument that names the channel, so a grant can be limited to some channels; a Template without it accepts no channel limit.
export interface TemplateToolAccess {
  readTools: readonly string[];
  channelReads?: Readonly<Record<string, string>>;
}

interface TemplateCommon {
  id: string;
  name: string;
  category: ConnectionCategory;
  isCustom: boolean;
  family?: ConnectionFamily;
  description?: string;
  iconSlug?: string;
  contributions: Contribution[];
  toolAccess?: TemplateToolAccess;
  /* UNIT_BOUNDARY_DESCRIPTION: the operations of the tools of this Template's MCP server that do several things through their arguments, in the format of `tool-operations.json` (`ToolOperationsDefinition`). A tool named here replaces the shipped definition of the same name for this Template's Connections only; every other tool keeps the shipped one. The registry checks it when it loads the Template. */
  toolOperations?: ToolOperationsDefinition;
  /* UNIT_BOUNDARY_DESCRIPTION: the tool mode of a new MCP Connection of this Template, and of one that stores none; `allow-all` when absent. */
  defaultToolMode?: ToolMode;
  extras?: Record<string, unknown>;
  hostChoices?: readonly string[];
  retiredHosts?: readonly string[];
}

export interface OperatorHostApp {
  host: string;
  clientId?: string;
  clientSecret?: string;
  appSlug?: string;
}

export interface OAuthConnectionTemplate extends TemplateCommon {
  authKind: "oauth";
  clientId?: string;
  clientSecret?: string;
  host?: string;
  authorizationUrl?: string;
  tokenUrl?: string;
  scopes?: string[];
  tokenEndpointAcceptJson?: boolean;
  extraAuthParams?: Record<string, string>;
  dynamicRegistration?: boolean;
  mcpUrl?: string;
  registrationClientName?: string;
  setupUrl?: string;
  localhostCallbackAlias?: string;
  credentialFamily?: string;
  hostApps?: readonly OperatorHostApp[];
}

export interface ClientCredentialsConnectionTemplate extends TemplateCommon {
  authKind: "client-credentials";
  host?: string;
  issuerUrl?: string;
  scopes?: string[];
  audience?: string;
  headerName?: string;
  valueFormat?: string;
  tokenEndpointAcceptJson?: boolean;
}

export interface GitHubAppConnectionTemplate extends TemplateCommon {
  authKind: "github-app";
  host?: string;
  apiBaseUrl?: string;
}

export interface ConfigInputSpec {
  inputName: string;
  envName: string;
  label: string;
  hint?: string;
  pattern?: string;
  patternHint?: string;
  enumValues?: readonly string[];
}

export interface HeaderConnectionTemplate extends TemplateCommon {
  authKind: "header";
  host?: string;
  headerName?: string;
  valueFormat?: string;
  configInputs?: ConfigInputSpec[];
  credentialCheck?: CredentialCheckKind;
}

export interface Sigv4ConnectionTemplate extends TemplateCommon {
  authKind: "sigv4";
  region?: string;
}

export interface NoneConnectionTemplate extends TemplateCommon {
  authKind: "none";
}

export interface ConnectionTemplateRegistry {
  list(): ConnectionTemplate[];
  get(id: string): ConnectionTemplate | null;
}

function assertToolOperationsParse(template: ConnectionTemplate): void {
  if (template.toolOperations === undefined) return;
  if (!templateToolAccessOf(template))
    throw new Error(
      `connection template "${template.id}" declares tool operations, but it makes no MCP Connection whose tool calls they could read`,
    );
  const parsed = ToolOperationsDefinition.safeParse(template.toolOperations);
  if (!parsed.success)
    throw new Error(
      `connection template "${template.id}" declares tool operations the format rejects: ${parsed.error.message}`,
    );
}

export function createConnectionTemplateRegistry(
  templates: readonly ConnectionTemplate[],
): ConnectionTemplateRegistry {
  const byId = new Map<string, ConnectionTemplate>();
  for (const t of templates) {
    if (byId.has(t.id)) {
      throw new Error(`duplicate Connection Template id: ${t.id}`);
    }
    assertToolOperationsParse(t);
    byId.set(t.id, t);
  }
  return {
    list(): ConnectionTemplate[] {
      return Array.from(byId.values());
    },
    get(id): ConnectionTemplate | null {
      return byId.get(id) ?? null;
    },
  };
}

export interface FamilyCredsPreset {
  clientId: string;
  hasSecret: boolean;
}

export function operatorAppFor(
  t: OAuthConnectionTemplate,
  host: string | undefined,
): Omit<OperatorHostApp, "host"> {
  if (t.hostApps)
    return t.hostApps.find((a) => host && a.host === hostnameOf(host)) ?? {};
  return {
    ...(t.clientId ? { clientId: t.clientId } : {}),
    ...(t.clientSecret ? { clientSecret: t.clientSecret } : {}),
    ...(typeof t.extras?.appSlug === "string"
      ? { appSlug: t.extras.appSlug }
      : {}),
  };
}

export function oauthClientIdFor(
  template: ConnectionTemplate | null | undefined,
  auth: Pick<
    Extract<ConnectionAuthConfig, { kind: "oauth" }>,
    "clientId" | "clientSecretRef" | "host"
  >,
): string {
  if (
    auth.clientSecretRef !== undefined ||
    template?.authKind !== "oauth" ||
    template.dynamicRegistration
  ) {
    return auth.clientId;
  }
  return operatorAppFor(template, auth.host).clientId ?? auth.clientId;
}

export function hostnameOf(raw: string): string {
  const trimmed = raw.trim();
  try {
    return new URL(
      trimmed.includes("://") ? trimmed : `https://${trimmed}`,
    ).hostname.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export function isRetiredHost(
  t: ConnectionTemplate,
  host: string | undefined,
): boolean {
  return !!host && (t.retiredHosts?.includes(hostnameOf(host)) ?? false);
}

export function isHostChoice(t: ConnectionTemplate, host: string): boolean {
  return t.hostChoices?.includes(hostnameOf(host)) ?? false;
}

export function inheritsFamily(
  t: ConnectionTemplate,
): t is OAuthConnectionTemplate {
  return t.authKind === "oauth" && !!t.credentialFamily && !t.clientId;
}

export function templateToView(
  t: ConnectionTemplate,
  oauthCallbackUrl: string,
  familyPreset?: FamilyCredsPreset,
): ConnectionTemplateView {
  const showsCallbackUrl = t.authKind === "oauth" && !t.dynamicRegistration;
  const toolAccess = templateToolAccessOf(t);
  const alias = t.authKind === "oauth" ? t.localhostCallbackAlias : undefined;
  const extras = {
    ...t.extras,
    ...(t.authKind === "oauth" && t.setupUrl ? { setupUrl: t.setupUrl } : {}),
    ...(showsCallbackUrl
      ? { callbackUrl: applyCallbackAlias(oauthCallbackUrl, alias) }
      : {}),
    ...(familyPreset ? { credentialsFromFamily: true } : {}),
    ...(t.hostChoices?.length ? { hostChoices: [...t.hostChoices] } : {}),
  };
  return {
    id: t.id,
    name: t.name,
    category: t.category,
    isCustom: t.isCustom,
    ...(t.family ? { family: t.family } : {}),
    ...(t.description ? { description: t.description } : {}),
    ...(t.iconSlug ? { iconSlug: t.iconSlug } : {}),
    authKind: t.authKind,
    inputs: inputsFor(t, familyPreset),
    ...(Object.keys(extras).length > 0 ? { extras } : {}),
    ...(toolAccess ? { toolAccess } : {}),
  };
}

function inputsFor(
  t: ConnectionTemplate,
  familyPreset?: FamilyCredsPreset,
): ConnectionTemplateInput[] {
  const overridable = (
    name: string,
    presetValue?: string,
    opts: { secret?: boolean } = {},
  ): ConnectionTemplateInput => ({
    name,
    state: "overridable",
    ...(presetValue !== undefined && !opts.secret ? { presetValue } : {}),
    ...(opts.secret ? { secret: true } : {}),
  });
  const required = (
    name: string,
    opts: { secret?: boolean; presetValue?: string } = {},
  ): ConnectionTemplateInput => ({
    name,
    state: "required",
    ...(opts.presetValue !== undefined && !opts.secret
      ? { presetValue: opts.presetValue }
      : {}),
    ...(opts.secret ? { secret: true } : {}),
  });
  const optional = (
    name: string,
    presetValue?: string,
  ): ConnectionTemplateInput => ({
    name,
    state: "optional",
    ...(presetValue !== undefined ? { presetValue } : {}),
  });
  const envName: ConnectionTemplateInput = {
    ...optional("envName"),
    pattern: CONNECTION_ENV_NAME_RE.source,
    patternHint: CONNECTION_ENV_NAME_HINT,
  };

  switch (t.authKind) {
    case "oauth": {
      if (t.dynamicRegistration && t.mcpUrl) return [];
      if (t.dynamicRegistration)
        return [
          required("url"),
          optional("clientId"),
          { name: "clientSecret", state: "optional", secret: true },
        ];
      const out: ConnectionTemplateInput[] = [];

      const urlsHavePlaceholder =
        (t.authorizationUrl?.includes("{host}") ?? false) ||
        (t.tokenUrl?.includes("{host}") ?? false);
      const perHostApps = (t.hostApps?.length ?? 0) > 1;
      if (urlsHavePlaceholder) {
        out.push(
          perHostApps
            ? required("host", { presetValue: t.hostChoices?.[0] })
            : t.host
              ? overridable("host", t.host)
              : required("host"),
        );
      }
      const clientId = t.clientId ?? familyPreset?.clientId;
      out.push(
        clientId
          ? overridable("clientId", perHostApps ? undefined : clientId)
          : required("clientId"),
      );
      const hasSecret = !!t.clientSecret || (familyPreset?.hasSecret ?? false);
      out.push(
        hasSecret
          ? overridable("clientSecret", undefined, { secret: true })
          : required("clientSecret", { secret: true }),
      );
      if (t.id === "github" || t.id === "github-enterprise") {
        const presetAppSlug =
          typeof t.extras?.appSlug === "string" ? t.extras.appSlug : undefined;
        out.push(
          presetAppSlug
            ? overridable("appSlug", perHostApps ? undefined : presetAppSlug)
            : optional("appSlug"),
        );
      }
      return out;
    }
    case "client-credentials":
      return [
        required("host", { presetValue: t.host }),
        {
          name: "issuerUrl",
          state: "optional",
          ...(t.issuerUrl !== undefined ? { presetValue: t.issuerUrl } : {}),
          hint: "Leave blank to discover the authorization server from the host.",
        },
        required("clientId"),
        required("clientSecret", { secret: true }),
        optional("scopes"),
        optional("audience"),
        required("headerName", { presetValue: t.headerName }),
        required("valueFormat", { presetValue: t.valueFormat }),
        envName,
      ];
    case "github-app": {
      const out: ConnectionTemplateInput[] = [];
      if (t.apiBaseUrl?.includes("{host}")) {
        out.push(t.host ? overridable("host", t.host) : required("host"));
      }
      out.push(
        {
          name: "appId",
          state: "required",
          label: "App ID",
          hint: "Your GitHub App's numeric App ID (Settings → Developer settings → GitHub Apps → your app).",
        },
        {
          name: "installationId",
          state: "required",
          label: "Installation ID",
          hint: "The installation to mint tokens for — the number at the end of the installation's settings URL (…/installations/<id>).",
        },
        {
          name: "privateKey",
          state: "required",
          secret: true,
          multiline: true,
          label: "Private key (PEM)",
          hint: "A private key generated for the app (.pem). Paste the whole file including the BEGIN/END lines, or its base64 encoding.",
        },
        {
          name: "repositories",
          state: "optional",
          label: "Limit to repositories",
          hint: "Repository names, separated by spaces or commas. Leave blank for every repository the installation can reach.",
        },
        {
          name: "repositoryIds",
          state: "optional",
          label: "Limit to repository ids",
          hint: "Numeric repository ids, separated by spaces or commas. Takes precedence over names, and survives a repository rename.",
        },
        {
          name: "permissions",
          state: "optional",
          label: "Limit to permissions",
          hint: "Pairs like contents:read, issues:write. Leave blank for every permission the app was granted. You can only narrow what the installation already allows.",
        },
      );
      return out;
    }
    case "header": {
      const out: ConnectionTemplateInput[] = [];
      if (t.isCustom) {
        out.push(required("host", { presetValue: t.host }));
        out.push(required("headerName", { presetValue: t.headerName }));
        out.push(required("valueFormat", { presetValue: t.valueFormat }));
      } else {
        if (t.id === "kubernetes") {
          out.push({
            name: "host",
            state: "required",
            label: "API server URL",
            hint: "The cluster API endpoint, exactly as you'd pass to `oc login` / `kubectl` — e.g. https://api.my-cluster.example:6443. A bare host[:port] works too.",
          });
        } else {
          out.push(t.host ? overridable("host", t.host) : required("host"));
        }
        out.push(
          t.headerName
            ? overridable("headerName", t.headerName)
            : required("headerName"),
        );
        out.push(
          t.valueFormat
            ? overridable("valueFormat", t.valueFormat)
            : required("valueFormat"),
        );
      }
      out.push(required("value", { secret: true }));
      if (t.id === "kubernetes") {
        out.push({
          name: "caData",
          state: "optional",
          label: "Cluster CA certificate",
          hint: "Leave blank for a publicly-trusted API endpoint (most managed clusters). For a private or self-signed CA, paste certificate-authority-data from your kubeconfig (base64 or PEM).",
        });
      }
      if (t.isCustom) out.push(envName);
      for (const spec of t.configInputs ?? []) {
        out.push({
          name: spec.inputName,
          state: "optional",
          configInput: true,
          label: spec.label,
          ...(spec.hint ? { hint: spec.hint } : {}),
          ...(spec.pattern ? { pattern: spec.pattern } : {}),
          ...(spec.patternHint ? { patternHint: spec.patternHint } : {}),
          ...(spec.enumValues ? { enumValues: [...spec.enumValues] } : {}),
        });
      }
      return out;
    }
    case "sigv4":
      return [
        {
          name: "endpoint",
          state: "required",
          label: "Endpoint URL",
          hint: "The service's HTTPS endpoint, host only — e.g. https://s3.us-south.cloud-object-storage.appdomain.cloud.",
          pattern: "^https://[^\\s/?#]+/?$",
          patternHint: "an https:// URL with no path",
        },
        {
          name: "region",
          state: "overridable",
          ...(t.region !== undefined ? { presetValue: t.region } : {}),
          label: "Signing region",
          hint: "The region requests are signed for. AWS needs the bucket's region; IBM COS accepts any value.",
        },
        {
          name: "bucket",
          state: "optional",
          label: "Bucket",
          hint: "Limits the agent to this bucket. Leave blank to allow every bucket the keys can reach.",
        },
        {
          name: "accessKeyId",
          state: "required",
          secret: true,
          label: "Access key ID",
        },
        {
          name: "secretAccessKey",
          state: "required",
          secret: true,
          label: "Secret access key",
        },
      ];
    case "none":
      return t.category === "mcp"
        ? [
            required("url"),
            optional("headerName"),
            { name: "value", state: "optional", secret: true },
          ]
        : [];
  }
}
