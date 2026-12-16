import {
  operationNamesOf,
  toolRuleSchema,
  type ConnectionTool,
  type GrantToolAccess,
  type ToolAnswerRule,
  type ToolOperationNames,
  type ToolRule,
} from "api-server-api";
import { err, ok, type Result } from "../../../result.js";

const RULES_HINT = toolRuleSchema.options.join("|");

export interface ToolAccessFlags {
  read?: string;
  write?: string;
  tool: readonly string[];
  resetTool: readonly string[];
  operation?: readonly string[];
  resetOperation?: readonly string[];
}

export interface ToolOperationRef {
  tool: string;
  operation: string;
}

export interface ToolAccessChange {
  read?: ToolRule;
  write?: ToolRule;
  tools: ReadonlyMap<string, ToolRule>;
  reset: ReadonlySet<string>;
  operations?: readonly (ToolOperationRef & { rule: ToolRule })[];
  resetOperations?: readonly ToolOperationRef[];
}

export function hasToolAccessFlags(flags: ToolAccessFlags): boolean {
  return (
    flags.read !== undefined ||
    flags.write !== undefined ||
    flags.tool.length > 0 ||
    flags.resetTool.length > 0 ||
    (flags.operation ?? []).length > 0 ||
    (flags.resetOperation ?? []).length > 0
  );
}

const OPERATION_HINT = "<tool>.<operation>";

function operationKey(ref: ToolOperationRef): string {
  return `${ref.tool}.${ref.operation}`;
}

// UNIT_BOUNDARY_DESCRIPTION: reads `<tool>.<operation>` into a tool and an operation, such as issue_write.close. Which operations a tool has is the Connection's to say, so `unknownOperationOf` checks them once the Connection is read.
function parseOperationRef(
  flag: string,
  raw: string,
): Result<ToolOperationRef, string> {
  const dot = raw.lastIndexOf(".");
  const tool = dot > 0 ? raw.slice(0, dot).trim() : "";
  const operation = dot > 0 ? raw.slice(dot + 1).trim() : "";
  if (tool === "" || operation === "")
    return err(`${flag} takes ${OPERATION_HINT}, not '${raw}'`);
  return ok({ tool, operation });
}

// UNIT_BOUNDARY_DESCRIPTION: says why a change names an operation the Connection does not read from its tool's calls, or null when each operation it names is one of them. The operations are the Connection's own (`ConnectionToolAccess.operations`), its Template's over the shipped ones: a tool that does one thing has none, and a tool that has them names which.
export function unknownOperationOf(
  change: ToolAccessChange,
  operations: ToolOperationNames,
): string | null {
  const named = [
    ...(change.operations ?? []).map((ref) => ["--operation", ref] as const),
    ...(change.resetOperations ?? []).map(
      (ref) => ["--reset-operation", ref] as const,
    ),
  ];
  for (const [flag, { tool, operation }] of named) {
    const known = operationNamesOf(operations, tool);
    if (known.length === 0)
      return `${flag}: ${tool} has no operations; give it a rule with --tool`;
    if (!known.includes(operation))
      return `${flag}: ${tool} has no operation '${operation}'; its operations are ${known.join(", ")}`;
  }
  return null;
}

function parseOperationFlags(
  flags: ToolAccessFlags,
): Result<
  Pick<Required<ToolAccessChange>, "operations" | "resetOperations">,
  string
> {
  const rules = new Map<string, ToolOperationRef & { rule: ToolRule }>();
  for (const raw of flags.operation ?? []) {
    const at = raw.lastIndexOf("=");
    const rule = at > 0 ? parseToolRule(raw.slice(at + 1).trim()) : null;
    if (rule === null)
      return err(
        `--operation takes ${OPERATION_HINT}=${RULES_HINT}, not '${raw}'`,
      );
    const ref = parseOperationRef("--operation", raw.slice(0, at));
    if (!ref.ok) return ref;
    const key = operationKey(ref.value);
    const earlier = rules.get(key);
    if (earlier !== undefined && earlier.rule !== rule)
      return err(
        `--operation gives ${key} two rules: ${earlier.rule} and ${rule}`,
      );
    rules.set(key, { ...ref.value, rule });
  }
  const resets = new Map<string, ToolOperationRef>();
  for (const raw of flags.resetOperation ?? []) {
    const ref = parseOperationRef("--reset-operation", raw);
    if (!ref.ok) return ref;
    resets.set(operationKey(ref.value), ref.value);
  }
  const both = [...resets.keys()].filter((key) => rules.has(key));
  if (both.length > 0)
    return err(
      `--operation and --reset-operation both name ${both.join(", ")}; pass one of them`,
    );
  return ok({
    operations: [...rules.values()],
    resetOperations: [...resets.values()],
  });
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

// UNIT_BOUNDARY_DESCRIPTION: reads the flags that change one Agent's tool access on an MCP Connection into one change, before the CLI asks the server anything; whether the Connection has the operations it names is checked once the Connection is read (`unknownOperationOf`). It answers null when no such flag was given, so the command only shows the access. A tool given twice, or given a rule and a reset at once, is refused, because the two flags would say different things.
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
  const reset = new Set(flags.resetTool.map((name) => name.trim()));
  if (reset.has("")) return err("--reset-tool takes a tool name");
  const both = [...reset].filter((name) => tools.has(name));
  if (both.length > 0) {
    return err(
      `--tool and --reset-tool both name ${both.join(", ")}; pass one of them`,
    );
  }
  const operations = parseOperationFlags(flags);
  if (!operations.ok) return operations;
  return ok({
    ...(read !== undefined && { read }),
    ...(write !== undefined && { write }),
    tools,
    reset,
    ...operations.value,
  });
}

