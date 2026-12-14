// TEST_OVERVIEW: who may set an agent's own scope on its grant. Only a person signed in as the connection's owner: an API key, and so an agent that holds the platform connection's key, is refused before the service runs, so an agent can never change its own access.
import { describe, expect, it, vi } from "vitest";
import {
  platformOwnScope,
  PLATFORM_AGENT_KEY_SCOPES,
  KEY_PERMISSIONS,
  type Authenticated,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  callerContext,
  userKeyCaller,
  agentKeyCaller,
  signedIn,
} from "../helpers/caller-context.js";

const INPUT = {
  agentId: "agent-1",
  connectionId: "conn-dam",
  scope: { kind: "platform", reach: "own" },
} as const;

function setup(user: Authenticated) {
  const connections = { setGrantScope: vi.fn(async () => {}) };
  const ctx = callerContext({ connections }, user);
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), connections };
}

describe("setting an agent's own scope", () => {
  // TEST_SCENARIO: the owner, signed in, sets the scope. The input reaches the service as given, a platform scope with no list of switches holding every switch, as an older CLI sends it.
  it("lets the signed-in owner set it", async () => {
    const { caller, connections } = setup(signedIn());
    await caller.connections.setGrantScope(INPUT);
    expect(connections.setGrantScope).toHaveBeenCalledWith({
      ...INPUT,
      scope: platformOwnScope(),
    });
  });

  // TEST_SCENARIO: the platform connection's own key holds every scope a person's key has. An agent that holds it is still refused, as is any API key and an agent's own key.
  it.each<[string, Authenticated]>([
    ["the platform connection's owner key", userKeyCaller(KEY_PERMISSIONS)],
    [
      "an agent's own key",
      agentKeyCaller("agent-1", PLATFORM_AGENT_KEY_SCOPES.itself),
    ],
  ])("refuses %s", async (_name, user) => {
    const { caller, connections } = setup(user);
    await expect(caller.connections.setGrantScope(INPUT)).rejects.toMatchObject(
      {
        code: "FORBIDDEN",
      },
    );
    expect(connections.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the scope's shape is checked before the service runs: an unknown kind or reach, or an extra field, is refused.
  it("refuses a scope of an unknown shape", async () => {
    const { caller, connections } = setup(signedIn());
    await expect(
      caller.connections.setGrantScope({
        ...INPUT,
        scope: { kind: "platform", reach: "all" } as never,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.connections.setGrantScope({
        ...INPUT,
        scope: { kind: "platform", reach: "own", extra: 1 } as never,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(connections.setGrantScope).not.toHaveBeenCalled();
  });
});
