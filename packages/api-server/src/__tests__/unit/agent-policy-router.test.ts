// TEST_OVERVIEW: who may read and save an Agent's policy through the app's API. Saving needs what turning the Agent's Sentry switch needs, which only its owner holds: the owner saves a new version, each in the security log, and an Agent Editor, who may view the Agent, reads the policy and its rules but is refused the save before the service runs. Someone the Agent is not shared with finds no Agent.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import * as securityLogModule from "../../core/security-log.js";
import { createAgentPolicyForUser } from "../../modules/agent-policy/services/agent-policy-service.js";
import { memoryAgentPolicyRepository } from "../helpers/agent-policy.js";
import {
  type AccessWorld,
  callerContext,
  signedIn,
} from "../helpers/caller-context.js";

const OWNER = signedIn("owner-1", { email: "owner@platform.local" });
const EDITOR = signedIn("editor-1", { email: "editor@platform.local" });
const STRANGER = signedIn("stranger-1", { email: "stranger@platform.local" });

/* UNIT_BOUNDARY_DESCRIPTION: the owner's agent-q, which the editor edits and nobody else is given. */
const WORLD: AccessWorld = {
  ownerOf: (agentId) => (agentId === "agent-q" ? "owner-1" : null),
  editors: { "agent-q": ["editor@platform.local"] },
};

function setup() {
  const repo = memoryAgentPolicyRepository();
  const callerOf = (caller: Authenticated) => {
    const email =
      caller.principal.kind === "user"
        ? (caller.principal.verifiedEmail ?? null)
        : null;
    const ctx = callerContext(
      {
        agentPolicy: createAgentPolicyForUser({
          repo,
          forConnection: async () => ({
            version: null,
            agentWide: [],
            tools: [],
          }),
        })({
          sub: caller.principal.id,
          email,
        }),
      },
      caller,
      WORLD,
    );
    markTermsProven(ctx);
    return appRouter.createCaller(ctx);
  };
  return {
    repo,
    owner: callerOf(OWNER),
    editor: callerOf(EDITOR),
    stranger: callerOf(STRANGER),
  };
}

describe("an Agent's policy in the app's API", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: the owner saves twice: each save is a new version, read back with who saved it, and each is in the security log with the Agent, the version and the text's length, never the text.
  it("lets the owner save new versions, each logged", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = setup();
    const first = await w.owner.agentPolicy.save({
      agentId: "agent-q",
      text: "  Only testers close an issue.  ",
    });
    expect(first).toMatchObject({
      agentId: "agent-q",
      text: "Only testers close an issue.",
      version: 1,
      updatedByEmail: "owner@platform.local",
      rulesVersion: null,
      rules: [],
    });
    const second = await w.owner.agentPolicy.save({
      agentId: "agent-q",
      text: "Only testers use this agent.",
    });
    expect(second.version).toBe(2);
    const saves = log.mock.calls.filter(
      ([, event]) => event === "agent_policy.saved",
    );
    expect(saves.map(([, , fields]) => fields)).toEqual([
      expect.objectContaining({
        actor: "owner-1",
        agentId: "agent-q",
        detail: { version: 1, chars: 28 },
      }),
      expect.objectContaining({
        actor: "owner-1",
        agentId: "agent-q",
        detail: { version: 2, chars: 28 },
      }),
    ]);
    expect(JSON.stringify(saves)).not.toContain("testers");
  });

  // TEST_SCENARIO: an editor reads the owner's policy, and is refused its save as forbidden; the policy stays at the owner's version.
  it("lets an editor read it and not change it", async () => {
    const w = setup();
    await w.owner.agentPolicy.save({ agentId: "agent-q", text: "v1" });
    expect(
      await w.editor.agentPolicy.get({ agentId: "agent-q" }),
    ).toMatchObject({ text: "v1", version: 1 });
    await expect(
      w.editor.agentPolicy.save({ agentId: "agent-q", text: "mine" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await w.repo.read("agent-q")).text).toBe("v1");
  });

  // TEST_SCENARIO: someone the Agent is not shared with finds no Agent, for the read and the save.
  it("finds no Agent for a stranger", async () => {
    const w = setup();
    await expect(
      w.stranger.agentPolicy.get({ agentId: "agent-q" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      w.stranger.agentPolicy.save({ agentId: "agent-q", text: "x" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
