import {
  type ConnectionTool,
  type GrantToolAccess,
  type GrantToolAnswer,
  type GrantToolOrigin,
  operationNamesOf,
  type ToolAnswerRule,
  type ToolOperationNames,
  type ToolRule,
} from "api-server-api";
import { match } from "ts-pattern";

export type ToolGroup = "read" | "write";

export type ListedTools = readonly ConnectionTool[] | null;

export type AccessTone = "writes" | "asks" | "quiet";

export interface AccessSummary {
  text: string;
  tone: AccessTone;
}

export interface GroupTool {
  name: string;
  listed: boolean;
}

export const TOOL_GROUP_TITLE: Record<ToolGroup, string> = {
  read: "Tools that read",
  write: "Tools that post or change",
};

export const TOOL_RULES: readonly ToolRule[] = [
  "allow",
  "ask",
  "ask_once",
  "block",
];

// UNIT_BOUNDARY_DESCRIPTION: one string per rule a remembered answer can belong to, a group, a tool or an operation of a tool.
export function answerRuleKey(rule: ToolAnswerRule): string {
  if ("group" in rule) return `group:${rule.group}`;
  return "operation" in rule
    ? `operation:${rule.tool}:${rule.operation}`
    : `tool:${rule.tool}`;
}

function sameAnswerRule(a: ToolAnswerRule, b: ToolAnswerRule): boolean {
  return answerRuleKey(a) === answerRuleKey(b);
}

function savedRuleOf(
  access: GrantToolAccess,
  rule: ToolAnswerRule,
): ToolRule | undefined {
  if ("group" in rule) return access[rule.group];
  return "operation" in rule
    ? ownOperationRuleOf(access, rule.tool, rule.operation)
    : overrideOf(access, rule.tool);
}

// UNIT_BOUNDARY_DESCRIPTION: the remembered answer the dialog shows on one rule: the rule's answer, while the rule is Ask once both as saved and in the draft. A draft that changes the rule's mode hides it, since saving forgets it.
export function shownAnswerOf(
  answers: readonly GrantToolAnswer[],
  saved: GrantToolAccess,
  draft: GrantToolAccess,
  rule: ToolAnswerRule,
): GrantToolAnswer | null {
  if (savedRuleOf(saved, rule) !== "ask_once") return null;
  if (savedRuleOf(draft, rule) !== "ask_once") return null;
  return answers.find((answer) => sameAnswerRule(answer.rule, rule)) ?? null;
}

// UNIT_BOUNDARY_DESCRIPTION: whether the draft keeps one rule as saved: the grant stores it, and the draft gives it the same mode.
export function keepsSavedRule(
  saved: GrantToolAccess,
  draft: GrantToolAccess,
  rule: ToolAnswerRule,
): boolean {
  const before = savedRuleOf(saved, rule);
  return before !== undefined && savedRuleOf(draft, rule) === before;
}

// UNIT_BOUNDARY_DESCRIPTION: where the rule the dialog shows came from: the stored rule's origin, while the draft keeps the rule as saved. A draft that changes the rule hides it, since saving makes the rule the person's own; a rule the grant does not store has none.
export function shownOriginOf(
  origins: readonly GrantToolOrigin[],
  saved: GrantToolAccess,
  draft: GrantToolAccess,
  rule: ToolAnswerRule,
): GrantToolOrigin | null {
  if (!keepsSavedRule(saved, draft, rule)) return null;
  return origins.find((origin) => sameAnswerRule(origin.rule, rule)) ?? null;
}

// UNIT_BOUNDARY_DESCRIPTION: the stored origin of one rule as saved, whatever the draft does to it, or null for a rule the grant does not store.
export function savedOriginOf(
  origins: readonly GrantToolOrigin[],
  rule: ToolAnswerRule,
): GrantToolOrigin | null {
  return origins.find((origin) => sameAnswerRule(origin.rule, rule)) ?? null;
}

