// TEST_OVERVIEW: the remembered answers of a grant's Ask once rules, as the Connections service shows and resets them. Each answer comes with the Agent's Connections, beside the tool access it belongs to: the rule it covers, its verdict, who gave it and when. Ask again forgets the answer of one rule and leaves the others, and changing a rule's mode forgets its answer too, while a save that keeps the rule's mode keeps it. Every reset reaches the security log; a reset of a rule with no answer changes nothing and logs nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import * as securityLogModule from "../../core/security-log.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type { GrantToolAnswerRow } from "../../modules/connections/infrastructure/connections-repository.js";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(buildCatalog({}));

const ASK_ONCE: GrantToolAccess = {
  read: "ask_once",
  write: "allow",
  overrides: { notes_delete: "ask_once" },
};

const ANSWERED_AT = new Date("2026-12-06T10:00:00Z");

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

type Harness = ReturnType<typeof harness>;

async function askingOnce(h: Harness): Promise<Connection> {
  const id = await h.svc.createFromTemplate({
    templateId: "custom-mcp-none",
    authKind: "none",
    name: "my-notes",
    url: "https://mcp.example.com/mcp",
    headerName: "X-Api-Key",
    value: "notes-key",
  });
  await h.svc.setAgentConnections("agent-1", [id]);
  await h.svc.setGrantToolAccess({
    agentId: "agent-1",
    connectionId: id,
    access: ASK_ONCE,
  });
  const answers: GrantToolAnswerRow[] = [
    {
      ruleId: "rule-read",
      connectionId: id,
      agentId: "agent-1",
      rule: { group: "read" },
      verdict: "allow",
      answeredBy: "editor-1",
      answeredAt: ANSWERED_AT,
    },
    {
      ruleId: "rule-delete",
      connectionId: id,
      agentId: "agent-1",
      rule: { tool: "notes_delete" },
      verdict: "deny",
      answeredBy: "owner",
      answeredAt: ANSWERED_AT,
    },
  ];
  h.grantAnswers.set(`${id}|agent-1`, answers);
  return h.rows.get(id)!;
}

async function answersOf(h: Harness, connectionId: string) {
  const listed = await h.svc.getAgentConnections("agent-1");
  return listed.connections.find((c) => c.connectionId === connectionId)
    ?.toolAnswers;
}

describe("remembered answers of a grant", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: a grant whose Ask once rules remember an allow for the read tools and a deny for one other tool. The Agent's Connections show both beside the tool access, each with its rule, verdict, who gave it and when.
  it("come with the Agent's Connections", async () => {
    const h = harness();
    const notes = await askingOnce(h);
    expect(await answersOf(h, notes.id)).toEqual([
      {
        rule: { group: "read" },
        verdict: "allow",
        answeredBy: "editor-1",
        answeredAt: ANSWERED_AT.toISOString(),
      },
      {
        rule: { tool: "notes_delete" },
        verdict: "deny",
        answeredBy: "owner",
        answeredAt: ANSWERED_AT.toISOString(),
      },
    ]);
  });

  // TEST_SCENARIO: someone chooses Ask again on the rule of the read tools. Its answer is gone and the security log says who reset which answer; the answer of the other rule stays. Ask again on it once more finds nothing and logs nothing.
  it("forget one rule's answer on Ask again", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const h = harness();
    const notes = await askingOnce(h);
    await h.svc.resetToolAnswer({
      agentId: "agent-1",
      connectionId: notes.id,
      rule: { group: "read" },
    });
    expect((await answersOf(h, notes.id))?.map((a) => a.rule)).toEqual([
      { tool: "notes_delete" },
    ]);
    const resets = () =>
      log.mock.calls.filter(
        ([, event]) => event === "connection.tool_answer_reset",
      );
    expect(resets()).toEqual([
      [
        "info",
        "connection.tool_answer_reset",
        expect.objectContaining({
          actor: "owner",
          agentId: "agent-1",
          target: notes.id,
          reason: "ask-again",
          detail: expect.objectContaining({
            rule: { group: "read" },
            verdict: "allow",
            answeredBy: "editor-1",
          }),
        }),
      ],
    ]);

    await h.svc.resetToolAnswer({
      agentId: "agent-1",
      connectionId: notes.id,
      rule: { group: "read" },
    });
    expect(resets()).toHaveLength(1);
  });

  // TEST_SCENARIO: the owner saves the tool access with the rule of the read tools still Ask once and notes_delete changed to Ask always. The answer of the rule whose mode changed is gone, logged as a reset; the answer of the unchanged rule stays.
  it("forget the answer of a rule whose mode changes, and keep the others", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const h = harness();
    const notes = await askingOnce(h);
    await h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: notes.id,
      access: { ...ASK_ONCE, overrides: { notes_delete: "ask" } },
    });
    expect((await answersOf(h, notes.id))?.map((a) => a.rule)).toEqual([
      { group: "read" },
    ]);
    expect(log).toHaveBeenCalledWith(
      "info",
      "connection.tool_answer_reset",
      expect.objectContaining({
        reason: "mode-changed",
        detail: expect.objectContaining({ rule: { tool: "notes_delete" } }),
      }),
    );
  });

  // TEST_SCENARIO: Ask again names an Agent that does not hold the Connection. It is refused, and no answer changes.
  it("refuse Ask again for an Agent that does not hold the Connection", async () => {
    const h = harness();
    const notes = await askingOnce(h);
    await expect(
      h.svc.resetToolAnswer({
        agentId: "agent-2",
        connectionId: notes.id,
        rule: { group: "read" },
      }),
    ).rejects.toThrow(/not granted/);
    expect(await answersOf(h, notes.id)).toHaveLength(2);
  });
});