export function changeToolAccess(
  current: GrantToolAccess,
  change: ToolAccessChange,
): GrantToolAccess {
  const overrides = new Map(Object.entries(current.overrides));
  for (const name of change.reset) overrides.delete(name);
  for (const [name, rule] of change.tools) overrides.set(name, rule);
  const operations = new Map(
    operationRules(current).map((rule) => [operationKey(rule), rule]),
  );
  for (const ref of change.resetOperations ?? [])
    operations.delete(operationKey(ref));
  for (const rule of change.operations ?? [])
    operations.set(operationKey(rule), rule);
  const byTool = new Map<string, [string, ToolRule][]>();
  for (const { tool, operation, rule } of operations.values())
    byTool.set(tool, [...(byTool.get(tool) ?? []), [operation, rule]]);
  return {
    read: change.read ?? current.read,
    write: change.write ?? current.write,
    overrides: Object.fromEntries(overrides),
    ...(byTool.size > 0 && {
      operations: Object.fromEntries(
        [...byTool].map(([tool, rules]) => [tool, Object.fromEntries(rules)]),
      ),
    }),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the rules a change gives the mode they already have, as the server names a rule: a group, a tool or an operation. The save sends them as chosen, so a mode the owner gives by hand stays the owner's, also one equal to the rule from the Agent's description; a rule the change gives another mode is the owner's anyway, and a reset names none.
export function chosenScopesOf(
  current: GrantToolAccess,
  change: ToolAccessChange,
): ToolAnswerRule[] {
  const stored = new Map(
    operationRules(current).map((rule) => [operationKey(rule), rule.rule]),
  );
  return [
    ...(["read", "write"] as const)
      .filter((group) => change[group] === current[group])
      .map((group) => ({ group })),
    ...[...change.tools]
      .filter(([tool, rule]) => overrideOf(current, tool) === rule)
      .map(([tool]) => ({ tool })),
    ...(change.operations ?? [])
      .filter((rule) => stored.get(operationKey(rule)) === rule.rule)
      .map(({ tool, operation }) => ({ tool, operation })),
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: the rule of each operation a tool access names, as tool, operation and rule.
export function operationRules(
  access: GrantToolAccess,
): (ToolOperationRef & { rule: ToolRule })[] {
  return Object.entries(access.operations ?? {}).flatMap(([tool, rules]) =>
    Object.entries(rules).map(([operation, rule]) => ({
      tool,
      operation,
      rule,
    })),
  );
}

function overrideOf(
  access: GrantToolAccess,
  name: string,
): ToolRule | undefined {
  return Object.hasOwn(access.overrides, name)
    ? access.overrides[name]
    : undefined;
}

export function ruleOfTool(
  access: GrantToolAccess,
  tool: ConnectionTool,
): ToolRule {
  return (
    overrideOf(access, tool.name) ??
    (tool.readOnly ? access.read : access.write)
  );
}

export function isException(
  access: GrantToolAccess,
  tool: ConnectionTool,
): boolean {
  return overrideOf(access, tool.name) !== undefined;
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
  if (access.write === "allow") return true;
  const readTools = new Set(
    (tools ?? []).filter((t) => t.readOnly).map((t) => t.name),
  );
  return (
    Object.entries(access.overrides).some(
      ([name, rule]) => rule === "allow" && !readTools.has(name),
    ) ||
    operationRules(access).some(
      ({ tool, rule }) => rule === "allow" && !readTools.has(tool),
    )
  );
}

function verbOf(rule: ToolRule): string {
  switch (rule) {
    case "allow":
      return "allows";
    case "ask":
      return "asks before";
    case "ask_once":
      return "asks once before";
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
  const exceptions =
    Object.keys(access.overrides).length + operationRules(access).length;
  const phrase = groupsPhrase(access.read, access.write);
  if (exceptions === 0) return phrase;
  return `${phrase}, ${exceptions} exception${exceptions === 1 ? "" : "s"}`;
}

export function toolAccessLines(access: GrantToolAccess): string[] {
  return [
    `  Read tools: ${access.read}`,
    `  Write tools and tools not in the list: ${access.write}`,
    ...Object.entries(access.overrides).map(
      ([name, rule]) => `  Exception: ${name} ${rule}`,
    ),
    ...operationRules(access).map(
      (rule) => `  Exception: ${operationKey(rule)} ${rule.rule}`,
    ),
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
