import type {
  GrantToolAccess,
  ToolAnswerRule,
  ToolMode,
  ToolRule,
} from "api-server-api";
import {
  accessOfMode,
  isLooserRule,
  operationRulesOf,
  ruleOfTool,
} from "../domain/tool-access.js";
import type {
  ToolRuleMode,
  ToolRuleOrigin,
} from "../domain/tool-access-data.js";

export type { ToolRuleMode, ToolRuleOrigin };

/* UNIT_BOUNDARY_DESCRIPTION: one rule of a grant that the Agent's description decides: one tool, or one operation of a tool, its mode, and the description's own words that decide it. */
export interface DescriptionToolRule {
  readonly tool: string;
  readonly operation: string | null;
  readonly mode: ToolRuleMode;
  readonly reason: string;
}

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

/* UNIT_BOUNDARY_DESCRIPTION: the rule of a tool access that a stored mode is: ask always is Ask, ask once is Ask once. */
export function ruleOfMode(mode: ToolRuleMode): ToolRule {
  return RULE_OF_MODE[mode];
}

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

type RowScope = Pick<ToolRuleRow, "toolGroup" | "tool" | "operation">;

function sameScope(a: RowScope, b: RowScope): boolean {
  return (
    a.toolGroup === b.toolGroup &&
    a.tool === b.tool &&
    a.operation === b.operation
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: how one grant's stored rows become the rows of a new tool access: a stored row whose scope and mode the new access keeps stays as it is, with its remembered answer and its origin; so does a stored row the new access leaves out that `stays` keeps, one that still decides the same. Every other stored row is deleted, which drops its answer, and every wanted row no stored row keeps is inserted. So a save changes only the rules it changes, and a rule whose mode changes is never decided by an answer given under the old mode. */
export function rewriteOfRows<R extends ToolRuleRow & { readonly id: string }>(
  stored: readonly R[],
  wanted: readonly ToolRuleRow[],
  stays: (row: R) => boolean = () => false,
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
  const named = (old: R) => wanted.some((row) => sameScope(old, row));
  return {
    deleted: stored.filter(
      (old) => !keptIds.has(old.id) && (named(old) || !stays(old)),
    ),
    inserted: wanted.filter((row) => !kept(row)),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether one grant's stored rows still store a tool access a client read: every rule with the same scope and mode, none more and none less. A remembered answer is no part of the access, so an answer given since does not count. A grant with no row follows its Connection's tool mode, which a client reads as an access of its own; it counts as unchanged. */
export function storesAccess(
  stored: readonly (ToolRuleRow & { readonly id: string })[],
  access: GrantToolAccess,
): boolean {
  if (stored.length === 0) return true;
  const { deleted, inserted } = rewriteOfRows(stored, rowsOfAccess(access));
  return deleted.length === 0 && inserted.length === 0;
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule an Agent's description gives one scope, its mode and its words, as a person's rule of that scope keeps it. */
export interface DescribedRule {
  readonly mode: ToolRuleMode;
  readonly reason: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: a row a person's save writes, with where it comes from: the person's own rule, which keeps the description's rule of its scope when there is one, or the description's rule itself, restored. `chosen` says a person chose it. */
export type SavedToolRuleRow = ToolRuleRow &
  (
    | {
        readonly origin: "user";
        readonly reason: null;
        readonly described: DescribedRule | null;
        readonly chosen: true;
      }
    | {
        readonly origin: "description";
        readonly reason: string;
        readonly described: null;
        readonly chosen: false;
      }
  );

/* UNIT_BOUNDARY_DESCRIPTION: what a person's save says beside the tool access, each a list of scopes as a remembered answer names them: `chosen`, the rules the person picked by hand, also one equal to the rule already stored; `resetToDescription`, the rules the person reset to the description's. A save from a client that sends neither leaves every rule it does not change as it was. */
export interface SaveChoices {
  readonly chosen?: readonly ToolAnswerRule[];
  readonly resetToDescription?: readonly ToolAnswerRule[];
}

/* UNIT_BOUNDARY_DESCRIPTION: how a person's save of a tool access rewrites one grant's stored rows, as `rewriteOfRows` does, keeping the description's rule of each scope. A rule from the description the save keeps, or leaves out where it still decides the same, stays the description's, unless the save names it as chosen: then it becomes the person's in place (`claimed`), with its remembered answer. A rule the save changes is the person's, also when it equals the description's rule of its scope, which it keeps beside it; only a scope the save names as reset to the description takes the description's rule again, with its words, in place where its mode stays. A rule the save leaves out, by the Default choice, is deleted; where the description's rule of its scope decides the same as what it now follows, that rule is restored. A group rule the save names as chosen, or whose mode it changes, is marked chosen, so the description no longer replaces it. */
export function personSaveOf<
  R extends ToolRuleRow & {
    readonly id: string;
    readonly origin: ToolRuleOrigin;
    readonly reason: string | null;
    readonly describedMode?: ToolRuleMode | null;
    readonly describedReason?: string | null;
    readonly chosen?: boolean | null;
  },
>(
  stored: readonly R[],
  access: GrantToolAccess,
  readTools: readonly string[],
  choices: SaveChoices = {},
): {
  readonly deleted: readonly R[];
  readonly inserted: readonly SavedToolRuleRow[];
  readonly claimed: readonly {
    readonly row: R;
    readonly saved: SavedToolRuleRow;
  }[];
} {
  const describedOf = (row: R): DescribedRule | null =>
    row.origin === "description"
      ? { mode: row.mode, reason: row.reason ?? "" }
      : row.describedMode
        ? { mode: row.describedMode, reason: row.describedReason ?? "" }
        : null;
  const named = (list: readonly ToolAnswerRule[] | undefined, row: RowScope) =>
    (list ?? []).some((rule) => sameScope(scopeOfAnswerRule(rule), row));
  const wanted = rowsOfAccess(access);
  const { deleted, inserted } = rewriteOfRows(
    stored,
    wanted,
    (row) =>
      row.origin === "description" &&
      effectiveModeOf(access, readTools, row) === row.mode,
  );
  const storedOf = (row: ToolRuleRow) =>
    stored.find((old) => sameScope(old, row));
  const asDescription = (
    row: ToolRuleRow,
    described: DescribedRule,
  ): SavedToolRuleRow => ({
    ...row,
    origin: "description",
    reason: described.reason,
    described: null,
    chosen: false,
  });
  const asPerson = (
    row: ToolRuleRow,
    described: DescribedRule | null,
  ): SavedToolRuleRow => ({
    ...row,
    origin: "user",
    reason: null,
    described,
    chosen: true,
  });
  const saved = inserted.map((row): SavedToolRuleRow => {
    const old = storedOf(row);
    const described = old ? describedOf(old) : null;
    return described?.mode === row.mode &&
      named(choices.resetToDescription, row)
      ? asDescription(row, described)
      : asPerson(row, described);
  });
  const claimed = stored.flatMap((old) => {
    if (deleted.includes(old) || !wanted.some((row) => sameScope(old, row)))
      return [];
    const row: ToolRuleRow = {
      toolGroup: old.toolGroup,
      tool: old.tool,
      operation: old.operation,
      mode: old.mode,
    };
    const described = describedOf(old);
    const reset = named(choices.resetToDescription, old);
    if (old.origin !== "description" && reset && described?.mode === old.mode)
      return [{ row: old, saved: asDescription(row, described) }];
    if (
      !reset &&
      named(choices.chosen, old) &&
      (old.origin !== "user" || old.chosen !== true)
    )
      return [{ row: old, saved: asPerson(row, described) }];
    return [];
  });
  const restored = deleted.flatMap((old): SavedToolRuleRow[] => {
    const described = describedOf(old);
    if (
      !described ||
      old.tool === null ||
      inserted.some((row) => sameScope(old, row)) ||
      effectiveModeOf(access, readTools, old) !== described.mode
    )
      return [];
    return [
      {
        toolGroup: null,
        tool: old.tool,
        operation: old.operation,
        mode: described.mode,
        origin: "description",
        reason: described.reason,
        described: null,
        chosen: false,
      },
    ];
  });
  return { deleted, inserted: [...saved, ...restored], claimed };
}

/* UNIT_BOUNDARY_DESCRIPTION: the mode a tool access gives the scope of one row of one tool or one operation, read from the access as the policy reads it, but for a row from the description the policy sets aside: an operation follows its own rule, else its tool's; a tool its own rule, else its group's. Null for a group row, which an access always names. */
export function effectiveModeOf(
  access: GrantToolAccess,
  readTools: readonly string[],
  row: ToolRuleRow,
): ToolRuleMode | null {
  if (row.tool === null) return null;
  const own =
    row.operation !== null && access.operations
      ? access.operations[row.tool]?.[row.operation]
      : undefined;
  return MODE_OF_RULE[own ?? ruleOfTool(access, readTools, row.tool)];
}

const groupOfRow = (group: "read" | "other"): "read" | "write" =>
  group === "read" ? "read" : "write";

/* UNIT_BOUNDARY_DESCRIPTION: the reason of a group rule a write from the description sets, by its mode, for a tool the description does not name, or one the server adds later: "Not named by this agent's description: allowed.", "… asked once." or "… blocked.". */
export function unnamedToolsReason(mode: ToolRuleMode): string {
  const then = {
    allow: "allowed",
    ask_always: "asked every time",
    ask_once: "asked once",
    block: "blocked",
  }[mode];
  return `Not named by this agent's description: ${then}.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the group rules a write from the description sets, the group rules it may replace, and what bounds its other rules: `groups` is what it writes for the read tools (Allow) and every other tool (Ask once, or Block where the Connection's own tool mode blocks them), and `starting` the grant's starting access: a group rule still equal to it that no person chose is taken to be it, so the description replaces it. `connection` is what the Connection's tool mode gives each group, and `readTools` the Connection's read tools, which say the group of a tool. */
export interface DescriptionGroups {
  readonly groups: { readonly read: ToolRule; readonly write: ToolRule };
  readonly starting: { readonly read: ToolRule; readonly write: ToolRule };
  readonly connection: { readonly read: ToolRule; readonly write: ToolRule };
  readonly readTools: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: one rule of a tool or an operation that a write from the description skipped. Without `looserThan`, its scope holds a rule a person set, or the release before copied, and `origin` is that rule's. With `looserThan`, the rule was looser than the rule above it, whose mode is `mode`: the rule a person set for its tool (`tool`) or for its group (`group`), with `origin` that rule's, or the Connection's tool mode (`connection`), with `origin` null. */
export interface SkippedDescriptionRule {
  readonly tool: string;
  readonly operation: string | null;
  readonly origin: ToolRuleOrigin | null;
  readonly looserThan?: {
    readonly scope: "tool" | "group" | "connection";
    readonly mode: ToolRuleMode;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: how one grant's stored rows take the rules its Agent's description decides. Beside the description's rules of tools and operations, both group rules, the read tools and every other tool, come from the description as `groups` gives them, so a read tool the description does not name is allowed, and any other asks once, or is blocked where the Connection blocks it. A stored row that is not from the description keeps its scope, and the description's rule of that scope is skipped, so a person's rule always wins; the one exception is a group rule that still equals the grant's starting access and that no person chose (`chosen` not true), such as one written with the grant, which the description replaces. The description's rule of a tool or an operation is skipped too where it is looser than the rule above it: for an operation the rule a person set for its tool, else, as for a tool, the rule a person set for its group, else what the Connection's tool mode gives that group. So the description never loosens a rule a person set for a wider scope, nor the Connection's tool mode, and a stored description row whose mode has become looser than one is deleted. Only skipped rules of a tool or an operation are listed, and each such person's rule notes the description's rule of its scope (`noted`), or forgets it where the description no longer names one, so the owner can reset to it. A stored description row the description keeps with the same mode stays, with its remembered answer, and is reworded when its words changed; every other stored description row is deleted, and every description rule no stored row keeps is inserted. */
export function descriptionRewriteOf<
  R extends ToolRuleRow & {
    readonly id: string;
    readonly origin: ToolRuleOrigin;
    readonly reason: string | null;
    readonly describedMode?: ToolRuleMode | null;
    readonly describedReason?: string | null;
    readonly chosen?: boolean | null;
  },
>(
  stored: readonly R[],
  rules: readonly DescriptionToolRule[],
  defaults: DescriptionGroups,
): {
  readonly noted: readonly {
    readonly row: R;
    readonly described: DescribedRule | null;
  }[];
  readonly deleted: readonly R[];
  readonly reworded: readonly { readonly row: R; readonly reason: string }[];
  readonly unchanged: number;
  readonly inserted: readonly (ToolRuleRow & { readonly reason: string })[];
  readonly skipped: readonly SkippedDescriptionRule[];
} {
  const scoped = [
    ...(["read", "other"] as const).map(
      (toolGroup): ToolRuleRow & { readonly reason: string } => ({
        toolGroup,
        tool: null,
        operation: null,
        mode: MODE_OF_RULE[defaults.groups[groupOfRow(toolGroup)]],
        reason: unnamedToolsReason(
          MODE_OF_RULE[defaults.groups[groupOfRow(toolGroup)]],
        ),
      }),
    ),
    ...rules.map((rule): ToolRuleRow & { readonly reason: string } => ({
      toolGroup: null,
      tool: rule.tool,
      operation: rule.operation,
      mode: rule.mode,
      reason: rule.reason,
    })),
  ];
  const skipped: SkippedDescriptionRule[] = [];
  const replaceable = (old: R) =>
    old.toolGroup !== null &&
    old.chosen !== true &&
    old.mode === MODE_OF_RULE[defaults.starting[groupOfRow(old.toolGroup)]];
  const takes = (old: R) => old.origin === "description" || replaceable(old);
  const ownedOf = (scope: RowScope) =>
    stored.find((old) => !takes(old) && sameScope(old, scope));
  const aboveOf = (
    tool: string,
    operation: string | null,
  ): {
    scope: "tool" | "group" | "connection";
    mode: ToolRuleMode;
    origin: ToolRuleOrigin | null;
  } => {
    const onTool =
      operation === null
        ? undefined
        : ownedOf({ toolGroup: null, tool, operation: null });
    if (onTool)
      return { scope: "tool", mode: onTool.mode, origin: onTool.origin };
    const toolGroup = defaults.readTools.includes(tool) ? "read" : "other";
    const onGroup = ownedOf({ toolGroup, tool: null, operation: null });
    if (onGroup)
      return { scope: "group", mode: onGroup.mode, origin: onGroup.origin };
    return {
      scope: "connection",
      mode: MODE_OF_RULE[defaults.connection[groupOfRow(toolGroup)]],
      origin: null,
    };
  };
  const wanted = scoped.filter((row) => {
    const owned = ownedOf(row);
    if (row.tool === null) return !owned;
    if (owned) {
      skipped.push({
        tool: row.tool,
        operation: row.operation,
        origin: owned.origin,
      });
      return false;
    }
    const { scope, mode, origin } = aboveOf(row.tool, row.operation);
    if (!isLooserRule(RULE_OF_MODE[row.mode], RULE_OF_MODE[mode])) return true;
    skipped.push({
      tool: row.tool,
      operation: row.operation,
      origin,
      looserThan: { scope, mode },
    });
    return false;
  });
  const described = stored.filter(takes);
  const kept = (row: ToolRuleRow) =>
    described.find(
      (old) =>
        old.origin === "description" &&
        sameScope(old, row) &&
        old.mode === row.mode,
    );
  const reworded: { row: R; reason: string }[] = [];
  let unchanged = 0;
  const keptIds = new Set<string>();
  for (const row of wanted) {
    const old = kept(row);
    if (!old) continue;
    keptIds.add(old.id);
    if (old.reason === row.reason) unchanged += 1;
    else reworded.push({ row: old, reason: row.reason });
  }
  const noted = stored.flatMap((old) => {
    if (takes(old) || old.tool === null) return [];
    const rule = scoped.find((row) => sameScope(old, row));
    const next: DescribedRule | null = rule
      ? { mode: rule.mode, reason: rule.reason }
      : null;
    const before = old.describedMode
      ? { mode: old.describedMode, reason: old.describedReason ?? "" }
      : null;
    return next?.mode === before?.mode && next?.reason === before?.reason
      ? []
      : [{ row: old, described: next }];
  });
  return {
    noted,
    deleted: described.filter((old) => !keptIds.has(old.id)),
    reworded,
    unchanged,
    inserted: wanted.filter((row) => !kept(row)),
    skipped,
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
