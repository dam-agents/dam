// TEST_OVERVIEW: an owner may make a rule a company rule covers stricter, in any direction among the stricter modes, and changes are not one-way: on a tool the company security policy reserves for testers, the owner saves Allow, then Ask always, then Ask once, then Allow again, and every save succeeds, since the check is against the company rule and not against the rule before. No owner mode loosens the company rule, because the strictest verdict wins: after each save a developer is refused, and a tester gets the owner's own rule (allowed, asked, asked or the remembered answer, allowed). The decision is the same from the chart's policy in a real OPA and from the TypeScript reference the gate tests use.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess, ToolRule } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type {
  ToolAccessDecisions,
  ToolAccessPerson,
} from "../../modules/approvals/services/tool-access-gate.js";
import type { ToolAccessData } from "../../modules/connections/domain/tool-access-data.js";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";
import {
  companyDataOf,
  fakeOpaDecisionsOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestCompanyRules,
  type TestToolAnswer,
} from "../helpers/opa.js";

const templates = createConnectionTemplateRegistry(
  buildCatalog({
    slack: { clientId: "slack-client", clientSecret: "shh" },
    github: { clientId: "Iv1.client", clientSecret: "shh" },
  }),
);
const templateOf = (id: string) => templates.get(id);

const HOST = "mcp.example.com";
const ALICE: ToolAccessPerson = { username: "alice", roles: ["developer"] };
const BOB: ToolAccessPerson = { username: "bob", roles: ["tester"] };

const COMPANY: TestCompanyRules = {
  rules: [
    {
      id: "r-notes",
      text: "Only testers may write notes.",
      operations: [{ host: HOST, tool: "notes_write", operation: null }],
      agents: [],
      roles: ["tester"],
    },
  ],
  sentryAgents: ["agent-1"],
};

const accessWith = (rule: ToolRule): GrantToolAccess => ({
  read: "allow",
  write: "block",
  overrides: { notes_write: rule },
});

function harness() {
  return serviceHarness({
    templates,
    brandName: "Platform",
    mcpToolLister: fakeMcpToolLister({
      ok: true,
      tools: [
        { name: "notes_search", readOnly: true },
        { name: "notes_write", readOnly: false },
      ],
    }),
  });
}

async function connectNotes(h: ReturnType<typeof harness>) {
  const id = await h.svc.createFromTemplate({
    templateId: "custom-mcp-none",
    authKind: "none",
    name: "my-notes",
    url: `https://${HOST}/mcp`,
    headerName: "X-Api-Key",
    value: "notes-key",
  });
  return h.rows.get(id)!;
}

describe("an owner's rule on a scope a company rule covers", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  // TEST_SCENARIO: the company security policy reserves notes_write for testers. The owner saves Allow, Ask always, Ask once (first unanswered, then with a remembered allow) and Allow again; each save succeeds and stores the owner's rule. After each, alice, a developer, is refused by the company rule, and bob, a tester, gets the owner's rule, the same from a real OPA and from the TypeScript reference.
  it("saves every step, and the strictest verdict decides each", async () => {
    const h = harness();
    const notes: Connection = await connectNotes(h);
    await h.svc.setAgentConnections("agent-1", [notes.id]);

    let held: AnsweredGrant[] = [];
    const grantsOf = () => ({ "agent-1": held });
    const real = opaDecisionsOf(
      opa,
      () =>
        ({
          ...toolAccessDataOfGrants(grantsOf(), templateOf),
          ...companyDataOf(COMPANY),
        }) as ToolAccessData,
    );
    const fake = fakeOpaDecisionsOf(grantsOf, templateOf, () => COMPANY);
    const verdictOf = async (
      decisions: ToolAccessDecisions,
      person: ToolAccessPerson,
    ) => {
      const decision = await decisions.decide({
        agent: "agent-1",
        connection: notes.id,
        host: HOST,
        tool: "notes_write",
        operations: [],
        people: [person],
      });
      return decision.kind === "decided" ? decision.verdict : decision.kind;
    };

    const steps: {
      rule: ToolRule;
      answers?: readonly TestToolAnswer[];
      tester: "allow" | "ask" | "deny";
    }[] = [
      { rule: "allow", tester: "allow" },
      { rule: "ask", tester: "ask" },
      { rule: "ask_once", tester: "ask" },
      {
        rule: "ask_once",
        answers: [{ rule: { tool: "notes_write" }, verdict: "allow" }],
        tester: "allow",
      },
      { rule: "allow", tester: "allow" },
    ];
    for (const step of steps) {
      await h.svc.setGrantToolAccess({
        agentId: "agent-1",
        connectionId: notes.id,
        access: accessWith(step.rule),
      });
      const listed = await h.svc.getAgentConnections("agent-1");
      const saved = listed.connections.find(
        (c) => c.connectionId === notes.id,
      )?.toolAccess;
      expect(saved).toEqual(accessWith(step.rule));
      held = [
        {
          connection: h.rows.get(notes.id)!,
          channels: null,
          toolAccess: saved!,
          ...(step.answers ? { answers: step.answers } : {}),
        },
      ];
      for (const decisions of [real, fake]) {
        expect(await verdictOf(decisions, ALICE)).toBe("deny");
        expect(await verdictOf(decisions, BOB)).toBe(step.tester);
      }
    }
  });
});
