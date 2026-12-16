// TEST_OVERVIEW: with Sentry on, the gate reads the body of every request to an MCP host, and the gateway sends a body only where the Connection's Secret asks for it. A Secret written before every MCP Connection asked for bodies, under a grant that limits no tool call, does not ask, so every call of that Connection would be refused once Sentry is on. Turning the switch on writes the Secrets of the Agent's MCP Connections again, and of the sub-agents and Apps it launched, before the switch is stored; so does a new grant to an Agent that has Sentry on.
import { describe, expect, it, vi } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  memoryParents,
  stubAgentsService,
} from "../helpers/agents-service-stub.js";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(buildCatalog({}));
const HOSTS_ANNOTATION = "agent-platform.ai/injection-hosts";
const ALLOW_ALL: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
};

function harness(
  sentryOn: (agentId: string) => Promise<boolean>,
  parents: Record<string, string> = {},
) {
  return serviceHarness({
    templates,
    parentOf: async (agentId) => parents[agentId] ?? null,
    brandName: "Platform",
    sentryOn,
    mcpToolLister: fakeMcpToolLister({
      ok: true,
      tools: [{ name: "notes_write", readOnly: false }],
    }),
  });
}
type Harness = ReturnType<typeof harness>;

async function connectNotes(h: Harness, name: string): Promise<Connection> {
  const id = await h.svc.createFromTemplate({
    templateId: "custom-mcp-none",
    authKind: "none",
    name,
    url: `https://${name}.example.com/mcp`,
    headerName: "X-Api-Key",
    value: "notes-key",
  });
  return h.rows.get(id)!;
}

function secretPathOf(connection: Connection): string {
  if (connection.auth.kind !== "header") throw new Error("no header Secret");
  return connection.auth.valueRef.path;
}

/* The Secret as a release wrote it before every MCP Connection asked for request bodies. */
function dropBodyCheck(h: Harness, connection: Connection): void {
  const path = secretPathOf(connection);
  const stored = h.secrets.get(path)!;
  const entries = JSON.parse(stored.annotations[HOSTS_ANNOTATION]!) as {
    checkBody?: boolean;
  }[];
  h.secrets.set(path, {
    ...stored,
    annotations: {
      [HOSTS_ANNOTATION]: JSON.stringify(
        entries.map(({ checkBody: _, ...entry }) => entry),
      ),
    },
  });
}

function asksForBodies(h: Harness, connection: Connection): boolean {
  const entries = JSON.parse(
    h.secrets.get(secretPathOf(connection))!.annotations[HOSTS_ANNOTATION]!,
  ) as { checkBody?: boolean }[];
  return entries.some((entry) => entry.checkBody === true);
}

/* A Connection the Agent holds with a grant that limits nothing, and a Secret that asks for no body. */
async function olderGrant(h: Harness, agentId: string, name: string) {
  const conn = await connectNotes(h, name);
  await h.svc.setAgentConnections(agentId, [conn.id]);
  await h.svc.setGrantToolAccess({
    agentId,
    connectionId: conn.id,
    access: ALLOW_ALL,
  });
  dropBodyCheck(h, conn);
  expect(asksForBodies(h, conn)).toBe(false);
  return conn;
}

describe("request bodies for Sentry", () => {
  // TEST_SCENARIO: an Agent and a sub-agent it launched each hold an older MCP Connection under a grant that limits nothing, and a third Agent holds another. The owner turns Sentry on for the first Agent: the Secrets of its Connection and of its sub-agent's are written again and ask for bodies, before the switch is stored; the third Agent's is left as it was.
  it("writes the Secrets again when the switch goes on, the sub-agents' too", async () => {
    const h = harness(async () => false);
    const own = await olderGrant(h, "agent-1", "own-notes");
    const launched = await olderGrant(h, "sub-1", "sub-notes");
    const other = await olderGrant(h, "agent-2", "other-notes");
    const parents = memoryParents();
    parents.rows.set("sub-1", "agent-1");
    let switchStoredFirst: boolean | null = null;
    const { agents, patchSpec } = stubAgentsService(() => ({}), {
      parents,
      sentryTurningOn: async (agentIds) => {
        switchStoredFirst = patchSpec.mock.calls.length > 0;
        await h.svc.askForRequestBodies(agentIds);
      },
    });

    await agents.update({ id: "agent-1", sentry: true });

    expect(asksForBodies(h, own)).toBe(true);
    expect(asksForBodies(h, launched)).toBe(true);
    expect(asksForBodies(h, other)).toBe(false);
    expect(switchStoredFirst).toBe(false);
    expect(patchSpec.mock.calls[0]![2]).toEqual({ sentry: true });
  });

  // TEST_SCENARIO: the owner turns Sentry off. Nothing is written again: a Secret that asks for bodies does no harm with Sentry off.
  it("writes nothing when the switch goes off", async () => {
    const turningOn = vi.fn(async () => {});
    const { agents } = stubAgentsService(() => ({}), {
      sentryTurningOn: turningOn,
    });
    await agents.update({ id: "agent-1", sentry: false });
    expect(turningOn).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent holds an older MCP Connection under a grant that limits nothing, and launches a sub-agent, whose new grant of that Connection copies the Agent's access and so limits nothing either. With Sentry on for the two, the new grant writes the Secret again; with Sentry off it leaves the Secret as it was.
  it.each([
    ["on", true],
    ["off", false],
  ] as const)(
    "at a new grant with Sentry %s, the Secret asks for bodies: %s",
    async (_switch, on) => {
      const h = harness(async () => on, { "sub-1": "agent-1" });
      const notes = await olderGrant(h, "agent-1", "own-notes");
      await h.svc.setAgentConnections("sub-1", [notes.id]);
      expect(asksForBodies(h, notes)).toBe(on);
    },
  );
});
