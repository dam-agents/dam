import {
  shippedToolOperationsWith,
  UNKNOWN_OPERATION,
  type Connection,
  type ConnectionTemplateToolAccess,
  type Contribution,
  type ConnectionTool,
  type GrantToolAccess,
  type ToolMode,
  type ToolOperations,
  type ToolRule,
} from "api-server-api";
import type { ConnectionTemplate } from "./connection-template.js";

export type ToolAccessTemplate = Pick<
  ConnectionTemplate,
  | "toolAccess"
  | "defaultToolMode"
  | "contributions"
  | "authKind"
  | "toolOperations"
>;

/* UNIT_BOUNDARY_DESCRIPTION: one Connection granted to an Agent, with the tool access stored on that grant, or null when the grant stores none and follows its Connection's tool mode, and the Slack channel ids the grant is limited to, or null when it has no channel limit. */
export interface GrantedConnection {
  readonly connection: Connection;
  readonly toolAccess: GrantToolAccess | null;
  readonly channels: readonly string[] | null;
}

export interface LimitingConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly templateId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the channel limit's own check of one tool call, made before the tool-access policy is asked. `refused`: a channel-limited grant refuses the call, and `connection` is that grant; `by` says why: `channel`, the call is not a read of one of its channels, or `operation rules`, the grant is one the policy cannot see on this host and has rules for single operations of the tool, which only the policy reads. Otherwise `unseen` is the strictest rule, other than allow, that a channel-limited grant the policy cannot see on this host gives a read of one of its channels: the grant's own tool rule, with the Connection the call goes to and the grant's `rank`; null when no such grant gives one. An ask once rule there asks as ask always does. For an Agent with Sentry on (`everyGrant`), the policy decides every call and no such grant's own rule is read: `unplaced` is the first channel-limited grant the policy cannot see that gives the call a rule, which refuses it, and `unseen` is null. */
export type ChannelStep =
  | {
      readonly refused: true;
      readonly by: "channel" | "operation rules";
      readonly connection: LimitingConnection;
    }
  | {
      readonly refused: false;
      readonly unseen: {
        readonly rule: Exclude<ToolRule, "ask_once">;
        readonly connection: LimitingConnection;
        readonly rank: number;
      } | null;
      readonly unplaced?: LimitingConnection;
    };

/* UNIT_BOUNDARY_DESCRIPTION: what limits the tool calls of one request. The fields name the Connection that a refusal names when it is about no single tool. `channelLimited` says a channel limit is one of those limits, which refuses the reads that are not channel reads. `channelStep` is the channel limit's check of one call. The tool-access policy decides the Agent's own tool rules: `deciders` are the Connections the gate asks it about, the one the request names (or null) and each other channel-limited grant of the Agent on the host, each only when the policy sees a grant there. `rank` answers the place of a grant among those that decide the request, which breaks a tie between two equally strict rules, the first one winning. `subject` answers one of the Agent's Connections whose grants decide the request, by id, or null when that Connection is not one of them. `attributed` answers the Connection a call with a rule goes to: a block to the grant that gave it; an ask to the Connection the request names, else that grant; an allow to the Connection the request names, else the one this limit names. `operationsOfCall` reads the operations of one call of the request as those Connections read them (see `toolAccessFor`). */
export interface ToolAccessLimit extends LimitingConnection {
  readonly channelLimited: boolean;
  channelStep(tool: string, args: unknown): ChannelStep;
  readonly deciders: readonly (string | null)[];
  subject(connectionId: string): LimitingConnection | null;
  attributed(rule: ToolRule, deciding: LimitingConnection): LimitingConnection;
  rank(connectionId: string): number;
  operationsOfCall(tool: string, args: unknown): readonly string[];
}

export interface McpServer {
  readonly url: string;
  readonly host: string;
  readonly injectHost: string;
  readonly headerName: string;
  readonly valueFormat: string;
}

