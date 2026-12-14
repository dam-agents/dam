// TEST_OVERVIEW: a mode the owner writes for a tool is that tool's own rule, also when it equals the group's Default it would follow, and only leaving the tool out removes it. So on issue-workbench, where the Default of the tools that post or change is Ask once and the company policy grants commenting to developers and testers, the owner's own Ask once on add_issue_comment is stored, and a tester's comment still asks, decided by the chart's policy in a real OPA; with the tool left out, the company grant opens it, since a group Default is not the owner's rule of that tool. An owner's Block equal to a Block Default stays Block under the grant the same way.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GrantToolAccess } from "api-server-api";
import type { ToolAccessPerson } from "../../modules/approvals/services/tool-access-gate.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type { ToolAccessData } from "../../modules/connections/domain/tool-access-data.js";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";
import {
  companyDataOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestCompanyRules,
} from "../helpers/opa.js";

const templates = createConnectionTemplateRegistry(buildCatalog({}));
const templateOf = (id: string) => templates.get(id);
const HOST = "mcp.example.com";
const BOB: ToolAccessPerson = { username: "bob", roles: ["tester"] };

const COMPANY: TestCompanyRules = {
  rules: [
    {
      id: "c-comment",
      kind: "grant",
      text: "Developers and testers may comment on issues.",
      operations: [{ host: HOST, tool: "add_issue_comment", operation: null }],
      agents: [],
      roles: ["developer", "tester"],
    },
  ],
  sentryAgents: ["agent-1"],
};

const ASK_ONCE_DEFAULT: GrantToolAccess = {
  read: "allow",
  write: "ask_once",
  overrides: {},
};

describe("an owner's rule equal to the Default", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  async function storedAndDecided(
    defaults: GrantToolAccess,
    rule: "ask_once" | "block",
  ) {
    const h = serviceHarness({
      templates,
      brandName: "Platform",
      mcpToolLister: fakeMcpToolLister({
        ok: true,
        tools: [
          { name: "issue_read", readOnly: true },
          { name: "add_issue_comment", readOnly: false },
        ],
      }),
    });
    const id = await h.svc.createFromTemplate({
      templateId: "custom-mcp-none",
      authKind: "none",
      name: "github",
      url: `https://${HOST}/mcp`,
      headerName: "X-Api-Key",
      value: "github-key",
    });
    await h.svc.setAgentConnections("agent-1", [id]);
    const grant = async () =>
      (await h.svc.getAgentConnections("agent-1")).connections.find(
        (c) => c.connectionId === id,
      )!;
    const decisions = opaDecisionsOf(opa, () => {
      const key = `${id}|agent-1`;
      const held: AnsweredGrant = {
        connection: h.rows.get(id)!,
        toolAccess: h.grantAccess.get(key) ?? null,
        channels: null,
      };
      return {
        ...toolAccessDataOfGrants({ "agent-1": [held] }, templateOf),
        ...companyDataOf(COMPANY),
      } as ToolAccessData;
    });
    const verdict = async () => {
      const decision = await decisions.decide({
        agent: "agent-1",
        connection: id,
        host: HOST,
        tool: "add_issue_comment",
        operations: [],
        people: [BOB],
      });
      return decision.kind === "decided" ? decision.verdict : decision.kind;
    };

    const own: GrantToolAccess = {
      ...defaults,
      overrides: { add_issue_comment: rule },
    };
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: id,
      access: own,
    });
    expect((await grant()).toolAccess).toEqual(own);
    expect(
      (await grant()).toolOrigins?.find(
        (o) => "tool" in o.rule && o.rule.tool === "add_issue_comment",
      ),
    ).toMatchObject({ origin: "user" });
    expect(await verdict()).toBe(rule === "block" ? "deny" : "ask");

    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: id,
      access: defaults,
    });
    expect((await grant()).toolAccess).toEqual(defaults);
    expect(await verdict()).toBe("allow");
  }

  // TEST_SCENARIO: the owner sets Ask once on add_issue_comment, which already follows the Ask once Default. The rule is stored as the owner's, and bob's comment asks despite the company grant; leaving the tool out stores no rule, and the grant opens the comment.
  it("is stored, and a company grant still asks", () =>
    storedAndDecided(ASK_ONCE_DEFAULT, "ask_once"));

  // TEST_SCENARIO: the Default of the tools that post or change is Block and the owner sets Block on add_issue_comment too. The rule is stored as the owner's, and bob's comment is refused despite the company grant; leaving the tool out stores no rule, and the grant opens the comment.
  it("keeps an owner's Block equal to a Block Default under a company grant", () =>
    storedAndDecided({ ...ASK_ONCE_DEFAULT, write: "block" }, "block"));
});
