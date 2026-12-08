// @vitest-environment happy-dom
// TEST_OVERVIEW: the company security policy's rules in an Agent's Tool access dialog, read-only. A rule that covers an operation shows under that operation, a rule of a whole tool under the tool, and a rule of the whole Agent once at the top, each with a lock, who it leaves the call to ("Company policy · only testers"), the policy's sentence quoted and "can't be changed here", and no control of its own. On a row a company rule covers, the mode control is the owner's own: captioned "Your rule" and named "Your rule for <tool>" or "Your rule for <tool> <operation>", editable in every direction, and an "In effect" line under the company rule takes the two together. Rows a company rule does not cover, and the rows under an Agent-wide rule, keep their control's name and show no caption and no "In effect" line. An Agent no company rule covers shows nothing extra. A company restrict changes nothing on a row that is blocked anyway, so such a row shows no company line, no caption and no "In effect" line, and keeps its plain name; the draft counts. The Agent's own policy's rules show the same way, read-only, as "Agent policy · …", above the company's at the top, each lock named for its policy. A company grant ("Company policy · developers or testers may") shows only where it opens a row, one whose mode does not allow and comes from a Default, not from a rule of the tool or the operation itself: its "In effect" line names whom the grant opens the row to, then what anyone else gets.
import type {
  CompanyRulesForAgent,
  ConnectionView,
  GrantToolAccess,
} from "api-server-api";
import { shippedToolOperationsWith } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const world = vi.hoisted(() => ({
  rules: undefined as CompanyRulesForAgent | undefined,
  agentRules: undefined as CompanyRulesForAgent | undefined,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "owner-sub" } }),
}));
vi.mock("../../modules/company-policy/api/agent-rules.js", () => ({
  useCompanyRulesForAgent: () => ({ data: world.rules }),
}));
vi.mock("../../modules/agent-policy/api/agent-rules.js", () => ({
  useAgentPolicyRulesForConnection: () => ({ data: world.agentRules }),
}));
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useSetGrantToolAccess: () => ({
    isPending: false,
    error: null,
    mutateAsync: async () => {},
  }),
  useRefreshConnectionTools: () => ({
    isPending: false,
    error: null,
    data: undefined,
    mutate: () => {},
  }),
  useResetToolAnswer: () => ({
    isPending: false,
    error: null,
    mutate: () => {},
  }),
}));

const { GrantToolAccessDialog } =
  await import("../../modules/connections/components/grant-tool-access-dialog.js");

const GITHUB = {
  id: "conn-github",
  name: "github",
  templateId: "custom-mcp",
  authKind: "header",
  status: "active",
  toolAccess: {
    modes: ["allow-all", "read-only", "needs-approval"],
    defaultMode: "allow-all",
    operations: shippedToolOperationsWith().names,
    tools: [
      { name: "issue_read", readOnly: true },
      { name: "add_issue_comment", readOnly: false },
      { name: "issue_write", readOnly: false },
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const ACCESS: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
  operations: { issue_write: { close: "allow" } },
};

const RULES: CompanyRulesForAgent = {
  version: 2,
  agentWide: [
    {
      text: "The QA sign-off agent is used by testers only.",
      kind: "restrict" as const,
      roles: ["tester"],
    },
  ],
  tools: [
    {
      tool: "issue_write",
      operation: "close",
      text: "Only testers may close issues.",
      kind: "restrict" as const,
      roles: ["tester"],
    },
    {
      tool: "add_issue_comment",
      operation: null,
      text: "Developers and testers may comment on issues.",
      kind: "restrict" as const,
      roles: ["developer", "tester"],
    },
  ],
};

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const radiogroupNamed = (name: string) =>
  document.querySelector<HTMLElement>(
    `[role="radiogroup"][aria-label="${name}"]`,
  );

const checkedOf = (testId: string) =>
  byTestId(testId)!.querySelector<HTMLElement>('[data-state="checked"]')!
    .dataset.testid;

function open(access: GrantToolAccess = ACCESS) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-qa", name: "qa-signoff" },
        connection: GITHUB,
        access,
        onClose: () => {},
      }),
    ),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  world.rules = undefined;
  world.agentRules = undefined;
});