export type McpToolListOutcome =
  | { readonly ok: true; readonly tools: readonly ConnectionTool[] }
  | { readonly ok: false; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: reads the tools an MCP server lists, with the credential the caller passes as request headers. A failure is an outcome with a short reason the owner can read, not a throw. */
export interface McpToolLister {
  list(url: URL, headers: Record<string, string>): Promise<McpToolListOutcome>;
}

const ALL_TOOL_MODES: readonly ToolMode[] = [
  "allow-all",
  "read-only",
  "needs-approval",
];

/* UNIT_BOUNDARY_DESCRIPTION: the tool mode a Connection is in: the one it stores, else its Template's default, else allow all. */
export function toolModeOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): ToolMode {
  return (
    connection.toolAccess?.mode ?? template?.defaultToolMode ?? "allow-all"
  );
}

export function isMcpConnection(
  connection: Pick<Connection, "contributions">,
): boolean {
  return connection.contributions.some((c) => c.kind === "mcp-entry");
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP server of a Connection whose requests the gateway can read: the address of its MCP entry, and the entry that injects its credential on that address's host. Only a Connection with a Secret injects a credential, so the gateway terminates its TLS and can send each request's body to the check. Null for a Connection with no MCP entry, and for one with no auth, whose requests pass the gateway unread. */
export function mcpServerOf(
  connection: Pick<Connection, "auth" | "contributions">,
): McpServer | null {
  if (connection.auth.kind === "none") return null;
  for (const entry of connection.contributions) {
    if (entry.kind !== "mcp-entry") continue;
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      continue;
    }
    const inject = connection.contributions.find(
      (c) =>
        c.kind === "egress-inject" &&
        (c.host.toLowerCase() === url.host ||
          c.host.toLowerCase() === url.hostname),
    );
    if (inject?.kind !== "egress-inject") continue;
    return {
      url: entry.url,
      host: url.hostname,
      injectHost: inject.host,
      headerName: inject.headerName,
      valueFormat: inject.valueFormat,
    };
  }
  return null;
}

/* UNIT_BOUNDARY_DESCRIPTION: a Connection's contributions as an Agent's runtime gets them, where only an MCP entry whose requests the gateway reads is marked to carry the Session token: one with an https address on a host the Connection injects its credential into, once the Connection has its credential. Only such a host has a chain at the gateway, which hands the token to the check and removes it before the request goes upstream. Any other entry's requests pass the gateway unread, as a TLS tunnel or as plain http, so it gets no mark, whatever the stored entry says: no token leaves with its calls, and they act for nobody. A Connection with no auth has no chain, and neither has an OAuth Connection nobody has signed in to yet. */
export function withSessionTokenEntries(
  connection: Pick<Connection, "auth" | "contributions">,
): Contribution[] {
  const { auth, contributions } = connection;
  const signedIn =
    auth.kind !== "oauth" ||
    auth.connectedAt !== undefined ||
    auth.expiresAt !== undefined;
  const chainHosts = new Set<string>();
  if (auth.kind !== "none" && signedIn) {
    for (const c of contributions) {
      if (c.kind !== "egress-inject") continue;
      const [name] = c.host.toLowerCase().split(":");
      if (name) chainHosts.add(name);
    }
  }
  return contributions.map((c) => {
    if (c.kind !== "mcp-entry") return c;
    const entry = { ...c };
    delete entry.carriesSessionToken;
    let url: URL;
    try {
      url = new URL(c.url);
    } catch {
      return entry;
    }
    return url.protocol === "https:" && chainHosts.has(url.hostname)
      ? { ...entry, carriesSessionToken: true }
      : entry;
  });
}

const OPERATIONS_OF_TEMPLATE = new WeakMap<object, ToolOperations>();

