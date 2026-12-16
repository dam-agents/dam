// TEST_OVERVIEW: the `sentry` feature decides only whether Sentry is offered to a person, never whether its rules apply or who may turn an Agent's switch. A person who stored nothing has the feature off. Their Agent with Sentry on is still decided by the company security policy, through the gate's tool-access step and the chart's policy in a real OPA, whatever the person then stores for the feature. The Agent's switch is turned through the API by its owner with the feature off, and the switch alone changes the decision.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  featureIdSchema,
  type Connection,
  type FeatureId,
  type FeatureMode,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  createToolAccessGate,
  type ToolAccessPerson,
} from "../../modules/approvals/services/tool-access-gate.js";
import { createSentryAgents } from "../../modules/agents/services/sentry-agents.js";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import type { ToolAccessData } from "../../modules/connections/domain/tool-access-data.js";
import { createFeaturesService } from "../../modules/features/services/features-service.js";
import { stubAgentsService } from "../helpers/agents-service-stub.js";
import { callerContext, signedIn } from "../helpers/caller-context.js";
import {
  companyDataOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
} from "../helpers/opa.js";

const HOST = "api.githubcopilot.com";
const OWNER = "owner-1";
const AGENT = "agent-1";

const templateOf = () => ({
  toolAccess: { readTools: ["issue_read"] },
  defaultToolMode: "read-only" as const,
  authKind: "oauth" as const,
  contributions: [],
});

const CONNECTION = {
  id: "conn-a",
  ownerId: OWNER,
  templateId: "github",
  name: "github",
  inputs: {},
  auth: {
    kind: "oauth",
    clientId: "cid",
    scopes: [],
    accessTokenRef: { storeId: "test", path: "conn-a", field: "access_token" },
  },
  contributions: [
    {
      kind: "egress-inject",
      host: HOST,
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    { kind: "mcp-entry", name: "github", url: `https://${HOST}/mcp` },
  ],
} as unknown as Connection;

const HELD: AnsweredGrant[] = [
  {
    connection: CONNECTION,
    channels: null,
    toolAccess: { read: "allow", write: "allow", overrides: {} },
  },
];

const ALICE: ToolAccessPerson = { username: "alice", roles: ["developer"] };

const CLOSE_RULE = {
  id: "r-close",
  text: "Only testers may close issues.",
  operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
  agents: [],
  roles: ["tester"],
};

const CLOSE = { method: "update", issue_number: 7, state: "closed" };

/* UNIT_BOUNDARY_DESCRIPTION: one install with Sentry, one owner who stored no feature choice, and their Agent with its stored Sentry switch on. The features service, the read of the switch, the Agents service behind the API and the gate are the real ones; only the stores are in memory. */
function install(opa: RunningOpa) {
  const storedFlags: Partial<Record<FeatureId, boolean>> = {};
  const switches = new Map<string, boolean>([[AGENT, true]]);

  const features = createFeaturesService({
    repo: {
      listEnabled: async () => ({ ...storedFlags }),
      upsert: async (_owner, feature, enabled) => {
        storedFlags[feature as FeatureId] = enabled;
      },
    },
    owner: OWNER,
    surface: "test",
    modes: Object.fromEntries(
      featureIdSchema.options.map((id) => [id, "user"]),
    ) as Record<FeatureId, FeatureMode>,
  });

  const sentryAgents = createSentryAgents({
    enabled: true,
    agents: {
      get: async (id) =>
        switches.has(id) ? { spec: { sentry: switches.get(id) } } : null,
      list: async () =>
        [...switches].map(([id, on]) => ({ id, spec: { sentry: on } })),
    },
    parents: { parentsOf: async () => new Map() },
  });

  const { agents, patchSpec } = stubAgentsService((id) => ({
    sentry: switches.get(id) === true,
  }));
  patchSpec.mockImplementation(async (id, owner, patch) => {
    if ("sentry" in patch) switches.set(id, patch.sentry === true);
    return parseInfraAgent({
      metadata: {
        name: id,
        labels: { "agent-platform.ai/owner": owner ?? OWNER },
      },
      spec: {
        name: "test-agent",
        image: "example.com/agent:latest",
        ...(switches.get(id) === true && { sentry: true }),
      },
    });
  });

  const ctx = callerContext(
    { agents, features, terms: { isAccepted: async () => true } },
    signedIn(OWNER),
  );
  markTermsProven(ctx);

  let listed: readonly string[] = [];
  const gate = createToolAccessGate({
    connections: {
      forAgent: async (agentId) => {
        const sentry = await sentryAgents.has(agentId);
        listed = await sentryAgents.now();
        return {
          limiting: (request) =>
            toolAccessFor(HELD, templateOf, request, { everyGrant: sentry }),
          held: () => heldToolAccess(HELD, templateOf, { everyGrant: sentry }),
          granted: (connectionId) => connectionId === CONNECTION.id,
          sentry,
        };
      },
    },
    decisions: opaDecisionsOf(
      opa,
      () =>
        ({
          ...toolAccessDataOfGrants({ [AGENT]: HELD }, templateOf),
          ...companyDataOf({ rules: [CLOSE_RULE], sentryAgents: listed }),
        }) as ToolAccessData,
    ),
    people: { of: async () => [ALICE] },
  });

  /* UNIT_BOUNDARY_DESCRIPTION: what the gate answers when alice, a developer, has the Agent close an issue: "pass", or the refusal's text. */
  async function close(): Promise<string> {
    const outcome = await gate.check({
      agentId: AGENT,
      identity: { ownerSub: OWNER, agentId: AGENT },
      via: undefined,
      host: HOST,
      tls: true,
      tlsHost: HOST,
      method: "POST",
      path: "/mcp",
      connectionId: CONNECTION.id,
      body: {
        sent: true,
        partial: false,
        bytes: new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "issue_write", arguments: CLOSE },
          }),
        ),
      },
    });
    return outcome.kind === "refuse"
      ? (JSON.parse(outcome.response.body).error.message as string)
      : outcome.kind;
  }

  return {
    caller: appRouter.createCaller(ctx),
    storedFlags,
    switches,
    close,
  };
}