describe("company rules in the Tool access dialog", () => {
  // TEST_SCENARIO: the owner allows closing; the close operation still shows the company rule, with its lock, its label and the quoted sentence, beside the owner's own control, which stays editable; once the owner blocks closing, the company rule changes nothing there and its line goes.
  it("shows a company rule under its operation", () => {
    world.rules = RULES;
    open();
    const note = byTestId("tool-operation-issue_write-close-company")!;
    expect(note.textContent).toBe(
      "Company policy · only testers · “Only testers may close issues.” · can't be changed here",
    );
    expect(note.querySelector("svg")).not.toBeNull();
    expect(note.querySelector("button, input, select")).toBeNull();
    const own = byTestId("tool-operation-issue_write-close-rule-block")!;
    expect(own).not.toBeNull();
    act(() => own.click());
    expect(byTestId("tool-operation-issue_write-close-company")).toBeNull();
  });

  // TEST_SCENARIO: a rule of a whole tool shows under the tool, naming both roles.
  it("shows a company rule under its tool", () => {
    world.rules = RULES;
    open();
    expect(byTestId("tool-rule-add_issue_comment-company")!.textContent).toBe(
      "Company policy · only developers or testers · “Developers and testers may comment on issues.” · can't be changed here",
    );
  });

  // TEST_SCENARIO: a rule of the whole Agent shows once, at the top of the dialog, and nowhere under a tool.
  it("shows an Agent-wide rule at the top", () => {
    world.rules = RULES;
    open();
    const top = byTestId("grant-tool-access-company")!;
    expect(top.textContent).toContain(
      "Company policy · only testers · “The QA sign-off agent is used by testers only.” · can't be changed here",
    );
    expect(
      document.body.textContent!.split(
        "The QA sign-off agent is used by testers only.",
      ).length,
    ).toBe(2);
    expect(top.querySelector("button, input, select")).toBeNull();
  });

  // TEST_SCENARIO: no company rule covers the Agent, or the rules have not loaded: the dialog shows nothing extra.
  it("shows nothing extra without covering rules", () => {
    for (const rules of [
      undefined,
      { version: 2, agentWide: [], tools: [] },
    ] satisfies (CompanyRulesForAgent | undefined)[]) {
      world.rules = rules;
      open();
      expect(byTestId("grant-tool-access-company")).toBeNull();
      expect(document.body.textContent).not.toContain("Company policy");
    }
  });

  // TEST_SCENARIO: one sentence of the policy split into a rule of the close operation and a rule of the whole Agent, both for testers. The close row quotes the sentence once and its "In effect" line says "a tester", once; the block at the top quotes it once.
  it("shows a sentence split into two rules once", () => {
    const text =
      "Only testers close an issue, and the QA sign-off agent is used by testers only.";
    world.rules = {
      version: 3,
      agentWide: [
        { text, kind: "restrict" as const, roles: ["tester"] },
        { text, kind: "restrict" as const, roles: ["tester", "tester"] },
      ],
      tools: [
        {
          tool: "issue_write",
          operation: "close",
          text,
          kind: "restrict" as const,
          roles: ["tester"],
        },
      ],
    };
    open();
    const row = "tool-operation-issue_write-close";
    expect(
      [...byTestId(`${row}-company`)!.querySelectorAll("li")].map(
        (line) => line.textContent,
      ),
    ).toEqual([
      `Company policy · only testers · “${text}” · can't be changed here`,
    ]);
    expect(byTestId(`${row}-effect`)!.textContent).toBe(
      "In effect: a tester, allowed",
    );
    const top = byTestId("grant-tool-access-company-rules")!;
    expect(top.querySelectorAll("li")).toHaveLength(1);
  });

  // TEST_SCENARIO: two sentences with different roles cover add_issue_comment: both show, and "In effect" names both role sets, each once.
  it("keeps rules with different sentences and roles apart", () => {
    world.rules = {
      version: 3,
      agentWide: [],
      tools: [
        {
          tool: "add_issue_comment",
          operation: null,
          text: "Developers and testers may comment on issues.",
          kind: "restrict" as const,
          roles: ["developer", "tester", "developer"],
        },
        {
          tool: "add_issue_comment",
          operation: null,
          text: "Only testers may comment on release issues.",
          kind: "restrict" as const,
          roles: ["tester"],
        },
      ],
    };
    open();
    const row = "tool-rule-add_issue_comment";
    expect(
      [...byTestId(`${row}-company`)!.querySelectorAll("li")].map(
        (line) => line.textContent,
      ),
    ).toEqual([
      "Company policy · only developers or testers · “Developers and testers may comment on issues.” · can't be changed here",
      "Company policy · only testers · “Only testers may comment on release issues.” · can't be changed here",
    ]);
    expect(byTestId(`${row}-effect`)!.textContent).toBe(
      "In effect: a developer or tester and a tester, allowed",
    );
  });
});

