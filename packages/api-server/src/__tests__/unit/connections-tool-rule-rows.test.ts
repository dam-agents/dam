// TEST_OVERVIEW: tool access is stored as rows of `tool_rules`. A grant's access is one row for the read tools, one for every other tool, and one per tool with a rule of its own; a Connection's tool mode is the two group rows of the access it stands for. Ask is stored as ask always, and ask once as ask once. Reading the rows back gives the same access and the same mode, so every tool of every grant gets the rule it got before the rows: no Agent gains or loses a tool. A rule of one operation is a row of its own and reads back as the rule of that operation alone. Rows the api-server did not write never loosen a tool: rows without both group rules block every tool, as an unreadable access did. Saving a new access keeps every stored row whose rule it does not change, an operation's included, with its remembered answer, and writes the others again, so only a rule whose mode changed loses its answer.
import { describe, expect, it } from "vitest";
import type {
  Connection,
  GrantToolAccess,
  ToolMode,
  ToolRule,
} from "api-server-api";
import {
  accessOfMode,
  grantAccessOf,
  ruleOfTool,
} from "../../modules/connections/domain/tool-access.js";
import {
  accessOfRows,
  answerRuleOf,
  modeOfRows,
  rewriteOfRows,
  rowsOfAccess,
  rowsOfMode,
  type ToolRuleRow,
} from "../../modules/connections/infrastructure/tool-rule-rows.js";

const RULES: readonly (ToolRule | null)[] = [
  "allow",
  "ask",
  "ask_once",
  "block",
  null,
];
const MODES: readonly ToolMode[] = ["allow-all", "read-only", "needs-approval"];
const READ_TOOLS = ["r_named", "r_free"];
const PROBES = ["r_named", "r_free", "w_named", "x_new"];

function everyAccess(): GrantToolAccess[] {
  const accesses: GrantToolAccess[] = [];
  for (const read of RULES.slice(0, 4) as ToolRule[])
    for (const write of RULES.slice(0, 4) as ToolRule[])
      for (const readOverride of RULES)
        for (const writeOverride of RULES)
          accesses.push({
            read,
            write,
            overrides: {
              ...(readOverride ? { r_named: readOverride } : {}),
              ...(writeOverride ? { w_named: writeOverride } : {}),
            },
          });
  return accesses;
}

function connectionIn(mode: ToolMode | undefined): Connection {
  return {
    id: "conn-1",
    ownerId: "owner",
    templateId: "custom-mcp",
    name: "Notes",
    inputs: {},
    auth: { kind: "none" },
    contributions: [],
    ...(mode
      ? { toolAccess: { mode, tools: null, listedAt: null, listError: null } }
      : {}),
  } as Connection;
}

function rulesOf(access: GrantToolAccess): string[] {
  return PROBES.map((tool) => ruleOfTool(access, READ_TOOLS, tool));
}

