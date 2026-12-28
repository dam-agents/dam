import {
  type ArgumentRule,
  argumentRuleSchema,
  type ConnectionTool,
  type GrantToolAccess,
  toolEntryOf,
  type ToolRule,
  toolRuleSchema,
  withToolEntry,
  wordsOfExpressions,
  writesWithoutAsking as writesUnasked,
} from "api-server-api";
import { err, ok, type Result } from "../../../result.js";

const RULES_HINT = toolRuleSchema.options.join("|");

export interface ToolAccessFlags {
  read?: string;
  write?: string;
  tool: readonly string[];
  resetTool: readonly string[];
  when: readonly string[];
  clearWhen: readonly string[];
}

export interface ToolAccessChange {
  read?: ToolRule;
  write?: ToolRule;
  tools: ReadonlyMap<string, ToolRule>;
  reset: ReadonlySet<string>;
  when: ReadonlyMap<string, readonly ArgumentRule[]>;
  clearWhen: ReadonlySet<string>;
}

export function hasToolAccessFlags(flags: ToolAccessFlags): boolean {
  return (
    flags.read !== undefined ||
    flags.write !== undefined ||
    flags.tool.length > 0 ||
    flags.resetTool.length > 0 ||
    flags.when.length > 0 ||
    flags.clearWhen.length > 0
  );
}