/* UNIT_BOUNDARY_DESCRIPTION: the operations of the tools of a Connection of this Template: the shipped ones with the Template's own over them, a tool the Template defines in place of the shipped one, or the shipped ones alone for a Template with none of its own, or no Template. Each Template's are read once. */
export function toolOperationsOf(
  template: Pick<ConnectionTemplate, "toolOperations"> | null | undefined,
): ToolOperations {
  const own = template?.toolOperations;
  if (own === undefined) return shippedToolOperationsWith();
  const read = OPERATIONS_OF_TEMPLATE.get(own);
  if (read) return read;
  const operations = shippedToolOperationsWith(own);
  OPERATIONS_OF_TEMPLATE.set(own, operations);
  return operations;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool modes an MCP Connection offers its owner, and none for any other Connection. All three where the gateway reads the Connection's requests, which is every MCP Connection with a Secret; allow all alone on one with no auth. */
export function toolModesOf(
  connection: Pick<Connection, "auth" | "contributions">,
): readonly ToolMode[] {
  if (!isMcpConnection(connection)) return [];
  return mcpServerOf(connection) ? ALL_TOOL_MODES : ["allow-all"];
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool modes a Template offers at connect, for a Template that makes an MCP Connection, and none for any other. A custom MCP server's address comes with the create, so its Template is known as MCP by its category. One with no auth offers allow all alone; the modes the Connection really offers are decided again from the Connection the create builds. */
export function templateToolAccessOf(
  template: Pick<
    ConnectionTemplate,
    "category" | "contributions" | "authKind" | "defaultToolMode"
  >,
): ConnectionTemplateToolAccess | undefined {
  const makesMcp = template.category === "mcp" || isMcpConnection(template);
  if (!makesMcp) return undefined;
  return {
    defaultMode: template.defaultToolMode ?? "allow-all",
    modes: template.authKind === "none" ? ["allow-all"] : ALL_TOOL_MODES,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tools as a Connection stores them, each with the description its server gives. Where the Template declares its own read list, as the Slack Account does, that list decides which tools read, whatever hints the server sets. */
export function storedToolsOf(
  listed: readonly ConnectionTool[],
  template: ToolAccessTemplate | null | undefined,
): ConnectionTool[] {
  const readTools = template?.toolAccess?.readTools;
  return listed.map((tool) => ({
    name: tool.name,
    readOnly: readTools ? readTools.includes(tool.name) : tool.readOnly,
    ...(tool.description !== undefined
      ? { description: tool.description }
      : {}),
  }));
}

/* UNIT_BOUNDARY_DESCRIPTION: the tools a Connection in read only may call, and a Connection in needs approval calls without asking: the Template's own read list where it declares one, else the stored tools the server marks as reading. A tool neither names is not a read tool. */
export function readToolsOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): readonly string[] {
  if (template?.toolAccess) return template.toolAccess.readTools;
  return (connection.toolAccess?.tools ?? []).flatMap((tool) =>
    tool.readOnly ? [tool.name] : [],
  );
}

const STRICTNESS: Readonly<Record<ToolRule, number>> = {
  allow: 0,
  ask: 1,
  ask_once: 1,
  block: 2,
};

function stricterRule(a: ToolRule, b: ToolRule): ToolRule {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether one rule is looser than another, in the one order the tool access has: allow, then ask and ask once alike, then block. */
export function isLooserRule(rule: ToolRule, than: ToolRule): boolean {
  return STRICTNESS[rule] < STRICTNESS[than];
}

const ACCESS_OF_MODE: Readonly<Record<ToolMode, GrantToolAccess>> = {
  "read-only": { read: "allow", write: "block", overrides: {} },
  "needs-approval": { read: "allow", write: "ask", overrides: {} },
  "allow-all": { read: "allow", write: "allow", overrides: {} },
};

/* UNIT_BOUNDARY_DESCRIPTION: the tool access that a tool mode stands for, with no overrides. A grant that stores no access of its own gets the access of its Connection's mode, so it behaves as the mode did before access moved to the grant. */
export function accessOfMode(mode: ToolMode): GrantToolAccess {
  return ACCESS_OF_MODE[mode];
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access a new grant starts with, for a Connection whose requests the gateway reads. Each group takes the stricter rule of two: the safe start (read only where the Template's default mode is read only, as on the Slack Account, else reads allowed and every other tool asking) and the access of the Connection's tool mode. So a new grant never starts looser than the mode the owner chose. */
export function startingAccessOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): GrantToolAccess {
  const safe = accessOfMode(
    template?.defaultToolMode === "read-only" ? "read-only" : "needs-approval",
  );
  const chosen = accessOfMode(toolModeOf(connection, template));
  return {
    read: stricterRule(safe.read, chosen.read),
    write: stricterRule(safe.write, chosen.write),
    overrides: {},
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the group rules a write from an Agent's description sets on its grant of a Connection, and the ones it may replace. The read tools are allowed, as every tool mode allows them; every other tool asks once, or is blocked where the Connection's own tool mode blocks it, so the description never makes a group looser than the Connection: a read-only Connection still blocks a tool that does not read and the description does not name. `starting` is the grant's starting access: a group rule still equal to it that no person chose is taken to be it. `connection` is what the Connection's tool mode gives each group and `readTools` its read tools, which bound the description's rule of a tool or an operation where no person set a rule above it. */
export function descriptionGroupsOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): {
  groups: { read: ToolRule; write: ToolRule };
  starting: { read: ToolRule; write: ToolRule };
  connection: { read: ToolRule; write: ToolRule };
  readTools: readonly string[];
} {
  const mode = accessOfMode(toolModeOf(connection, template));
  const starting = startingAccessOf(connection, template);
  return {
    groups: {
      read: "allow",
      write: mode.write === "block" ? "block" : "ask_once",
    },
    starting: { read: starting.read, write: starting.write },
    connection: { read: mode.read, write: mode.write },
    readTools: readToolsOf(connection, template),
  };
}

export const MAX_TOOL_ACCESS_OVERRIDES = 500;
export const MAX_TOOL_NAME_LENGTH = 256;

/* UNIT_BOUNDARY_DESCRIPTION: the rule of each operation a tool access names, as tool, operation and rule. */
export function operationRulesOf(
  access: GrantToolAccess,
): { tool: string; operation: string; rule: ToolRule }[] {
  return Object.entries(access.operations ?? {}).flatMap(([tool, rules]) =>
    Object.entries(rules).map(([operation, rule]) => ({
      tool,
      operation,
      rule,
    })),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: a tool access as it is stored. Every rule of a tool or an operation it names is the person's own and is kept, also one equal to what it would follow (its group's rule, or its tool's), since the owner chose it: only leaving it out removes a rule. A tool with no rule of any operation stores none, and a tool access with no rule of any operation stores no operations. */
export function normalizedAccess(access: GrantToolAccess): GrantToolAccess {
  const groups = {
    read: access.read,
    write: access.write,
    overrides: { ...access.overrides },
  };
  const operations = new Map<string, [string, ToolRule][]>();
  for (const { tool, operation, rule } of operationRulesOf(access)) {
    const list = operations.get(tool) ?? [];
    list.push([operation, rule]);
    operations.set(tool, list);
  }
  if (operations.size === 0) return groups;
  return {
    ...groups,
    operations: Object.fromEntries(
      [...operations].map(([tool, list]) => [tool, Object.fromEntries(list)]),
    ),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access of one grant: the one it stores, else the access of its Connection's tool mode. */
export function grantAccessOf(
  grant: GrantedConnection,
  template: ToolAccessTemplate | null | undefined,
): GrantToolAccess {
  return (
    grant.toolAccess ?? accessOfMode(toolModeOf(grant.connection, template))
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule of one tool in a tool access: its override, else the rule of the read tools for a read tool, else the rule of every other tool. A tool the stored list does not name is not a read tool. */
export function ruleOfTool(
  access: GrantToolAccess,
  readTools: readonly string[],
  tool: string,
): ToolRule {
  if (Object.hasOwn(access.overrides, tool)) return access.overrides[tool]!;
  return readTools.includes(tool) ? access.read : access.write;
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule of one tool call in a tool access, for the operations the call does (`operationsOfCall`). An operation with a rule of its own takes it; any other operation follows its tool's rule. The unknown operation takes the stricter of its tool's rule and the rule of every other tool, as a tool the server adds later does, so a shape nothing knows is never looser than either. A call that does several operations takes the strictest of their rules, so each must be allowed. A call of no operation is decided as the whole tool, at least as strict as every rule of its operations, with a tool that has rules per operation and none of its own starting from the stricter of the two group rules; the policy decides the same way. */
export function ruleOfCall(
  access: GrantToolAccess,
  readTools: readonly string[],
  tool: string,
  operations: readonly string[],
): ToolRule {
  const toolRule = ruleOfTool(access, readTools, tool);
  const own =
    access.operations && Object.hasOwn(access.operations, tool)
      ? access.operations[tool]!
      : {};
  if (operations.length === 0) {
    const ruled = Object.values(own);
    const base =
      Object.hasOwn(access.overrides, tool) || ruled.length === 0
        ? toolRule
        : stricterRule(access.read, access.write);
    return ruled.reduce(stricterRule, base);
  }
  return operations
    .map((operation) => {
      if (operation === UNKNOWN_OPERATION)
        return stricterRule(toolRule, access.write);
      return Object.hasOwn(own, operation) ? own[operation]! : toolRule;
    })
    .reduce(stricterRule);
}

function rulesOf(access: GrantToolAccess): ToolRule[] {
  return [
    access.read,
    access.write,
    ...Object.values(access.overrides),
    ...operationRulesOf(access).map(({ rule }) => rule),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a tool access limits any tool call, that is whether any of its rules, an operation's included, is other than allow. */
export function limitsToolCalls(access: GrantToolAccess): boolean {
  return rulesOf(access).some((rule) => rule !== "allow");
}

function blocksAny(access: GrantToolAccess): boolean {
  return rulesOf(access).some((rule) => rule === "block");
}

interface GrantOnHost {
  readonly connection: LimitingConnection;
  readonly access: GrantToolAccess;
  readonly readTools: readonly string[];
  readonly channelReads: Readonly<Record<string, string>> | undefined;
  readonly channels: readonly string[] | null;
  readonly operations: ToolOperations;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a grant limits a tool call at all: a rule other than allow, or a channel limit, which refuses every call that is not a read of one of its channels. */
function limitsCalls(grant: GrantOnHost): boolean {
  return limitsToolCalls(grant.access) || grant.channels !== null;
}

function plainArgument(args: unknown, name: string): string | null {
  if (typeof args !== "object" || args === null || Array.isArray(args))
    return null;
  const value = (args as Record<string, unknown>)[name];
  return typeof value === "string" ? value : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule a channel-limited grant gives one tool call, and whether the channel check itself gave the block: the rule of the grant's tool access for a tool the Template names as a read of one channel, when the call's channel argument is one of the limit's ids; block for every other call, still under the limit. Unknown tools, an argument that is missing, not a string or not an id in the limit, and a channel named rather than identified are all blocked, so the limit is an allow-list. A picked-channel read whose own rule blocks keeps that rule, so its refusal is the ordinary one. */
function ruleInChannelLimit(
  grant: GrantOnHost,
  tool: string,
  args: unknown,
): { readonly rule: ToolRule; readonly channelLimit?: true } {
  if (!grant.channelReads || !Object.hasOwn(grant.channelReads, tool))
    return { rule: "block", channelLimit: true };
  const argument = grant.channelReads[tool]!;
  const channel = plainArgument(args, argument);
  if (channel === null || !grant.channels?.includes(channel))
    return { rule: "block", channelLimit: true };
  return { rule: ruleOfTool(grant.access, grant.readTools, tool) };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a Connection injects a credential on a host, so a request the gateway sends there carries that Connection's credential even when it reads no MCP server, as a header-only Connection on the Slack host does. */
function addressesHost(connection: Connection, host: string): boolean {
  return connection.contributions.some(
    (contribution) =>
      contribution.kind === "egress-inject" &&
      contribution.host.toLowerCase().split(":")[0] === host,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP host a Template names, for a channel-limited grant whose stored Connection cannot be read for its own server. Null when the Template names none. */
function templateMcpHost(
  template: ToolAccessTemplate | null | undefined,
): string | null {
  if (!template || template.authKind === "none") return null;
  for (const entry of template.contributions) {
    if (entry.kind !== "mcp-entry") continue;
    try {
      return new URL(entry.url).hostname;
    } catch {
      return null;
    }
  }
  return null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Hosts a grant limits a request on, or null when nothing places it so it limits every request. Those are the MCP server the stored Connection reads and, for a grant that carries a channel limit, the MCP server its Template names, since the Template is what says where the limit applies and a stored row that disagrees must not move it off. A grant with no readable server and no channel limit limits nothing. */
function placedHosts(
  grant: GrantedConnection,
  template: ToolAccessTemplate | null | undefined,
): readonly string[] | null {
  const server = mcpServerOf(grant.connection)?.host;
  if (grant.channels === null) return server === undefined ? [] : [server];
  const templateHost = templateMcpHost(template);
  if (server === undefined)
    return templateHost === null ? null : [templateHost];
  if (templateHost === null || templateHost === server) return [server];
  return [server, templateHost];
}

function limitingConnectionOf(connection: Connection): LimitingConnection {
  return {
    connectionId: connection.id,
    connectionName: connection.name,
    templateId: connection.templateId,
  };
}

function grantsOnHost(
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  host: string,
): (GrantOnHost & { readonly id: string; readonly seen: boolean })[] {
  return granted.flatMap((grant) => {
    const template = templateOf(grant.connection.templateId);
    const placed = placedHosts(grant, template);
    if (placed !== null && !placed.includes(host)) return [];
    return [
      {
        id: grant.connection.id,
        seen: mcpServerOf(grant.connection)?.host === host,
        connection: limitingConnectionOf(grant.connection),
        access: grantAccessOf(grant, template),
        readTools: readToolsOf(grant.connection, template),
        channelReads: template?.toolAccess?.channelReads,
        channels: grant.channels,
        operations: toolOperationsOf(template),
      },
    ];
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the grant a refusal names on a host: a channel-limited grant that blocks first, then any channel-limited grant, then a grant that blocks, then the first of the rest. A channel limit comes first because it refuses more than a rule does, and its refusal says what to change. */
function shownGrant(grants: readonly GrantOnHost[]): GrantOnHost | undefined {
  return (
    grants.find(
      (grant) => grant.channels !== null && blocksAny(grant.access),
    ) ??
    grants.find((grant) => grant.channels !== null) ??
    grants.find((grant) => blocksAny(grant.access)) ??
    grants[0]
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool-access limit that applies to one request an Agent sends to a host, or null when nothing limits it. A granted Connection whose MCP server is on that host limits a request when its grant has a rule other than allow or a channel limit, or for an Agent with Sentry on (`everyGrant`), whose every call the company security policy's rules may decide, and every channel-limited grant on the host limits it too, so a second Connection there cannot lift a limit. A channel-limited grant whose stored Connection and Template name no server limits every request, since nothing places it elsewhere. A request that names a limiting Connection gets that grant's rules. Any other request can still leave with a granted credential, because the gateway adds one where nothing contests the host, so it is decided by every grant of the Agent there. The channel limit is checked here, call by call, before anything else; the tool-access policy then gives each tool the strictest rule of the Agent's grants that decide the request. Block comes first because it refuses at once and never asks a person for an approval they did not expect. A call's operations are read by the Connections that decide it, each with its Template's own operations over the shipped ones: the named Connection's and each channel-limited grant's on the host, else every grant's there, since each operation is decided and the strictest wins. */
export function toolAccessFor(
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  request: { host: string; connectionId: string | null },
  opts: { everyGrant?: boolean } = {},
): ToolAccessLimit | null {
  const onHost = grantsOnHost(granted, templateOf, request.host);
  const named = onHost.find((grant) => grant.id === request.connectionId);
  const subjects = [
    ...new Set([
      ...(named ? [named] : onHost),
      ...onHost.filter((grant) => grant.channels !== null),
    ]),
  ];
  const namedAny = granted.find(
    (grant) =>
      grant.connection.id === request.connectionId &&
      addressesHost(grant.connection, request.host),
  );
  const namedConnection =
    named?.connection ??
    (namedAny ? limitingConnectionOf(namedAny.connection) : undefined);
  /* UNIT_BOUNDARY_DESCRIPTION: which Connection an allowed or asked call is attributed to: the one the request addressed when the Agent holds it, since its gateway adds that Connection's credential and a hold must be filed and keyed for it; else the grant that gave the rule. A block always names the grant that blocked. */
  const attributed = (
    rule: ToolRule,
    grant: GrantOnHost,
  ): LimitingConnection =>
    rule === "block" ? grant.connection : (namedConnection ?? grant.connection);
  const limiting = subjects.filter(
    (grant) => opts.everyGrant === true || limitsCalls(grant),
  );
  const shown = shownGrant(limiting);
  if (!shown) return null;
  const allowedTo = attributed("allow", shown);
  const operations = subjects.map((grant) => grant.operations);
  /* UNIT_BOUNDARY_DESCRIPTION: the operations of one call of the request as the Connections that decide it read them, each with its Template's own operations over the shipped ones: the union, since each operation is decided and the strictest wins. */
  const operationsOfCall = (tool: string, args: unknown): string[] => [
    ...new Set(operations.flatMap((ops) => ops.operationsOfCall(tool, args))),
  ];
  return {
    ...shown.connection,
    channelLimited: shown.channels !== null,
    channelStep(tool, args) {
      let unseen: {
        rule: Exclude<ToolRule, "ask_once">;
        connection: LimitingConnection;
        rank: number;
      } | null = null;
      let unread: LimitingConnection | null = null;
      let unplaced: LimitingConnection | undefined;
      for (const [rank, grant] of subjects.entries()) {
        if (grant.channels === null) continue;
        const decided = ruleInChannelLimit(grant, tool, args);
        if (decided.channelLimit)
          return { refused: true, by: "channel", connection: grant.connection };
        if (grant.seen) continue;
        if (opts.everyGrant === true) {
          unplaced ??= grant.connection;
          continue;
        }
        if (operationRulesOf(grant.access).some((rule) => rule.tool === tool))
          unread ??= grant.connection;
        else if (STRICTNESS[decided.rule] > STRICTNESS[unseen?.rule ?? "allow"])
          unseen = {
            rule: decided.rule === "ask_once" ? "ask" : decided.rule,
            connection: attributed(decided.rule, grant),
            rank,
          };
      }
      if (unread)
        return { refused: true, by: "operation rules", connection: unread };
      return { refused: false, unseen, ...(unplaced ? { unplaced } : {}) };
    },
    deciders: named
      ? [named, ...subjects.filter((grant) => grant.channels !== null)]
          .filter(
            (grant, index, all) => grant.seen && all.indexOf(grant) === index,
          )
          .map((grant) => grant.id)
      : subjects.some((grant) => grant.seen)
        ? [request.connectionId]
        : [],
    rank(connectionId) {
      const rank = subjects.findIndex((grant) => grant.id === connectionId);
      return rank === -1 ? subjects.length : rank;
    },
    subject(connectionId) {
      return (
        subjects.find((grant) => grant.id === connectionId)?.connection ?? null
      );
    },
    attributed(rule, deciding) {
      if (rule === "block") return deciding;
      if (rule === "ask") return namedConnection ?? deciding;
      return allowedTo;
    },
    operationsOfCall,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a granted Connection that limits the tool calls of its Agent, on any host, or null when every grant the gateway reads allows every tool and holds no channel limit (any grant, with `everyGrant`). A channel-limited grant counts as limiting, and comes first like one that blocks, and a limited grant nothing can place limits every host. It is for a request whose real host the gateway did not say. */
export function heldToolAccess(
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  opts: { everyGrant?: boolean } = {},
): LimitingConnection | null {
  const limiting = granted.flatMap((grant) => {
    const template = templateOf(grant.connection.templateId);
    const placed = placedHosts(grant, template);
    if (placed !== null && placed.length === 0) return [];
    const onHost: GrantOnHost = {
      connection: limitingConnectionOf(grant.connection),
      access: grantAccessOf(grant, template),
      readTools: readToolsOf(grant.connection, template),
      channelReads: template?.toolAccess?.channelReads,
      channels: grant.channels,
      operations: toolOperationsOf(template),
    };
    return opts.everyGrant === true || limitsCalls(onHost) ? [onHost] : [];
  });
  return shownGrant(limiting)?.connection ?? null;
}
