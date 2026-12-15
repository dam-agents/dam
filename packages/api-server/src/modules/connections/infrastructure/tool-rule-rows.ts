import type {
  GrantToolAccess,
  ToolAnswerRule,
  ToolMode,
  ToolRule,
} from "api-server-api";
import { accessOfMode, operationRulesOf } from "../domain/tool-access.js";
import type { ToolRuleMode } from "../domain/tool-access-data.js";

export type { ToolRuleMode };

/* UNIT_BOUNDARY_DESCRIPTION: one row of `tool_rules` as the repository reads and writes it: the group of tools it names (`read`, or `other` for every other tool), or the one tool, and later one operation of that tool. */
export interface ToolRuleRow {
  readonly toolGroup: "read" | "other" | null;
  readonly tool: string | null;
  readonly operation: string | null;
  readonly mode: ToolRuleMode;
}

const MODE_OF_RULE: Readonly<Record<ToolRule, ToolRuleMode>> = {
  allow: "allow",
  ask: "ask_always",
  ask_once: "ask_once",
  block: "block",
};

const RULE_OF_MODE: Readonly<Record<ToolRuleMode, ToolRule>> = {
  allow: "allow",
  ask_always: "ask",
  ask_once: "ask_once",
  block: "block",
};

const BLOCK_ALL: GrantToolAccess = {
  read: "block",
  write: "block",
  overrides: {},
};

/* UNIT_BOUNDARY_DESCRIPTION: the rows that store one grant's tool access: one for the read tools, one for every other tool, one for each tool with a rule of its own, and one for each operation with a rule of its own. Ask is stored as ask always, and ask once as ask once. */
export function rowsOfAccess(access: GrantToolAccess): ToolRuleRow[] {
  return [
    {
      toolGroup: "read",
      tool: null,
      operation: null,
      mode: MODE_OF_RULE[access.read],
    },
    {
      toolGroup: "other",
      tool: null,
      operation: null,
      mode: MODE_OF_RULE[access.write],
    },
    ...Object.entries(access.overrides).map(([tool, rule]): ToolRuleRow => ({
      toolGroup: null,
      tool,
      operation: null,
      mode: MODE_OF_RULE[rule],
    })),
    ...operationRulesOf(access).map(
      ({ tool, operation, rule }): ToolRuleRow => ({
        toolGroup: null,
        tool,
        operation,
        mode: MODE_OF_RULE[rule],
      }),
    ),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: the rows that store a Connection's tool mode: the two group rows of the access the mode stands for. */
export function rowsOfMode(mode: ToolMode): ToolRuleRow[] {
  return rowsOfAccess(accessOfMode(mode));
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access the rows of one grant store, or null when the grant has no row and follows its Connection's tool mode. A rule of one operation stays the rule of that operation alone. Rows without both group rules are not an access the api-server wrote, so they block every tool, as an unreadable access did before. */
export function accessOfRows(
  rows: readonly ToolRuleRow[],
): GrantToolAccess | null {
  if (rows.length === 0) return null;
  const read = rows.find((row) => row.toolGroup === "read");
  const other = rows.find((row) => row.toolGroup === "other");
  if (!read || !other) return BLOCK_ALL;
  const overrides: Record<string, ToolRule> = {};
  const operations = new Map<string, [string, ToolRule][]>();
  for (const row of rows) {
    if (row.tool === null) continue;
    if (row.operation === null) {
      overrides[row.tool] = RULE_OF_MODE[row.mode];
      continue;
    }
    const list = operations.get(row.tool) ?? [];
    list.push([row.operation, RULE_OF_MODE[row.mode]]);
    operations.set(row.tool, list);
  }
  return {
    read: RULE_OF_MODE[read.mode],
    write: RULE_OF_MODE[other.mode],
    overrides,
    ...(operations.size > 0
      ? {
          operations: Object.fromEntries(
            [...operations].map(([tool, list]) => [
              tool,
              Object.fromEntries(list),
            ]),
          ),
        }
      : {}),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool mode a Connection's rows store, or undefined when it has none and takes its Template's default. The read tools are always allowed in a mode, which the table checks, so the rule of every other tool decides it. */
export function modeOfRows(rows: readonly ToolRuleRow[]): ToolMode | undefined {
  const other = rows.find((row) => row.toolGroup === "other");
  if (!other) return undefined;
  const rule = RULE_OF_MODE[other.mode];
  if (rule === "allow") return "allow-all";
  return rule === "block" ? "read-only" : "needs-approval";
}

function sameScope(a: ToolRuleRow, b: ToolRuleRow): boolean {
  return (
    a.toolGroup === b.toolGroup &&
    a.tool === b.tool &&
    a.operation === b.operation
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: how one grant's stored rows become the rows of a new tool access: a stored row whose scope and mode the new access keeps stays as it is, with its remembered answer; every other stored row is deleted, which drops its answer, and every wanted row no stored row keeps is inserted. So a save changes only the rules it changes, and a rule whose mode changes is never decided by an answer given under the old mode. */
export function rewriteOfRows<R extends ToolRuleRow & { readonly id: string }>(
  stored: readonly R[],
  wanted: readonly ToolRuleRow[],
): {
  readonly deleted: readonly R[];
  readonly inserted: readonly ToolRuleRow[];
} {
  const kept = (row: ToolRuleRow) =>
    stored.find((old) => sameScope(old, row) && old.mode === row.mode);
  const keptIds = new Set(
    wanted.flatMap((row) => {
      const old = kept(row);
      return old ? [old.id] : [];
    }),
  );
  return {
    deleted: stored.filter((old) => !keptIds.has(old.id)),
    inserted: wanted.filter((row) => !kept(row)),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule of a grant's tool access a row stores, as a remembered answer names it: a group row, the row of one whole tool, or the row of one operation of a tool. */
export function answerRuleOf(row: ToolRuleRow): ToolAnswerRule | null {
  if (row.toolGroup === "read") return { group: "read" };
  if (row.toolGroup === "other") return { group: "write" };
  if (row.tool === null) return null;
  return row.operation === null
    ? { tool: row.tool }
    : { tool: row.tool, operation: row.operation };
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope of the row that stores a rule a remembered answer names. */
export function scopeOfAnswerRule(
  rule: ToolAnswerRule,
): Pick<ToolRuleRow, "toolGroup" | "tool" | "operation"> {
  if ("tool" in rule)
    return {
      toolGroup: null,
      tool: rule.tool,
      operation: "operation" in rule ? rule.operation : null,
    };
  return {
    toolGroup: rule.group === "read" ? "read" : "other",
    tool: null,
    operation: null,
  };
}