// UNIT_BOUNDARY_DESCRIPTION: the tool's own rule, or undefined. It reads only the overrides' own keys, so a tool named like a built-in property of an object, such as `toString`, has no rule by accident.
export function overrideOf(
  access: GrantToolAccess,
  name: string,
): ToolRule | undefined {
  return Object.prototype.hasOwnProperty.call(access.overrides, name)
    ? access.overrides[name]
    : undefined;
}

// UNIT_BOUNDARY_DESCRIPTION: the group a tool belongs to. A tool is in the read group only where the stored list marks it as read only; a tool the list does not name is in the write group, as the gateway treats it.
export function toolGroupOf(name: string, tools: ListedTools): ToolGroup {
  return tools?.find((t) => t.name === name)?.readOnly ? "read" : "write";
}

export function toolRuleOf(
  access: GrantToolAccess,
  name: string,
  tools: ListedTools,
): ToolRule {
  return overrideOf(access, name) ?? access[toolGroupOf(name, tools)];
}

// UNIT_BOUNDARY_DESCRIPTION: the rule of one operation of a tool, as the gateway decides a call of that operation: the operation's own rule, else its tool's rule.
export function operationRuleOf(
  access: GrantToolAccess,
  name: string,
  operation: string,
  tools: ListedTools,
): ToolRule {
  return (
    ownOperationRuleOf(access, name, operation) ??
    toolRuleOf(access, name, tools)
  );
}

function ownOperationRuleOf(
  access: GrantToolAccess,
  name: string,
  operation: string,
): ToolRule | undefined {
  const operations = access.operations ?? {};
  if (!Object.prototype.hasOwnProperty.call(operations, name)) return undefined;
  const rules = operations[name]!;
  return Object.prototype.hasOwnProperty.call(rules, operation)
    ? rules[operation]
    : undefined;
}