function parseToolRule(raw: string): ToolRule | null {
  const parsed = toolRuleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseToolFlag(raw: string): Result<[string, ToolRule], string> {
  const at = raw.lastIndexOf("=");
  const name = at > 0 ? raw.slice(0, at).trim() : "";
  const rule = at > 0 ? parseToolRule(raw.slice(at + 1).trim()) : null;
  if (name === "" || rule === null) {
    return err(`--tool takes <name>=${RULES_HINT}, not '${raw}'`);
  }
  return ok([name, rule]);
}

const WHEN_HINT =
  '--when takes <tool>=<rule as JSON>, such as issue_write={"matchExpressions":[{"key":"state","operator":"In","values":["closed"]}],"rule":"block"}';

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseWhenFlag(raw: string): Result<[string, ArgumentRule], string> {
  const at = raw.indexOf("={");
  const name = at > 0 ? raw.slice(0, at).trim() : "";
  if (name === "") return err(`${WHEN_HINT}, not '${raw}'`);
  const json = parseJson(raw.slice(at + 1));
  if (json === undefined)
    return err(`${WHEN_HINT}; the rule for ${name} is not JSON`);
  const rule = argumentRuleSchema.safeParse(json);
  if (!rule.success) {
    const { message, path } = rule.error.issues[0]!;
    return err(
      `${WHEN_HINT}; the rule for ${name} is not one: ${message}${path.length > 0 ? `, at ${path.join(".")}` : ""}`,
    );
  }
  return ok([name, rule.data]);
}

function namesOf(
  flag: string,
  raw: readonly string[],
): Result<Set<string>, string> {
  const names = new Set(raw.map((name) => name.trim()));
  return names.has("") ? err(`${flag} takes a tool name`) : ok(names);
}

// UNIT_BOUNDARY_DESCRIPTION: reads the flags that change one Agent's tool access on an MCP Connection into one change, before the CLI asks the server anything. It answers null when no such flag was given, so the command only shows the access. A tool given twice, or given a rule and a reset at once, is refused, because the two flags would say different things.
export function parseToolAccessFlags(
  flags: ToolAccessFlags,
): Result<ToolAccessChange | null, string> {
  if (!hasToolAccessFlags(flags)) return ok(null);
  const read = flags.read === undefined ? undefined : parseToolRule(flags.read);
  if (read === null) return err(`--read takes ${RULES_HINT}`);
  const write =
    flags.write === undefined ? undefined : parseToolRule(flags.write);
  if (write === null) return err(`--write takes ${RULES_HINT}`);

  const tools = new Map<string, ToolRule>();
  for (const raw of flags.tool) {
    const parsed = parseToolFlag(raw);
    if (!parsed.ok) return parsed;
    const [name, rule] = parsed.value;
    const earlier = tools.get(name);
    if (earlier !== undefined && earlier !== rule) {
      return err(`--tool gives ${name} two rules: ${earlier} and ${rule}`);
    }
    tools.set(name, rule);
  }
  const named = namesOf("--reset-tool", flags.resetTool);
  if (!named.ok) return named;
  const reset = named.value;
  const both = [...reset].filter((name) => tools.has(name));
  if (both.length > 0) {
    return err(
      `--tool and --reset-tool both name ${both.join(", ")}; pass one of them`,
    );
  }
  const when = new Map<string, readonly ArgumentRule[]>();
  for (const raw of flags.when) {
    const parsed = parseWhenFlag(raw);
    if (!parsed.ok) return parsed;
    const [name, rule] = parsed.value;
    when.set(name, [...(when.get(name) ?? []), rule]);
  }
  const clearWhen = namesOf("--clear-when", flags.clearWhen);
  if (!clearWhen.ok) return clearWhen;
  return ok({
    ...(read !== undefined && { read }),
    ...(write !== undefined && { write }),
    tools,
    reset,
    when,
    clearWhen: clearWhen.value,
  });
}

// UNIT_BOUNDARY_DESCRIPTION: every tool a change names, once.
export function changedTools(change: ToolAccessChange): readonly string[] {
  return [
    ...new Set([
      ...change.tools.keys(),
      ...change.reset,
      ...change.when.keys(),
      ...change.clearWhen,
    ]),
  ];
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

function once(rules: readonly ArgumentRule[]): ArgumentRule[] {
  const seen = new Set<string>();
  return rules.filter((rule) => {
    const key = canonicalJson(rule);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// UNIT_BOUNDARY_DESCRIPTION: a tool access with one change made. A tool's rule and its argument rules change apart: a new rule or a reset keeps the argument rules, and new argument rules join the ones there are unless the change clears those. A rule the tool already has, whatever the order of its keys, is not added again.
export function changeToolAccess(
  current: GrantToolAccess,
  change: ToolAccessChange,
): GrantToolAccess {
  const groups: GrantToolAccess = {
    ...current,
    read: change.read ?? current.read,
    write: change.write ?? current.write,
  };
  return changedTools(change).reduce((access, name) => {
    const entry = toolEntryOf(access, name);
    const rule = change.reset.has(name)
      ? undefined
      : (change.tools.get(name) ?? entry.rule);
    const kept = change.clearWhen.has(name) ? [] : entry.when;
    return withToolEntry(access, name, {
      ...(rule && { rule }),
      when: once([...kept, ...(change.when.get(name) ?? [])]),
    });
  }, groups);
}

export function ruleOfTool(
  access: GrantToolAccess,
  tool: ConnectionTool,
): ToolRule {
  return (
    toolEntryOf(access, tool.name).rule ??
    (tool.readOnly ? access.read : access.write)
  );
}

export function isException(
  access: GrantToolAccess,
  tool: ConnectionTool,
): boolean {
  return toolEntryOf(access, tool.name).rule !== undefined;
}

export function unlistedNames(
  names: Iterable<string>,
  tools: readonly ConnectionTool[] | null,
): string[] {
  if (tools === null) return [];
  const listed = new Set(tools.map((t) => t.name));
  return [...names].filter((name) => !listed.has(name));
}

export function writesWithoutAsking(
  access: GrantToolAccess,
  tools: readonly ConnectionTool[] | null,
): boolean {
  return writesUnasked(
    access,
    (tools ?? []).filter((t) => t.readOnly).map((t) => t.name),
  );
}

function verbOf(rule: ToolRule): string {
  switch (rule) {
    case "allow":
      return "allows";
    case "ask":
      return "asks before";
    case "block":
      return "blocks";
  }
}

function groupsPhrase(read: ToolRule, write: ToolRule): string {
  if (read === "allow" && write === "allow") return "allows everything";
  if (read === "allow" && write === "ask") return "asks before writing";
  if (read === "allow" && write === "block") return "read only";
  if (read === "ask" && write === "ask") return "asks before every tool";
  if (read === "block" && write === "block") return "blocks everything";
  return `${verbOf(read)} reads, ${verbOf(write)} writes`;
}

export function formatToolAccess(access: GrantToolAccess): string {
  const entries = Object.keys(access.overrides).map((name) =>
    toolEntryOf(access, name),
  );
  const exceptions = entries.filter(({ rule }) => rule !== undefined).length;
  const byArguments = entries.filter(({ when }) => when.length > 0).length;
  return [
    groupsPhrase(access.read, access.write),
    ...(exceptions > 0
      ? [`${exceptions} exception${exceptions === 1 ? "" : "s"}`]
      : []),
    ...(byArguments > 0
      ? [
          `rules for some calls of ${byArguments} tool${byArguments === 1 ? "" : "s"}`,
        ]
      : []),
  ].join(", ");
}

// UNIT_BOUNDARY_DESCRIPTION: the argument rules of one tool, one line each: the rule and the expressions a call must meet.
export function argumentRuleLines(
  access: GrantToolAccess,
  name: string,
): string[] {
  return toolEntryOf(access, name).when.map(
    ({ matchExpressions, rule }) =>
      `${rule} when ${wordsOfExpressions(matchExpressions)}`,
  );
}

export function toolAccessLines(access: GrantToolAccess): string[] {
  return [
    `  Read tools: ${access.read}`,
    `  Write tools and tools not in the list: ${access.write}`,
    ...Object.keys(access.overrides).flatMap((name) => {
      const { rule } = toolEntryOf(access, name);
      return [
        ...(rule ? [`  Exception: ${name} ${rule}`] : []),
        ...argumentRuleLines(access, name).map(
          (line) => `  By arguments: ${name} ${line}`,
        ),
      ];
    }),
  ];
}

export function writesWithoutAskingNote(
  agentName: string,
  connectionName: string,
): string {
  return (
    `note: ${agentName} calls some tools of ${connectionName} that post or change things as you without asking, ` +
    `and so can anyone who can talk to ${agentName}; ` +
    `\`dam connection tools ${connectionName} --agent ${agentName}\` shows which ones\n`
  );
}