describe("tool rule rows", () => {
  // TEST_SCENARIO: every grant access (each read rule, each write rule, and for one read tool and one other tool no override or each rule), on a Connection in each mode or in none, is written as rows and read back; each tool must get the rule it got before, through the same lookup the gate uses.
  it("give every tool of every grant the rule it had, under every tool mode", () => {
    const template = {
      defaultToolMode: "read-only" as const,
      authKind: "oauth" as const,
      contributions: [],
    };
    for (const mode of [...MODES, undefined]) {
      const stored = mode ? modeOfRows(rowsOfMode(mode)) : undefined;
      expect(stored).toBe(mode);
      for (const access of [...everyAccess(), null]) {
        const before = grantAccessOf(
          {
            connection: connectionIn(mode),
            toolAccess: access,
            channels: null,
          },
          template,
        );
        const after = grantAccessOf(
          {
            connection: connectionIn(stored),
            toolAccess: accessOfRows(access ? rowsOfAccess(access) : []),
            channels: null,
          },
          template,
        );
        expect(rulesOf(after)).toEqual(rulesOf(before));
      }
    }
  });

  // TEST_SCENARIO: the rows of a grant are its two group rules and one rule per tool it names, with ask stored as ask always, which is what the migration writes too.
  it("store a grant as its two group rules and its tool rules, ask as ask always", () => {
    expect(
      rowsOfAccess({
        read: "allow",
        write: "ask",
        overrides: { w_named: "block" },
      }),
    ).toEqual([
      { toolGroup: "read", tool: null, operation: null, mode: "allow" },
      { toolGroup: "other", tool: null, operation: null, mode: "ask_always" },
      { toolGroup: null, tool: "w_named", operation: null, mode: "block" },
    ]);
    expect(rowsOfMode("needs-approval")).toEqual(
      rowsOfAccess(accessOfMode("needs-approval")),
    );
  });

  // TEST_SCENARIO: a grant with no row follows its Connection's mode, and a Connection with no mode row takes its Template's default.
  it("read no rows as no access and no mode", () => {
    expect(accessOfRows([])).toBeNull();
    expect(modeOfRows([])).toBeUndefined();
  });

  // TEST_SCENARIO: rows without both group rules are not an access the api-server writes; like an unreadable access before, they block every tool rather than let one through.
  it("block every tool on rows without both group rules", () => {
    const onlyTool: ToolRuleRow[] = [
      { toolGroup: null, tool: "w_named", operation: null, mode: "allow" },
    ];
    expect(accessOfRows(onlyTool)).toEqual({
      read: "block",
      write: "block",
      overrides: {},
    });
  });

  // TEST_SCENARIO: ask once rows read back as ask once, apart from ask always; a Connection's mode row that asks once is needs approval, the only mode that asks.
  it("keep ask once apart from ask always", () => {
    const rows: ToolRuleRow[] = [
      { toolGroup: "read", tool: null, operation: null, mode: "ask_once" },
      { toolGroup: "other", tool: null, operation: null, mode: "ask_always" },
      { toolGroup: null, tool: "w_named", operation: null, mode: "ask_once" },
    ];
    expect(accessOfRows(rows)).toEqual({
      read: "ask_once",
      write: "ask",
      overrides: { w_named: "ask_once" },
    });
    expect(rowsOfAccess(accessOfRows(rows)!)).toEqual(rows);
    expect(
      modeOfRows([
        { toolGroup: "other", tool: null, operation: null, mode: "ask_once" },
      ]),
    ).toBe("needs-approval");
  });

  // TEST_SCENARIO: a grant asks once for every other tool and for w_named, and the owner saves a new access that changes only the rule of the read tools and makes w_named ask always. The two rows whose rule changed are deleted, which drops their remembered answers, and written again; the row of every other tool is kept as it is, with its answer.
  it("rewrite only the rows whose rule changed", () => {
    const stored = rowsOfAccess({
      read: "allow",
      write: "ask_once",
      overrides: { w_named: "ask_once" },
    }).map((row, i) => ({ ...row, id: `rule-${i}` }));
    const { deleted, inserted } = rewriteOfRows(
      stored,
      rowsOfAccess({
        read: "block",
        write: "ask_once",
        overrides: { w_named: "ask" },
      }),
    );
    expect(deleted.map((row) => row.id)).toEqual(["rule-0", "rule-2"]);
    expect(inserted).toEqual([
      { toolGroup: "read", tool: null, operation: null, mode: "block" },
      { toolGroup: null, tool: "w_named", operation: null, mode: "ask_always" },
    ]);
    expect(rewriteOfRows(stored, rowsOfAccess(accessOfRows(stored)!))).toEqual({
      deleted: [],
      inserted: [],
    });
  });

  // TEST_SCENARIO: a grant asks once for the close and label operations of issue_write, and the owner saves a new access that changes only label to ask always. The label row is deleted, which drops its remembered answer, and written again; the close row is kept as it is, with its answer.
  it("rewrite only the operation rows whose rule changed", () => {
    const stored = rowsOfAccess({
      read: "allow",
      write: "allow",
      overrides: {},
      operations: { issue_write: { close: "ask_once", label: "ask_once" } },
    }).map((row, i) => ({ ...row, id: `rule-${i}` }));
    const { deleted, inserted } = rewriteOfRows(
      stored,
      rowsOfAccess({
        read: "allow",
        write: "allow",
        overrides: {},
        operations: { issue_write: { close: "ask_once", label: "ask" } },
      }),
    );
    expect(deleted.map((row) => row.operation)).toEqual(["label"]);
    expect(inserted).toEqual([
      {
        toolGroup: null,
        tool: "issue_write",
        operation: "label",
        mode: "ask_always",
      },
    ]);
    expect(
      answerRuleOf(stored.find((row) => row.operation === "close")!),
    ).toEqual({ tool: "issue_write", operation: "close" });
  });

  // TEST_SCENARIO: a rule of one operation is stored as a row of its own and read back as the rule of that operation alone, so the tool's own rule and its other operations stay as they were.
  it("keep a rule of one operation to that operation", () => {
    const access: GrantToolAccess = {
      read: "allow",
      write: "ask",
      overrides: { issue_write: "allow" },
      operations: { issue_write: { close: "block", label: "ask" } },
    };
    const rows = rowsOfAccess(access);
    expect(rows).toContainEqual({
      toolGroup: null,
      tool: "issue_write",
      operation: "close",
      mode: "block",
    });
    expect(accessOfRows(rows)).toEqual(access);
  });

  // TEST_SCENARIO: rows that hold rules of operations but no rule of their tool read back with the tool following its group, and the operations their own rules.
  it("read rules of operations without a rule of their tool", () => {
    const rows: ToolRuleRow[] = [
      { toolGroup: "read", tool: null, operation: null, mode: "allow" },
      { toolGroup: "other", tool: null, operation: null, mode: "ask_always" },
      { toolGroup: null, tool: "w_named", operation: "close", mode: "block" },
      { toolGroup: null, tool: "x_new", operation: "edit", mode: "allow" },
    ];
    expect(accessOfRows(rows)).toEqual({
      read: "allow",
      write: "ask",
      overrides: {},
      operations: { w_named: { close: "block" }, x_new: { edit: "allow" } },
    });
  });
});