const REFUSED =
  'because the company security policy says: "Only testers may close issues." and alice does not hold tester, so the call was not made.';

describe("the sentry feature", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  // TEST_SCENARIO: the owner stored nothing, so their `sentry` feature is off, and their Agent has Sentry on. "Only testers may close issues.": alice, a developer, has the Agent close an issue and is refused by the company rule. The owner then turns the feature on, and off again: the refusal is the same each time.
  it("leaves an Agent with Sentry on under the company rules, whatever the feature says", async () => {
    const world = install(opa);
    expect((await world.caller.features.flags()).sentry).toBe(false);
    expect(world.storedFlags).toEqual({});
    expect(await world.close()).toContain(REFUSED);

    for (const enabled of [true, false]) {
      const flags = await world.caller.features.setFlag({
        feature: "sentry",
        enabled,
      });
      expect(flags.sentry).toBe(enabled);
      expect(await world.close()).toContain(REFUSED);
    }
    expect(world.switches.get(AGENT)).toBe(true);
  });

  // TEST_SCENARIO: the owner, with the feature off and nothing stored, turns the Agent's Sentry switch off through the API: the call is accepted, and alice's close now passes, since the company rules decide only an Agent with Sentry on. The owner turns it on again, still with the feature off, and the close is refused again. No feature choice was written on the way.
  it("lets the owner turn the Agent's switch with the feature off", async () => {
    const world = install(opa);
    expect((await world.caller.features.flags()).sentry).toBe(false);

    const off = await world.caller.agents.setSentry({
      id: AGENT,
      sentry: false,
    });
    expect(off.sentry).toBe(false);
    expect(await world.close()).toBe("pass");

    const on = await world.caller.agents.setSentry({ id: AGENT, sentry: true });
    expect(on.sentry).toBe(true);
    expect(await world.close()).toContain(REFUSED);

    expect((await world.caller.features.flags()).sentry).toBe(false);
    expect(world.storedFlags).toEqual({});
  });
});