describe("the owner's rule beside a company rule", () => {
  // TEST_SCENARIO: the close operation, reserved for testers, which the owner allows: its control is captioned "Your rule" and named "Your rule for issue_write close", and the line under the company rule says a tester is allowed. The owner goes Ask always, Ask once, Block and back to Allow, each step taken, and the line follows: asked every time, asked the first time, allowed; on Block the company rule changes nothing, so the company line, the caption and the line go and the control is named "issue_write close" again, and Allow brings them back.
  it("keeps the owner's rule editable in every direction, with what is in effect", () => {
    world.rules = RULES;
    open();
    const base = "tool-operation-issue_write-close";
    expect(byTestId(`${base}-own`)!.textContent).toBe("Your rule");
    const group = radiogroupNamed("Your rule for issue_write close")!;
    expect(group.dataset.testid).toBe(`${base}-rule`);
    expect(radiogroupNamed("issue_write close")).toBeNull();
    const effect = () => byTestId(`${base}-effect`)!.textContent;
    expect(effect()).toBe("In effect: a tester, allowed");
    for (const [rule, want] of [
      ["ask", "In effect: a tester, and you're asked every time"],
      ["ask_once", "In effect: a tester, and you're asked the first time"],
      ["block", null],
      ["allow", "In effect: a tester, allowed"],
      ["ask_once", "In effect: a tester, and you're asked the first time"],
      ["ask", "In effect: a tester, and you're asked every time"],
    ] as const) {
      act(() => byTestId(`${base}-rule-${rule}`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-${rule}`);
      if (want === null) {
        expect(byTestId(`${base}-company`)).toBeNull();
        expect(byTestId(`${base}-effect`)).toBeNull();
        expect(byTestId(`${base}-own`)).toBeNull();
        expect(radiogroupNamed("issue_write close")!.dataset.testid).toBe(
          `${base}-rule`,
        );
        continue;
      }
      expect(effect()).toBe(want);
      expect(byTestId(`${base}-company`)!.textContent).toContain(
        "can't be changed here",
      );
    }
  });

  // TEST_SCENARIO: a whole tool for developers or testers: its control is "Your rule for add_issue_comment", and the line says a developer or tester is allowed.
  it("names the owner's rule of a covered tool", () => {
    world.rules = RULES;
    open();
    expect(byTestId("tool-rule-add_issue_comment-own")!.textContent).toBe(
      "Your rule",
    );
    expect(
      radiogroupNamed("Your rule for add_issue_comment")!.dataset.testid,
    ).toBe("tool-rule-add_issue_comment-rule");
    expect(byTestId("tool-rule-add_issue_comment-effect")!.textContent).toBe(
      "In effect: a developer or tester, allowed",
    );
  });

  // TEST_SCENARIO: rows no company rule of their own covers keep their name and show no caption and no "In effect" line: another operation of the same tool, and, on an Agent the QA sign-off rule covers, every tool under the locked line at the top, each still editable.
  it("leaves rows without their own company rule as they were", () => {
    world.rules = RULES;
    open();
    act(() => byTestId("tool-group-read-toggle")!.click());
    for (const [base, name] of [
      ["tool-operation-issue_write-label", "issue_write label"],
      ["tool-rule-issue_write", "issue_write"],
      ["tool-rule-issue_read", "issue_read"],
    ] as const) {
      expect(radiogroupNamed(name)!.dataset.testid).toBe(`${base}-rule`);
      expect(byTestId(`${base}-own`)).toBeNull();
      expect(byTestId(`${base}-effect`)).toBeNull();
      expect(byTestId(`${base}-company`)).toBeNull();
      act(() => byTestId(`${base}-rule-block`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-block`);
    }
    expect(byTestId("grant-tool-access-company")!.textContent).toContain(
      "can't be changed here",
    );
  });

  // TEST_SCENARIO: only the Agent-wide rule covers the Agent: it stays at the top, and no row has a caption or an "In effect" line.
  it("shows an Agent-wide rule only at the top", () => {
    world.rules = { ...RULES, tools: [] };
    open();
    expect(byTestId("grant-tool-access-company")).not.toBeNull();
    expect(document.body.textContent).not.toContain("Your rule");
    expect(document.body.textContent).not.toContain("In effect");
  });

  // TEST_SCENARIO: the label operation, which the company leaves to developers and testers, is blocked by the Agent's own rule: nobody gets through it anyway, so its row shows no company line, no caption and no "In effect" line, and its control is plainly "issue_write label". The owner switches it to Ask always in the draft: the company rule now limits who gets through, so the line, the caption and "In effect" appear, and the control is "Your rule for issue_write label".
  it("mentions a company rule only on a row that is not blocked", () => {
    world.rules = {
      version: 2,
      agentWide: [],
      tools: [
        {
          tool: "issue_write",
          operation: "label",
          text: "Developers and testers may relabel issues.",
          kind: "restrict" as const,
          roles: ["developer", "tester"],
        },
      ],
    };
    open({ ...ACCESS, operations: { issue_write: { label: "block" } } });
    const base = "tool-operation-issue_write-label";
    expect(byTestId(`${base}-company`)).toBeNull();
    expect(byTestId(`${base}-own`)).toBeNull();
    expect(byTestId(`${base}-effect`)).toBeNull();
    expect(radiogroupNamed("issue_write label")!.dataset.testid).toBe(
      `${base}-rule`,
    );
    act(() => byTestId(`${base}-rule-ask`)!.click());
    expect(byTestId(`${base}-company`)!.textContent).toContain(
      "Developers and testers may relabel issues.",
    );
    expect(byTestId(`${base}-effect`)!.textContent).toBe(
      "In effect: a developer or tester, and you're asked every time",
    );
    expect(radiogroupNamed("Your rule for issue_write label")).not.toBeNull();
  });
});

describe("company grants in the Tool access dialog", () => {
  const LABEL_GRANT = {
    tool: "issue_write",
    operation: "label",
    text: "Developers and testers may label issues.",
    kind: "grant" as const,
    roles: ["developer", "tester"],
  };
  const DEFAULT_BLOCKS: GrantToolAccess = {
    read: "allow",
    write: "block",
    overrides: {},
  };
  const base = "tool-operation-issue_write-label";

  // TEST_SCENARIO: qa-signoff's Default blocks every tool that posts or changes, and the company grants labelling to developers and testers: the label row shows the grant's line, and "In effect" names whom it opens the row to, then that anyone else is blocked.
  it("names a grant that opens a row its Default blocks", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open(DEFAULT_BLOCKS);
    expect(byTestId(`${base}-company`)!.textContent).toBe(
      "Company policy · developers or testers may · “Developers and testers may label issues.” · can't be changed here",
    );
    expect(byTestId(`${base}-effect`)!.textContent).toBe(
      "In effect: a developer or tester, allowed by the company security policy; anyone else, blocked",
    );
    expect(radiogroupNamed("Your rule for issue_write label")).not.toBeNull();
  });

  // TEST_SCENARIO: the Default asks about every tool that posts or changes, and the owner blocks labelling on the operation itself: a grant never loosens the own rule of a tool or an operation, so the row shows no grant and keeps its plain name; the owner's Block on the whole tool, which labelling follows, hides it the same way.
  it("leaves out a grant where the owner's own rule decides", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open({
      ...DEFAULT_BLOCKS,
      write: "ask",
      operations: { issue_write: { label: "block" } },
    });
    expect(byTestId(`${base}-company`)).toBeNull();
    expect(radiogroupNamed("issue_write label")).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    open({
      ...DEFAULT_BLOCKS,
      write: "ask",
      overrides: { issue_write: "block" },
    });
    expect(byTestId(`${base}-company`)).toBeNull();
  });

  // TEST_SCENARIO: a row its Default already allows gains nothing from a grant, so no grant line shows for it.
  it("leaves out a grant on a row that is allowed anyway", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open(ACCESS);
    expect(byTestId(`${base}-company`)).toBeNull();
    expect(byTestId(`${base}-effect`)).toBeNull();
  });

  // TEST_SCENARIO: a grant to developers and a restrict to developers or testers on a row its Default asks about: a developer is allowed by the grant, and a tester asked every time.
  it("names who a grant opens a row to and whom the restricts leave to its mode", () => {
    world.rules = {
      version: 5,
      agentWide: [],
      tools: [
        { ...LABEL_GRANT, roles: ["developer"] },
        {
          ...LABEL_GRANT,
          text: "Only developers and testers label issues.",
          kind: "restrict" as const,
        },
      ],
    };
    open({ ...DEFAULT_BLOCKS, write: "ask" });
    expect(byTestId(`${base}-effect`)!.textContent).toBe(
      "In effect: a developer, allowed by the company security policy; a tester, asked every time",
    );
  });

  // TEST_SCENARIO: a grant of the whole Agent shows once at the top, saying whom it opens the Agent to.
  it("shows an Agent-wide grant at the top", () => {
    world.rules = {
      version: 5,
      agentWide: [
        {
          text: "Testers may use the QA sign-off agent.",
          kind: "grant" as const,
          roles: ["tester"],
        },
      ],
      tools: [],
    };
    open();
    expect(byTestId("grant-tool-access-company")!.textContent).toContain(
      "Company policy · testers may · “Testers may use the QA sign-off agent.”",
    );
  });
});

