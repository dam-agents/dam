// @vitest-environment happy-dom
// TEST_OVERVIEW: the company security policy's rules in an Agent's Tool access dialog, read-only. A rule of the whole Agent shows once at the top, with a lock, who it leaves the call to ("Company policy · only testers"), the policy's sentence quoted and "can't be changed here". On a tool or an operation a company rule covers, a rule of the whole Agent included, the row shows only a small lock named "Set by the company security policy", whose tooltip gives the rule ("Company policy · only testers · “<sentence>”") and what is in effect, the company rule and the owner's own rule taken together; the owner's control beside it is named "Your rule for <tool>" or "Your rule for <tool> <operation>" and stays editable in every direction. A row no company rule covers keeps its control's name "<tool>" or "<tool> <operation>" and shows no lock. An Agent no company rule covers shows nothing extra.
import type {
  CompanyRulesForAgent,
  ConnectionView,
  GrantToolAccess,
  GrantToolOrigin,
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
  Tooltip: ({
    children,
    content,
  }: {
    children: ReactNode;
    content: ReactNode;
  }) => createElement("span", null, children, content),
  HintTooltip: ({
    children,
    content,
    label,
    ...rest
  }: {
    children: ReactNode;
    content: ReactNode;
    label: string;
  }) =>
    createElement(
      "span",
      null,
      createElement(
        "button",
        { type: "button", "aria-label": label, ...rest },
        children,
      ),
      content,
    ),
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

function open(
  access: GrantToolAccess = ACCESS,
  origins: readonly GrantToolOrigin[] = [],
) {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-qa", name: "qa-signoff" },
        connection: GITHUB,
        access,
        origins,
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

const RULE_ONLY: CompanyRulesForAgent = { ...RULES, agentWide: [] };

const tooltipOf = (id: string) => byTestId(`${id}-tooltip`)!.textContent;

const AT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

describe("company rules in the Tool access dialog", () => {
  // TEST_SCENARIO: the close operation, reserved for testers, which the owner allows: the row shows a lock named "Set by the company security policy" and no text of its own; its tooltip quotes the rule and says a tester is allowed. The owner's control is named "Your rule for issue_write close"; the owner goes Ask always, Ask once, Block and back to Allow, each step taken, and the tooltip follows; on Block nobody gets through anyway, so the row shows no lock and its control keeps its plain name.
  it("shows a company rule of an operation as a lock beside the owner's rule", () => {
    world.rules = RULE_ONLY;
    open();
    const base = "tool-operation-issue_write-close";
    const lock = byTestId(`${base}-company`)!;
    expect(lock.tagName).toBe("BUTTON");
    expect(lock.getAttribute("aria-label")).toBe(
      "Set by the company security policy",
    );
    expect(lock.querySelector("svg")).not.toBeNull();
    expect(
      radiogroupNamed("Your rule for issue_write close")!.dataset.testid,
    ).toBe(`${base}-rule`);
    expect(radiogroupNamed("issue_write close")).toBeNull();
    expect(
      byTestId(base)!
        .textContent!.replace(tooltipOf(`${base}-company`)!, "")
        .includes("Only testers"),
    ).toBe(false);
    expect(document.body.textContent).not.toContain("Your rule");
    expect(document.body.textContent).not.toContain("can't be changed here");
    expect(tooltipOf(`${base}-company`)).toBe(
      "Company policy · only testers · “Only testers may close issues.”Your settingIn effect: a tester, allowed by your setting",
    );
    for (const [rule, want] of [
      ["ask", "In effect: a tester, asked every time by your setting"],
      ["ask_once", "In effect: a tester, asked the first time by your setting"],
      ["block", null],
      ["allow", "In effect: a tester, allowed by your setting"],
    ] as const) {
      act(() => byTestId(`${base}-rule-${rule}`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-${rule}`);
      if (want === null) {
        expect(byTestId(`${base}-company`)).toBeNull();
        expect(radiogroupNamed("issue_write close")!.dataset.testid).toBe(
          `${base}-rule`,
        );
        continue;
      }
      expect(tooltipOf(`${base}-company`)).toContain(want);
    }
  });

  // TEST_SCENARIO: a whole tool for developers or testers: its row shows the lock, the control is "Your rule for add_issue_comment", and the tooltip says a developer or tester is allowed. Its own operations are covered too.
  it("shows a company rule of a tool as a lock", () => {
    world.rules = RULE_ONLY;
    open();
    expect(
      radiogroupNamed("Your rule for add_issue_comment")!.dataset.testid,
    ).toBe("tool-rule-add_issue_comment-rule");
    expect(tooltipOf("tool-rule-add_issue_comment-company")).toBe(
      "Company policy · only developers or testers · “Developers and testers may comment on issues.”In effect: a developer or tester, allowed by the default for tools that post or change",
    );
  });

  // TEST_SCENARIO: rows no company rule covers keep their name and show no lock: another operation of the same tool, the tool itself, and a read tool.
  it("leaves rows no company rule covers as they were", () => {
    world.rules = RULE_ONLY;
    open();
    act(() => byTestId("tool-group-read-toggle")!.click());
    for (const [base, name] of [
      ["tool-operation-issue_write-label", "issue_write label"],
      ["tool-rule-issue_write", "issue_write"],
      ["tool-rule-issue_read", "issue_read"],
    ] as const) {
      expect(radiogroupNamed(name)!.dataset.testid).toBe(`${base}-rule`);
      expect(byTestId(`${base}-company`)).toBeNull();
      act(() => byTestId(`${base}-rule-block`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-block`);
    }
  });

  // TEST_SCENARIO: a rule of the whole Agent shows once at the top, with its sentence, and every row shows the lock, its tooltip quoting the rule, while each row's control stays editable.
  it("shows an Agent-wide rule at the top and a lock on every row", () => {
    world.rules = { ...RULES, tools: [] };
    open();
    act(() => byTestId("tool-group-read-toggle")!.click());
    const top = byTestId("grant-tool-access-company")!;
    expect(top.textContent).toContain(
      "Company policy · only testers · “The QA sign-off agent is used by testers only.” · can't be changed here",
    );
    expect(top.querySelector("button, input, select")).toBeNull();
    for (const [base, name] of [
      ["tool-rule-issue_read", "issue_read"],
      ["tool-rule-add_issue_comment", "add_issue_comment"],
      ["tool-operation-issue_write-label", "issue_write label"],
    ] as const) {
      expect(radiogroupNamed(`Your rule for ${name}`)!.dataset.testid).toBe(
        `${base}-rule`,
      );
      expect(tooltipOf(`${base}-company`)).toContain(
        "Company policy · only testers · “The QA sign-off agent is used by testers only.”",
      );
      act(() => byTestId(`${base}-rule-ask_once`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-ask_once`);
    }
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
      expect(
        document.querySelector(
          '[aria-label="Set by the company security policy"]',
        ),
      ).toBeNull();
    }
  });

  // TEST_SCENARIO: one sentence of the policy split into a rule of the close operation and a rule of the whole Agent, both for testers. The close row's tooltip quotes the sentence once and says "a tester", once; the block at the top quotes it once.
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
    const tooltip = byTestId(
      "tool-operation-issue_write-close-company-tooltip",
    )!;
    expect([...tooltip.children].map((line) => line.textContent)).toEqual([
      `Company policy · only testers · “${text}”`,
      "Your setting",
      "In effect: a tester, allowed by your setting",
    ]);
    expect(tooltip.lastElementChild!.tagName).toBe("STRONG");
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
    const tooltip = byTestId("tool-rule-add_issue_comment-company-tooltip")!;
    expect([...tooltip.children].map((line) => line.textContent)).toEqual([
      "Company policy · only developers or testers · “Developers and testers may comment on issues.”",
      "Company policy · only testers · “Only testers may comment on release issues.”",
      "In effect: a developer or tester and a tester, allowed by the default for tools that post or change",
    ]);
  });
});

describe("a company rule only where it matters", () => {
  // TEST_SCENARIO: the label operation, which the company leaves to developers and testers, is blocked by the Agent's own rule: nobody gets through it anyway, so its row shows no lock and its control keeps its plain name. Once the owner asks instead, the lock shows, its tooltip quotes the rule and says a developer or tester is asked every time, and the control is "Your rule for issue_write label".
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
    expect(radiogroupNamed("issue_write label")!.dataset.testid).toBe(
      `${base}-rule`,
    );
    act(() => byTestId(`${base}-rule-ask`)!.click());
    expect(tooltipOf(`${base}-company`)).toBe(
      "Company policy · only developers or testers · “Developers and testers may relabel issues.”Your settingIn effect: a developer or tester, asked every time by your setting",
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

  // TEST_SCENARIO: qa-signoff's Default blocks every tool that posts or changes, and the company grants labelling to developers and testers: the label row shows the lock, its tooltip quotes the grant and says a developer or tester is allowed by the company security policy and anyone else blocked.
  it("names a grant that opens a row its Default blocks", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open(DEFAULT_BLOCKS);
    expect(tooltipOf(`${base}-company`)).toBe(
      "Company policy · developers or testers may · “Developers and testers may label issues.”In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by the default for tools that post or change",
    );
    expect(radiogroupNamed("Your rule for issue_write label")).not.toBeNull();
  });

  // TEST_SCENARIO: the Default asks about every tool that posts or changes, and the owner blocks labelling on the operation itself, or on its tool: a grant never loosens the own rule of a tool or an operation, so the row shows no lock.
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

  // TEST_SCENARIO: a row its Default already allows gains nothing from a grant, so no lock shows for it.
  it("leaves out a grant on a row that is allowed anyway", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open(ACCESS);
    expect(byTestId(`${base}-company`)).toBeNull();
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
    expect(
      byTestId(`${base}-company-tooltip`)!.lastElementChild!.textContent,
    ).toBe(
      "In effect: a developer, allowed by the company security policy; a tester, asked every time by the default for tools that post or change",
    );
  });

  const described = (operation: string, reason: string): GrantToolOrigin => ({
    rule: { tool: "issue_write", operation },
    origin: "description",
    reason,
    setBy: "sentry",
    setAt: "2026-12-07T10:00:00.000Z",
  });
  const blockedLabel: GrantToolAccess = {
    ...ACCESS,
    operations: { issue_write: { label: "block" } },
  };

  // TEST_SCENARIO: qa-signoff's description blocks labelling, and the company grants it to developers and testers: the row shows the lock, the grant's line names whom it opens to, and the In effect line names the grant that opens it, then everyone else's description block.
  it("names a grant that opens a row the description blocks", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open(blockedLabel, [described("label", "It never relabels issues.")]);
    const label = "tool-operation-issue_write-label";
    expect(byTestId(`${label}-company`)).not.toBeNull();
    expect(byTestId(`${label}-why`)).toBeNull();
    expect(tooltipOf(`${label}-company`)).toBe(
      "Company policy · developers or testers may · “Developers and testers may label issues.”Agent description · “It never relabels issues.”In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by this agent's description",
    );
    expect(radiogroupNamed("Your rule for issue_write label")).not.toBeNull();
  });

  // TEST_SCENARIO: the owner blocks labelling themselves: a grant never loosens a person's setting, so it changes nothing and the row shows the owner's own explanation, not the grant.
  it("leaves out a grant where the owner's setting decides", () => {
    world.rules = { version: 5, agentWide: [], tools: [LABEL_GRANT] };
    open(blockedLabel);
    const label = "tool-operation-issue_write-label";
    expect(byTestId(`${label}-company`)).toBeNull();
    expect(tooltipOf(`${label}-why`)).toContain(
      "In effect: blocked by your setting",
    );
  });

  // TEST_SCENARIO: a grant to developers and a restrict to developers or testers on the same row the description asks about: a developer is allowed by the grant, and a tester asked by the description.
  it("names who a grant opens a row to and who the restricts leave to its rule", () => {
    world.rules = {
      version: 5,
      agentWide: [],
      tools: [
        { ...LABEL_GRANT, roles: ["developer"] },
        {
          tool: "issue_write",
          operation: null,
          text: "Only developers and testers write issues.",
          kind: "restrict" as const,
          roles: ["developer", "tester"],
        },
      ],
    };
    open({ ...ACCESS, operations: { issue_write: { label: "ask" } } }, [
      described("label", "Asks before it relabels."),
    ]);
    expect(
      byTestId("tool-operation-issue_write-label-company-tooltip")!
        .lastElementChild!.textContent,
    ).toBe(
      "In effect: a developer, allowed by the company security policy; a tester, asked every time by this agent's description",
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

  // TEST_SCENARIO: the Agent's policy reserves the Agent for testers, and the company reserves it too: the box at the top lists the Agent's policy's line above the company's, each read-only with its own lock, and a row's lock is named for both and its tooltip names the Agent's policy first.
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
    expect(
      byTestId("tool-rule-add_issue_comment-company")!.getAttribute(
        "aria-label",
      ),
    ).toBe("Set by this agent's policy and the company security policy");
    expect(
      [...byTestId("tool-rule-add_issue_comment-company-tooltip")!.children]
        .slice(0, 2)
        .map((line) => line.textContent),
    ).toEqual([
      "Agent policy · only testers · “This agent is used by testers only.”",
      "Company policy · only testers · “The QA sign-off agent is used by testers only.”",
    ]);
  });

  // TEST_SCENARIO: the Agent's policy reserves closing for testers, and the company has no rule: the close row shows a lock named for the Agent's policy, whose tooltip quotes the rule, read-only, and says a tester is allowed; rows it does not name show nothing of it.
  it("shows an agent policy rule on the rows it covers, read-only", () => {
    world.agentRules = {
      version: 2,
      agentWide: [],
      tools: [ONLY_TESTERS_CLOSE],
    };
    open();
    const close = "tool-operation-issue_write-close";
    expect(byTestId(`${close}-company`)!.getAttribute("aria-label")).toBe(
      "Set by this agent's policy",
    );
    expect(tooltipOf(`${close}-company`)).toBe(
      "Agent policy · only testers · “Only testers close an issue from this agent.”Your settingIn effect: a tester, allowed by your setting",
    );
    expect(byTestId("tool-operation-issue_write-label-company")).toBeNull();
    expect(byTestId("grant-tool-access-company")).toBeNull();
  });

  // TEST_SCENARIO: the Default blocks every tool that posts or changes, and the Agent's policy grants labelling to developers: the tooltip names the Agent's policy as what opens the row, and anyone else is blocked.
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
    expect(tooltipOf("tool-operation-issue_write-label-company")).toBe(
      "Agent policy · developers may · “Developers may label issues from this agent.”In effect: a developer, allowed by this agent's policy; anyone else, blocked by the default for tools that post or change",
    );
  });

  // TEST_SCENARIO: the description blocks labelling, and the Agent's policy grants it to developers: the In effect line names the Agent's policy as what opens the row, and the description's block for anyone else.
  it("names an agent policy grant that opens a row the description blocks", () => {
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
    open({ ...ACCESS, operations: { issue_write: { label: "block" } } }, [
      {
        rule: { tool: "issue_write", operation: "label" },
        origin: "description",
        reason: "It never relabels issues.",
        setBy: "sentry",
        setAt: "2026-12-07T10:00:00.000Z",
      },
    ]);
    expect(tooltipOf("tool-operation-issue_write-label-company")).toBe(
      "Agent policy · developers may · “Developers may label issues from this agent.”Agent description · “It never relabels issues.”In effect: a developer, allowed by this agent's policy; anyone else, blocked by this agent's description",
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
    expect(items.length).toBe(5);
    expect([...items].filter((item) => item.disabled)).toEqual([]);
  });
});

describe("what the In effect line names", () => {
  const NEVER_RELABELS =
    "It never relabels issues and never changes what an issue says.";
  const forRows = (
    tools: CompanyRulesForAgent["tools"],
  ): CompanyRulesForAgent => ({ version: 4, agentWide: [], tools });
  const testersOn = (tool: string, operation: string | null) => ({
    tool,
    operation,
    text: "Only testers may do this.",
    kind: "restrict" as const,
    roles: ["tester"],
  });

  // TEST_SCENARIO: qa-signoff. The company policy lets developers and testers relabel issues, and only testers close them, and the whole Agent is for testers; the Agent's description blocks the label operation. Nobody gets through label anyway, so its row shows no lock and no company line, and its control is plainly "issue_write label"; its lock, the same as the company's but named "Why this rule", says it is blocked by the description, quoting its words, which the row itself never shows. The allowed close operation keeps only its lock, quoting only the rules that cover it, each sentence once.
  it("mentions no company rule on a blocked row", () => {
    world.rules = {
      version: 4,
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
          operation: "label",
          text: "Developers and testers may relabel issues.",
          kind: "restrict" as const,
          roles: ["developer", "tester"],
        },
        {
          tool: "issue_write",
          operation: "close",
          text: "Only testers may close issues.",
          kind: "restrict" as const,
          roles: ["tester"],
        },
      ],
    };
    open(
      {
        ...ACCESS,
        operations: { issue_write: { label: "block", close: "allow" } },
      },
      [
        {
          rule: { tool: "issue_write", operation: "label" },
          origin: "description",
          reason: NEVER_RELABELS,
          setBy: "sentry",
          setAt: "2026-12-07T10:00:00.000Z",
        },
      ],
    );
    const label = "tool-operation-issue_write-label";
    expect(byTestId(`${label}-company`)).toBeNull();
    expect(byTestId(`${label}-company-tooltip`)).toBeNull();
    expect(radiogroupNamed("issue_write label")!.dataset.testid).toBe(
      `${label}-rule`,
    );
    expect(byTestId(label)!.textContent).not.toContain("Company policy");
    expect(
      byTestId(label)!
        .textContent!.replace(
          byTestId(`${label}-why-tooltip`)!.textContent!,
          "",
        )
        .includes("relabels"),
    ).toBe(false);
    expect(document.body.textContent).not.toContain(
      "Developers and testers may relabel issues.",
    );
    expect(byTestId(`${label}-why`)!.getAttribute("aria-label")).toBe(
      "Why this rule",
    );
    expect(byTestId(`${label}-why`)!.querySelector("svg")!.innerHTML).toBe(
      byTestId("tool-operation-issue_write-close-company")!.querySelector(
        "svg",
      )!.innerHTML,
    );
    const why = byTestId(`${label}-why-tooltip`)!;
    expect([...why.children].map((line) => line.textContent)).toEqual([
      `Agent description · “${NEVER_RELABELS}”`,
      "In effect: blocked by this agent's description",
    ]);
    expect(why.lastElementChild!.tagName).toBe("STRONG");
    expect(why.firstElementChild!.tagName).toBe("SPAN");
    expect(byTestId("tool-operation-issue_write-close-why")).toBeNull();
    expect(
      [
        ...byTestId("tool-operation-issue_write-close-company-tooltip")!
          .children,
      ].map((line) => line.textContent),
    ).toEqual([
      "Company policy · only testers · “The QA sign-off agent is used by testers only.”",
      "Company policy · only testers · “Only testers may close issues.”",
      "Your setting",
      "In effect: a tester, allowed by your setting",
    ]);
    expect(byTestId("grant-tool-access-company")!.textContent).toContain(
      "The QA sign-off agent is used by testers only.",
    );
  });

  // TEST_SCENARIO: the owner switches the blocked label operation to Allow in the draft: the company rule now limits who gets through, so the lock and its tooltip appear, and the control is "Your rule for issue_write label".
  it("shows the lock once the draft lets a blocked row through", () => {
    world.rules = forRows([
      {
        tool: "issue_write",
        operation: "label",
        text: "Developers and testers may relabel issues.",
        kind: "restrict" as const,
        roles: ["developer", "tester"],
      },
    ]);
    open({ ...ACCESS, operations: { issue_write: { label: "block" } } });
    const label = "tool-operation-issue_write-label";
    expect(byTestId(`${label}-company`)).toBeNull();
    act(() => byTestId(`${label}-rule-ask`)!.click());
    expect(tooltipOf(`${label}-company`)).toBe(
      "Company policy · only developers or testers · “Developers and testers may relabel issues.”Your settingIn effect: a developer or tester, asked every time by your setting",
    );
    expect(radiogroupNamed("Your rule for issue_write label")).not.toBeNull();
  });

  // TEST_SCENARIO: the description allows add_issue_comment, which the company leaves to developers and testers: "a developer or tester, allowed by this agent's description", with its words quoted; the lock is its only icon.
  it("names the description that allows a row", () => {
    world.rules = forRows([
      {
        tool: "add_issue_comment",
        operation: null,
        text: "Developers and testers may comment on issues.",
        kind: "restrict" as const,
        roles: ["developer", "tester"],
      },
    ]);
    open({ ...ACCESS, overrides: { add_issue_comment: "allow" } }, [
      {
        rule: { tool: "add_issue_comment" },
        origin: "description",
        reason: "Comments on the issues it checks.",
        setBy: "sentry",
        setAt: "2026-12-07T10:00:00.000Z",
      },
    ]);
    expect(tooltipOf("tool-rule-add_issue_comment-company")).toContain(
      "Agent description · “Comments on the issues it checks.”In effect: a developer or tester, allowed by this agent's description",
    );
    expect(
      byTestId("tool-rule-add_issue_comment-company-tooltip")!.lastElementChild!
        .textContent,
    ).toBe(
      "In effect: a developer or tester, allowed by this agent's description",
    );
    expect(byTestId("tool-rule-add_issue_comment-why")).toBeNull();
  });

  // TEST_SCENARIO: the close operation asks always by an editor's setting, and by the viewer's own: the line names whose setting it is.
  it("names whose setting decides a row", () => {
    world.rules = forRows([testersOn("issue_write", "close")]);
    const asking = { ...ACCESS, operations: { issue_write: { close: "ask" } } };
    const setBy = (who: string, email?: string): GrantToolOrigin => ({
      rule: { tool: "issue_write", operation: "close" },
      origin: "user",
      setBy: who,
      ...(email ? { setByEmail: email } : {}),
      setAt: "2026-12-07T10:00:00.000Z",
    });
    open(asking as GrantToolAccess, [
      setBy("editor-sub", "editor@example.com"),
    ]);
    expect(tooltipOf("tool-operation-issue_write-close-company")).toContain(
      "In effect: a tester, asked every time by editor@example.com's setting",
    );
    expect(tooltipOf("tool-operation-issue_write-close-company")).toContain(
      `editor@example.com's setting · last changed ${AT.format(new Date("2026-12-07T10:00:00.000Z"))}`,
    );
    open(asking as GrantToolAccess, [setBy("owner-sub")]);
    expect(tooltipOf("tool-operation-issue_write-close-company")).toContain(
      "In effect: a tester, asked every time by your setting",
    );
  });

  // TEST_SCENARIO: a row with no rule of its own names what it follows: a tool, the Default of its group; an operation, its tool's rule where the tool has one, else the group's Default.
  it("names the default or the tool a row follows", () => {
    world.rules = forRows([
      testersOn("add_issue_comment", null),
      testersOn("issue_write", "reopen"),
    ]);
    open({ ...ACCESS, overrides: { issue_write: "ask_once" } });
    expect(tooltipOf("tool-rule-add_issue_comment-company")).toContain(
      "In effect: a tester, allowed by the default for tools that post or change",
    );
    expect(tooltipOf("tool-operation-issue_write-reopen-company")).toContain(
      "In effect: a tester, asked the first time by issue_write's rule",
    );
    act(() => root.unmount());
    root = createRoot(host);
    open({ ...ACCESS, overrides: {} });
    expect(tooltipOf("tool-operation-issue_write-reopen-company")).toContain(
      "In effect: a tester, allowed by the default for tools that post or change",
    );
  });
});

describe("why a row has its rule", () => {
  // TEST_SCENARIO: no company rule covers the Agent. add_issue_comment has the viewer's own Ask once: its lock, named "Why this rule", says "In effect: asked the first time by your setting". issue_write follows the Default, so it has no info button and no lock.
  it("explains a person's rule, and not a Default row", () => {
    world.rules = { version: 4, agentWide: [], tools: [] };
    open({ ...ACCESS, overrides: { add_issue_comment: "ask_once" } }, [
      {
        rule: { tool: "add_issue_comment" },
        origin: "user",
        setBy: "owner-sub",
        setAt: "2026-12-07T10:00:00.000Z",
      },
    ]);
    expect(
      byTestId("tool-rule-add_issue_comment-why-tooltip")!.textContent,
    ).toBe(
      `Your setting · last changed ${AT.format(new Date("2026-12-07T10:00:00.000Z"))}In effect: asked the first time by your setting`,
    );
    expect(
      byTestId("tool-rule-add_issue_comment-why-tooltip")!.querySelector(
        "strong",
      )!.textContent,
    ).toBe("In effect: asked the first time by your setting");
    expect(byTestId("tool-rule-add_issue_comment-company")).toBeNull();
    for (const id of [
      "tool-rule-issue_write-why",
      "tool-rule-issue_write-company",
      "tool-operation-issue_write-reopen-why",
    ])
      expect(byTestId(id)).toBeNull();
  });
});
