// TEST_OVERVIEW: an Agent's sessions through the platform's procedures, decided by the real enforcement point: an Agent's own key lists, renames and messages its own sessions; a parent lists, renames and messages its sub-agent's sessions, as it already could prompt them through the sub-agent's chat socket; an Agent's key on an Agent that is neither itself nor its sub-agent is refused all three; a person who may talk to the Agent renames and messages its sessions.
import { TRPCError } from "@trpc/server";
import {
  PLATFORM_AGENT_KEY_SCOPES,
  type AgentSessionsService,
  type Authenticated,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../core/security-log.js", () => ({ securityLog: vi.fn() }));

import {
  agentKeyCaller,
  callerContext,
  signedIn,
  userKeyCaller,
} from "../helpers/caller-context.js";

/* UNIT_BOUNDARY_DESCRIPTION: Ada's account: builder holds tester; stranger is another Agent of hers; kims is an Agent of Kim's account. */
const OWNERS: Record<string, string> = {
  builder: "ada",
  tester: "ada",
  stranger: "ada",
  kims: "kim",
};
const WORLD = {
  ownerOf: (id: string) => OWNERS[id] ?? null,
  parents: { tester: "builder" },
  editors: { builder: ["ben@example.test"] },
};

const platformKey = (agentId: string): Authenticated =>
  agentKeyCaller(agentId, PLATFORM_AGENT_KEY_SCOPES.itself, {
    subAgents: PLATFORM_AGENT_KEY_SCOPES.subAgents,
    ownerSub: "ada",
  });

function api(caller: Authenticated) {
  const agentSessions = {
    list: vi.fn(async () => ({ sessions: [] })),
    rename: vi.fn(
      async (input: { sessionId: string; title: string | null }) => ({
        sessionId: input.sessionId,
        title: input.title,
      }),
    ),
    sendMessage: vi.fn(async (input: { sessionId: string }) => ({
      queued: true as const,
      sessionId: input.sessionId,
      running: false,
      delivery: "starts a new turn in that session",
    })),
  } satisfies AgentSessionsService;
  const ctx = callerContext({ agentSessions }, caller, WORLD);
  markTermsProven(ctx);
  return { call: appRouter.createCaller(ctx).sessions, agentSessions };
}

const outcome = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "allowed",
    (err: unknown) => {
      if (!(err instanceof TRPCError)) throw err;
      return err.code;
    },
  );

const list = (caller: Authenticated, agentId: string) =>
  outcome(api(caller).call.list({ agentId }));
const rename = (caller: Authenticated, agentId: string) =>
  outcome(
    api(caller).call.rename({ agentId, sessionId: "s-1", title: "Nightly" }),
  );
const send = (caller: Authenticated, agentId: string) =>
  outcome(
    api(caller).call.sendMessage({
      agentId,
      sessionId: "s-2",
      text: "the plan changed",
      fromSessionId: "s-1",
    }),
  );

describe("an Agent's sessions through the platform", () => {
  // TEST_SCENARIO: builder's own key lists, renames and messages builder's sessions, what list_sessions, rename_session and send_session_message let it do, and the service is handed the call as asked.
  it("lets an Agent's key list, rename and message its own sessions", async () => {
    const builder = platformKey("builder");
    expect(await list(builder, "builder")).toBe("allowed");
    expect(await rename(builder, "builder")).toBe("allowed");
    expect(await send(builder, "builder")).toBe("allowed");

    const { call, agentSessions } = api(builder);
    await call.sendMessage({
      agentId: "builder",
      sessionId: "s-2",
      text: "hi",
      fromSessionId: "s-1",
    });
    expect(agentSessions.sendMessage).toHaveBeenCalledWith({
      agentId: "builder",
      sessionId: "s-2",
      text: "hi",
      fromSessionId: "s-1",
    });
  });

  // TEST_SCENARIO: builder's key on stranger, another Agent of the same account that is not its sub-agent, and on an Agent of another account, is refused all three, and the service is never called.
  it("refuses an Agent's key on an Agent that is neither itself nor its sub-agent", async () => {
    const builder = platformKey("builder");
    for (const agentId of ["stranger", "kims"]) {
      expect(await list(builder, agentId)).toBe("NOT_FOUND");
      expect(await rename(builder, agentId)).toBe("NOT_FOUND");
      expect(await send(builder, agentId)).toBe("NOT_FOUND");
    }
    const tester = platformKey("tester");
    expect(await list(tester, "builder")).toBe("NOT_FOUND");
    expect(await rename(tester, "builder")).toBe("NOT_FOUND");
    expect(await send(tester, "builder")).toBe("NOT_FOUND");
  });

  // TEST_SCENARIO: builder lists, renames and messages tester's sessions, which it already reaches with `sessions:manage` through tester's chat socket.
  it("lets a parent list, rename and message its sub-agent's sessions", async () => {
    const builder = platformKey("builder");
    expect(await list(builder, "tester")).toBe("allowed");
    expect(await rename(builder, "tester")).toBe("allowed");
    expect(await send(builder, "tester")).toBe("allowed");
  });

  // TEST_SCENARIO: the owner signed in and an editor rename the Agent's sessions and send a message into one, as they could already prompt it; the service gets the message as asked, and a person of another account is refused.
  it("lets a person who may talk to the Agent rename and message its sessions", async () => {
    for (const person of [
      signedIn("ada"),
      signedIn("ben", { email: "ben@example.test" }),
    ]) {
      expect(await rename(person, "builder")).toBe("allowed");
      const { call, agentSessions } = api(person);
      await call.sendMessage({
        agentId: "builder",
        sessionId: "s-2",
        text: "hi",
      });
      expect(agentSessions.sendMessage).toHaveBeenCalledWith({
        agentId: "builder",
        sessionId: "s-2",
        text: "hi",
      });
    }
    expect(await send(signedIn("kim"), "builder")).toBe("NOT_FOUND");
  });

  // TEST_SCENARIO: a key that names `sessions:read` alone lists the sessions and renames none: renaming takes `sessionMessages:manage`, which reading does not include.
  it("asks for sessionMessages:manage to rename, which reading does not give", async () => {
    const reader = userKeyCaller(["sessions:read"], "ada");
    expect(await list(reader, "builder")).toBe("allowed");
    expect(await rename(reader, "builder")).toBe("FORBIDDEN");
    const lister = agentKeyCaller("builder", ["sessions:read"], {
      ownerSub: "ada",
    });
    expect(await list(lister, "builder")).toBe("allowed");
    expect(await rename(lister, "builder")).toBe("FORBIDDEN");
    expect(await send(lister, "builder")).toBe("FORBIDDEN");
  });
});
