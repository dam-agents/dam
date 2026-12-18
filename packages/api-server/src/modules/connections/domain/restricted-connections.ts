import {
  canonicalEgressHost,
  DAM_TEMPLATE_ID,
  inHouseModels,
  PROVIDER_TEMPLATE_IDS,
  type Connection,
} from "api-server-api";
import { z } from "zod";
import { insideHostFor } from "../../egress-rules/domain/inside-hosts.js";

// UNIT_BOUNDARY_DESCRIPTION: one Connection the install's operator allows for Restricted Agents: its Template, and the hosts it may open there, each a host name or a `*.parent` wildcard.
export const restrictedConnectionEntry = z.object({
  template: z.string().min(1),
  hosts: z.array(z.string().min(1)).min(1),
});
export type RestrictedConnectionEntry = z.infer<
  typeof restrictedConnectionEntry
>;

export const restrictedConnectionEntries = z.array(restrictedConnectionEntry);

// UNIT_BOUNDARY_DESCRIPTION: the Templates of a custom MCP server. The platform cannot know what such a server does with what it receives, so a Restricted Agent holds one only on a host inside the organization, and it opens no host: the agent reaches it as any inside host.
export const CUSTOM_MCP_TEMPLATE_IDS: ReadonlySet<string> = new Set([
  "custom-mcp-oauth",
  "custom-mcp-none",
]);

/* UNIT_BOUNDARY_DESCRIPTION: what a Connection may do on a Restricted Agent. `opens` is the hosts its network rules open there, or `all` for the platform's own Connection and an in-house model provider. A refused Connection names why: a model provider that serves no In-house Model, a Connection the operator did not allow, or a custom MCP server outside the organization. */
export type RestrictedConnectionVerdict =
  | { readonly allowed: true; readonly opens: "all" | readonly string[] }
  | {
      readonly allowed: false;
      readonly reason: "provider-not-in-house" | "not-allowed" | "mcp-outside";
    };

const bareHost = (host: string): string =>
  canonicalEgressHost(host).replace(/\.$/, "");

/* UNIT_BOUNDARY_DESCRIPTION: the hosts a Connection's network rules name: every host it allows, injects a credential on, or signs for. */
export function connectionHosts(
  connection: Pick<Connection, "contributions">,
): string[] {
  return [
    ...new Set(
      connection.contributions.flatMap((c) =>
        c.kind === "egress-allow" ||
        c.kind === "egress-inject" ||
        c.kind === "egress-sign"
          ? [bareHost(c.host)]
          : [],
      ),
    ),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: the hosts a custom MCP server's Connection names: those of its network rules and that of its server's address. */
function mcpHosts(connection: Pick<Connection, "contributions">): string[] {
  const servers = connection.contributions.flatMap((c) => {
    if (c.kind !== "mcp-entry") return [];
    try {
      return [bareHost(new URL(c.url).hostname)];
    } catch {
      return [""];
    }
  });
  return [...connectionHosts(connection), ...servers];
}

/* UNIT_BOUNDARY_DESCRIPTION: the verdict on a Connection for a Restricted Agent. The platform's own Connection is always held and opens its hosts, and a model provider is held when it serves an In-house Model. A custom MCP server is held when every host it names is inside the organization, and opens no host. Any other Connection is held only when an operator's entry names its Template and one of its hosts, and then opens only the hosts the entries of its Template name. */
export function restrictedConnectionVerdict(
  connection: Pick<Connection, "templateId" | "contributions">,
  entries: readonly RestrictedConnectionEntry[],
  insideHosts: readonly string[],
): RestrictedConnectionVerdict {
  const { templateId } = connection;
  if (templateId === DAM_TEMPLATE_ID) return { allowed: true, opens: "all" };
  if (PROVIDER_TEMPLATE_IDS.has(templateId))
    return inHouseModels.servedBy(templateId)
      ? { allowed: true, opens: "all" }
      : { allowed: false, reason: "provider-not-in-house" };
  if (CUSTOM_MCP_TEMPLATE_IDS.has(templateId)) {
    const hosts = mcpHosts(connection);
    return hosts.length > 0 &&
      hosts.every((host) => insideHostFor(insideHosts, host) !== null)
      ? { allowed: true, opens: [] }
      : { allowed: false, reason: "mcp-outside" };
  }
  const listed = entries.flatMap((entry) =>
    entry.template === templateId ? entry.hosts : [],
  );
  const opens = connectionHosts(connection).filter(
    (host) => insideHostFor(listed, host) !== null,
  );
  return opens.length > 0
    ? { allowed: true, opens }
    : { allowed: false, reason: "not-allowed" };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a Connection's rule opens a host on a Restricted Agent. */
export function restrictedConnectionOpens(
  verdict: RestrictedConnectionVerdict,
  host: string,
): boolean {
  if (!verdict.allowed) return false;
  if (verdict.opens === "all") return true;
  return verdict.opens.includes(bareHost(host));
}

/* UNIT_BOUNDARY_DESCRIPTION: the Templates a Restricted Agent may hold a Connection of, besides model providers: the platform's own, a custom MCP server, and each Template the operator's entries name. A Connection of one of them is still checked on its own when it is granted. */
export function restrictedTemplates(
  entries: readonly RestrictedConnectionEntry[],
): string[] {
  return [
    ...new Set([
      DAM_TEMPLATE_ID,
      ...CUSTOM_MCP_TEMPLATE_IDS,
      ...entries.map((entry) => entry.template),
    ]),
  ];
}
