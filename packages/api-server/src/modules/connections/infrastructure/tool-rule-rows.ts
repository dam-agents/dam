import type { GrantToolAccess, ToolMode, ToolRule } from "api-server-api";
import { accessOfMode } from "../domain/tool-access.js";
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
  block: "block",
};

const RULE_OF_MODE: Readonly<Record<ToolRuleMode, ToolRule>> = {
  allow: "allow",
  ask_always: "ask",
  ask_once: "ask",
  block: "block",
};

const STRICTNESS: Readonly<Record<ToolRule, number>> = {
  allow: 0,
  ask: 1,
  block: 2,
};

function stricter(a: ToolRule, b: ToolRule): ToolRule {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

const BLOCK_ALL: GrantToolAccess = {
  read: "block",
  write: "block",
  overrides: {},
};

/* UNIT_BOUNDARY_DESCRIPTION: the rows that store one grant's tool access: one for the read tools, one for every other tool, and one for each tool with a rule of its own. Ask is stored as ask always. */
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
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: the rows that store a Connection's tool mode: the two group rows of the access the mode stands for. */
export function rowsOfMode(mode: ToolMode): ToolRuleRow[] {
  return rowsOfAccess(accessOfMode(mode));
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access the rows of one grant store, or null when the grant has no row and follows its Connection's tool mode. Ask once reads as ask, since no answer is remembered yet. A rule of one operation makes its tool's rule at least as strict, and a tool with no rule of its own starts from the stricter of the two group rules, since the rows do not say which group it is in. Rows without both group rules are not an access the api-server wrote, so they block every tool, as an unreadable access did before. */
export function accessOfRows(
  rows: readonly ToolRuleRow[],
): GrantToolAccess | null {
  if (rows.length === 0) return null;
  const read = rows.find((row) => row.toolGroup === "read");
  const other = rows.find((row) => row.toolGroup === "other");
  if (!read || !other) return BLOCK_ALL;
  const overrides: Record<string, ToolRule> = {};
  for (const row of rows) {
    if (row.tool === null || row.operation !== null) continue;
    overrides[row.tool] = RULE_OF_MODE[row.mode];
  }
  const groups = {
    read: RULE_OF_MODE[read.mode],
    write: RULE_OF_MODE[other.mode],
  };
  for (const row of rows) {
    if (row.tool === null || row.operation === null) continue;
    const current = overrides[row.tool] ?? stricter(groups.read, groups.write);
    overrides[row.tool] = stricter(current, RULE_OF_MODE[row.mode]);
  }
  return { ...groups, overrides };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool mode a Connection's rows store, or undefined when it has none and takes its Template's default. The read tools are always allowed in a mode, which the table checks, so the rule of every other tool decides it. */
export function modeOfRows(rows: readonly ToolRuleRow[]): ToolMode | undefined {
  const other = rows.find((row) => row.toolGroup === "other");
  if (!other) return undefined;
  const rule = RULE_OF_MODE[other.mode];
  if (rule === "allow") return "allow-all";
  return rule === "ask" ? "needs-approval" : "read-only";
}