describe("agent policy rules in the Tool access dialog", () => {
  const TESTERS_ONLY = {
    text: "This agent is used by testers only.",
    kind: "restrict" as const,
    roles: ["tester"],
  };
  const ONLY_TESTERS_CLOSE = {
    tool: "issue_write",
    operation: "close",
    text: "Only testers close an issue from this agent.",
    kind: "restrict" as const,
    roles: ["tester"],
  };

  // TEST_SCENARIO: the Agent's policy reserves the Agent for testers, and the company reserves it too: the box at the top lists the Agent's policy's line above the company's, each read-only with its own lock, named for its policy.
  it("lists the agent policy's rules above the company's", () => {
    world.agentRules = { version: 2, agentWide: [TESTERS_ONLY], tools: [] };
    world.rules = { ...RULES, tools: [] };
    open();
    const box = byTestId("grant-tool-access-company")!;
    const mine = byTestId("grant-tool-access-agent-policy-rules-0")!;
    const company = byTestId("grant-tool-access-company-rules-0")!;
    expect(mine.textContent).toBe(
      "Agent policy · only testers · “This agent is used by testers only.” · can't be changed here",
    );
    expect(
      mine.compareDocumentPosition(company) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(mine.querySelector("svg")!.getAttribute("aria-label")).toBe(
      "Set by this agent's policy",
    );
    expect(company.querySelector("svg")!.getAttribute("aria-label")).toBe(
      "Set by the company security policy",
    );
    expect(box.querySelector('[role="radiogroup"]')).toBeNull();
  });

  // TEST_SCENARIO: the Agent's policy reserves closing for testers, and the company has no rule: the close row shows the Agent's policy's line, read-only, with a lock named for it, and says a tester gets the row's own rule; rows it does not name show nothing of it, and there is no box at the top.
  it("shows an agent policy rule on the rows it covers, read-only", () => {
    world.agentRules = {
      version: 2,
      agentWide: [],
      tools: [ONLY_TESTERS_CLOSE],
    };
    open();
    const close = "tool-operation-issue_write-close";
    expect(byTestId(`${close}-company`)!.textContent).toBe(
      "Agent policy · only testers · “Only testers close an issue from this agent.” · can't be changed here",
    );
    expect(
      byTestId(`${close}-company`)!
        .querySelector("svg")!
        .getAttribute("aria-label"),
    ).toBe("Set by this agent's policy");
    expect(byTestId(`${close}-effect`)!.textContent).toBe(
      "In effect: a tester, allowed",
    );
    expect(byTestId("tool-operation-issue_write-label-company")).toBeNull();
    expect(byTestId("grant-tool-access-company")).toBeNull();
  });

  // TEST_SCENARIO: the Default blocks every tool that posts or changes, and the Agent's policy grants labelling to developers: the In effect line names the Agent's policy as what opens the row, and the block for anyone else.
  it("names an agent policy grant that opens a row", () => {
    world.agentRules = {
      version: 2,
      agentWide: [],
      tools: [
        {
          tool: "issue_write",
          operation: "label",
          text: "Developers may label issues from this agent.",
          kind: "grant" as const,
          roles: ["developer"],
        },
      ],
    };
    open({ read: "allow", write: "block", overrides: {} });
    expect(
      byTestId("tool-operation-issue_write-label-company")!.textContent,
    ).toBe(
      "Agent policy · developers may · “Developers may label issues from this agent.” · can't be changed here",
    );
    expect(
      byTestId("tool-operation-issue_write-label-effect")!.textContent,
    ).toBe(
      "In effect: a developer, allowed by this agent's policy; anyone else, blocked",
    );
  });

  // TEST_SCENARIO: on a row a policy decides, every mode stays choosable: a grant's outcome is Allow, which no mode is looser than, and a restrict refuses only people the row's own rule never reaches.
  it("keeps every mode of a policy's row choosable", () => {
    world.agentRules = {
      version: 2,
      agentWide: [],
      tools: [ONLY_TESTERS_CLOSE],
    };
    open();
    const items = byTestId(
      "tool-operation-issue_write-close-rule",
    )!.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    expect(items.length).toBe(4);
    expect([...items].filter((item) => item.disabled)).toEqual([]);
  });
});