export interface ToolOperation {
  name: string;
  rule: ToolRule;
  exception: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: the operations of a tool that does several things through its arguments, as the Connection reads its calls (`ConnectionToolAccess.operations`, its Template's own over the shipped ones), each with the rule a call of it gets and whether that rule is its own, an exception to its tool's rule. A tool that does one thing has none.
export function operationsOf(
  access: GrantToolAccess,
  name: string,
  tools: ListedTools,
  operations: ToolOperationNames,
): readonly ToolOperation[] {
  return operationNamesOf(operations, name).map((operation) => ({
    name: operation,
    rule: operationRuleOf(access, name, operation, tools),
    exception: ownOperationRuleOf(access, name, operation) !== undefined,
  }));
}

function isListed(name: string, tools: ListedTools): boolean {
  return (tools ?? []).some((t) => t.name === name);
}

// UNIT_BOUNDARY_DESCRIPTION: the tools that have their own rule but that the stored list does not name, because the list was never read, a read failed, or the server dropped the tool. The gateway still applies their rule, and they belong to the write group.
export function unlistedOverrides(
  access: GrantToolAccess,
  tools: ListedTools,
): readonly ConnectionTool[] {
  return Object.keys(access.overrides)
    .filter((name) => !isListed(name, tools))
    .map((name) => ({ name, readOnly: false }));
}

// UNIT_BOUNDARY_DESCRIPTION: the tools a group shows in the dialog: the listed tools of that group, and in the write group also every tool with its own rule that the list does not name.
export function toolsOfGroup(
  access: GrantToolAccess,
  tools: ListedTools,
  group: ToolGroup,
): readonly GroupTool[] {
  const listed = (tools ?? [])
    .filter((t) => (group === "read") === t.readOnly)
    .map(({ name }) => ({ name, listed: true }));
  if (group === "read") return listed;
  const unlisted = unlistedOverrides(access, tools).map(({ name }) => ({
    name,
    listed: false,
  }));
  return [...listed, ...unlisted];
}

// UNIT_BOUNDARY_DESCRIPTION: the tools of a group with a rule of their own, then the operations of its tools with a rule of their own, named as tool and operation; a rule of its own counts also where it equals what it would follow.
export function exceptionsOf(
  access: GrantToolAccess,
  group: ToolGroup,
  tools: ListedTools,
  operations: ToolOperationNames,
): readonly { name: string; rule: ToolRule }[] {
  const groupTools = toolsOfGroup(access, tools, group);
  const ofTools = groupTools.flatMap(({ name }) => {
    const rule = overrideOf(access, name);
    return rule ? [{ name, rule }] : [];
  });
  const ofOperations = groupTools.flatMap(({ name }) =>
    operationsOf(access, name, tools, operations).flatMap((operation) =>
      operation.exception
        ? [{ name: `${name} ${operation.name}`, rule: operation.rule }]
        : [],
    ),
  );
  return [...ofTools, ...ofOperations];
}

// UNIT_BOUNDARY_DESCRIPTION: sets the rule of a whole group, its Default. Every tool and operation with a rule of its own keeps it, also one that now equals the group's.
export function withGroupRule(
  access: GrantToolAccess,
  group: ToolGroup,
  rule: ToolRule,
  _tools: ListedTools,
): GrantToolAccess {
  return { ...access, [group]: rule };
}

// UNIT_BOUNDARY_DESCRIPTION: sets the rule of one tool as its own, also one equal to its group's Default, since the owner chose it; only the Default choice (`withoutException`) removes it.
export function withToolRule(
  access: GrantToolAccess,
  name: string,
  rule: ToolRule,
  _tools: ListedTools,
): GrantToolAccess {
  return { ...access, overrides: { ...access.overrides, [name]: rule } };
}

export function withoutException(
  access: GrantToolAccess,
  name: string,
): GrantToolAccess {
  const overrides = Object.fromEntries(
    Object.entries(access.overrides).filter(([tool]) => tool !== name),
  );
  return { ...access, overrides };
}

// UNIT_BOUNDARY_DESCRIPTION: sets the rule of one operation of a tool as its own, also one equal to its tool's rule, since the owner chose it; only the Default choice (`withoutOperationException`) removes it.
export function withOperationRule(
  access: GrantToolAccess,
  name: string,
  operation: string,
  rule: ToolRule,
  _tools: ListedTools,
): GrantToolAccess {
  const operations = access.operations ?? {};
  const rules = Object.prototype.hasOwnProperty.call(operations, name)
    ? operations[name]!
    : {};
  return {
    ...access,
    operations: { ...operations, [name]: { ...rules, [operation]: rule } },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: drops the rule of one operation, so it follows its tool's rule again; a tool left with no rule of any operation, and an access left with none, store no operations.
export function withoutOperationException(
  access: GrantToolAccess,
  name: string,
  operation: string,
  _tools: ListedTools,
): GrantToolAccess {
  const operations = Object.fromEntries(
    Object.entries(access.operations ?? {}).flatMap(([tool, rules]) => {
      const kept =
        tool === name
          ? Object.fromEntries(
              Object.entries(rules).filter(([op]) => op !== operation),
            )
          : rules;
      return Object.keys(kept).length > 0 ? [[tool, kept] as const] : [];
    }),
  );
  const { operations: _dropped, ...rest } = access;
  return Object.keys(operations).length > 0 ? { ...rest, operations } : rest;
}

function sameOperations(a: GrantToolAccess, b: GrantToolAccess): boolean {
  const keys = (access: GrantToolAccess) =>
    Object.entries(access.operations ?? {}).flatMap(([name, rules]) =>
      Object.keys(rules).map((operation) => [name, operation] as const),
    );
  return [...keys(a), ...keys(b)].every(
    ([name, operation]) =>
      ownOperationRuleOf(a, name, operation) ===
      ownOperationRuleOf(b, name, operation),
  );
}

export function sameAccess(a: GrantToolAccess, b: GrantToolAccess): boolean {
  const names = new Set([
    ...Object.keys(a.overrides),
    ...Object.keys(b.overrides),
  ]);
  return (
    a.read === b.read &&
    a.write === b.write &&
    [...names].every((name) => overrideOf(a, name) === overrideOf(b, name)) &&
    sameOperations(a, b)
  );
}

// UNIT_BOUNDARY_DESCRIPTION: whether a tool that does not read can run without asking, the same rule as the CLI's: the write group allows, so a tool the server adds later runs at once, or a tool that is not a listed read tool has its own allow, or so does one of its operations.
export function writesWithoutAsking(
  access: GrantToolAccess,
  tools: ListedTools,
): boolean {
  if (access.write === "allow") return true;
  const writes = (name: string) => toolGroupOf(name, tools) === "write";
  return (
    Object.entries(access.overrides).some(
      ([name, rule]) => rule === "allow" && writes(name),
    ) ||
    Object.entries(access.operations ?? {}).some(
      ([name, rules]) =>
        writes(name) && Object.values(rules).some((rule) => rule === "allow"),
    )
  );
}

interface Counts {
  readsAllowed: number;
  writesAllowed: number;
  asked: number;
  blocked: number;
}

function countRules(
  access: GrantToolAccess,
  tools: readonly ConnectionTool[],
  ruleOf: (tool: ConnectionTool) => ToolRule,
): Counts {
  const counts: Counts = {
    readsAllowed: 0,
    writesAllowed: 0,
    asked: 0,
    blocked: 0,
  };
  for (const tool of tools) {
    match(ruleOf(tool))
      .with("allow", () => {
        if (tool.readOnly) counts.readsAllowed++;
        else counts.writesAllowed++;
      })
      .with("ask", "ask_once", () => counts.asked++)
      .with("block", () => counts.blocked++)
      .exhaustive();
  }
  return counts;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function countParts(counts: Counts): string[] {
  const parts: string[] = [];
  if (counts.asked > 0)
    parts.push(`Asks before ${plural(counts.asked, "tool", "tools")}`);
  if (counts.writesAllowed > 0)
    parts.push(
      counts.writesAllowed === 1
        ? "1 writes without asking"
        : `${counts.writesAllowed} write without asking`,
    );
  if (counts.blocked > 0) parts.push(`${counts.blocked} blocked`);
  return parts;
}

function readPhrase(rule: ToolRule): string | null {
  return match(rule)
    .with("allow", () => null)
    .with("ask", () => "Asks before reading")
    .with("ask_once", () => "Asks once before reading")
    .with("block", () => "Blocks reading")
    .exhaustive();
}

function writePhrase(rule: ToolRule): string {
  return match(rule)
    .with("allow", () => "Writes without asking")
    .with("ask", () => "Asks before writing")
    .with("ask_once", () => "Asks once before writing")
    .with("block", () => "Blocks writing")
    .exhaustive();
}

const NEW_TOOLS_WRITE = "new tools write without asking";

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function joined(parts: readonly string[]): string {
  return capitalized(parts.join(" · "));
}

function groupCounts({ read, write }: GrantToolAccess): Counts {
  const rules = [read, write];
  return {
    readsAllowed: read === "allow" ? 1 : 0,
    writesAllowed: write === "allow" ? 1 : 0,
    asked: rules.filter((r) => r === "ask" || r === "ask_once").length,
    blocked: rules.filter((r) => r === "block").length,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the summary of the two group rules alone, as before the tool list is read for the first time.
function groupText(access: GrantToolAccess): string {
  const named = namedSummary(access, groupCounts(access), 1, 1, 2);
  if (named) return named.text;
  return joined(
    [readPhrase(access.read), writePhrase(access.write)].filter(
      (part) => part !== null,
    ),
  );
}

const ALLOWS_EVERYTHING: AccessSummary = {
  text: "Allows everything",
  tone: "writes",
};
const BLOCKS_EVERYTHING: AccessSummary = {
  text: "Blocks everything",
  tone: "quiet",
};
const READ_ONLY: AccessSummary = { text: "Read only", tone: "quiet" };
const ASKS_BEFORE_WRITING: AccessSummary = {
  text: "Asks before writing",
  tone: "asks",
};
const ASKS_ONCE_BEFORE_WRITING: AccessSummary = {
  text: "Asks once before writing",
  tone: "asks",
};

// UNIT_BOUNDARY_DESCRIPTION: the name of a common setting, or null. Only the write group's rule is checked beside the tools, because a tool the server adds later follows it.
function namedSummary(
  access: GrantToolAccess,
  counts: Counts,
  reads: number,
  writes: number,
  total: number,
): AccessSummary | null {
  const allReadsAllowed = counts.readsAllowed === reads;
  return match(access.write)
    .with("allow", () =>
      allReadsAllowed && counts.writesAllowed === writes
        ? ALLOWS_EVERYTHING
        : null,
    )
    .with("block", () => {
      if (counts.blocked === total) return BLOCKS_EVERYTHING;
      return allReadsAllowed && counts.blocked === writes ? READ_ONLY : null;
    })
    .with("ask", () =>
      allReadsAllowed && counts.asked === writes ? ASKS_BEFORE_WRITING : null,
    )
    .with("ask_once", () =>
      allReadsAllowed && counts.asked === writes
        ? ASKS_ONCE_BEFORE_WRITING
        : null,
    )
    .exhaustive();
}

function toneOf(
  access: GrantToolAccess,
  tools: ListedTools,
  asks: boolean,
): AccessTone {
  if (writesWithoutAsking(access, tools)) return "writes";
  return asks ? "asks" : "quiet";
}

// UNIT_BOUNDARY_DESCRIPTION: the summary where no tool is listed: the two group rules, then the tools whose own rule differs from the write group they fall in, since the gateway applies those rules all the same.
function unlistedSummary(access: GrantToolAccess): AccessSummary {
  const differing = unlistedOverrides(access, null).filter(
    (tool) => overrideOf(access, tool.name) !== access.write,
  );
  const counts = countRules(
    access,
    differing,
    (tool) => overrideOf(access, tool.name) ?? access.write,
  );
  const parts = countParts(counts);
  const groups = groupText(access);
  const text =
    parts.length === 0
      ? groups
      : `${groups}, except ${parts.join(" · ").replace(/^A/, "a")}`;
  const asking = (rule: ToolRule) => rule === "ask" || rule === "ask_once";
  const asks = asking(access.read) || asking(access.write) || counts.asked > 0;
  return { text, tone: toneOf(access, null, asks) };
}

// UNIT_BOUNDARY_DESCRIPTION: what one Agent may do with an MCP Connection, in a few words, and its tone: `writes` where a tool that does not read can run without asking, `asks` where a call waits for an answer, `quiet` otherwise. A common setting has its own name, such as "Read only" or "Asks before writing"; any other setting counts its tools. Every tool with its own rule counts, also one the list does not name, and the summary says so when only a tool the server adds later would write without asking.
export function accessSummary(
  access: GrantToolAccess,
  tools: ListedTools,
): AccessSummary {
  const listed = tools ?? [];
  if (listed.length === 0) return unlistedSummary(access);
  const counted = [...listed, ...unlistedOverrides(access, tools)];
  const reads = counted.filter((t) => t.readOnly).length;
  const counts = countRules(access, counted, (tool) =>
    toolRuleOf(access, tool.name, tools),
  );
  const named = namedSummary(
    access,
    counts,
    reads,
    counted.length - reads,
    counted.length,
  );
  if (named) return named;
  const tone = toneOf(access, tools, counts.asked > 0);
  const parts = countParts(counts);
  if (tone === "writes" && counts.writesAllowed === 0)
    parts.push(NEW_TOOLS_WRITE);
  if (parts.length === 0) return { text: groupText(access), tone };
  return { text: joined(parts), tone };
}

const TONE_RANK: Record<AccessTone, number> = { writes: 0, asks: 1, quiet: 2 };

export function byRisk(
  a: AccessSummary | undefined,
  b: AccessSummary | undefined,
): number {
  const rank = (s: AccessSummary | undefined) =>
    s ? TONE_RANK[s.tone] : Object.keys(TONE_RANK).length;
  return rank(a) - rank(b);
}
