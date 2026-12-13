// TEST_OVERVIEW: What an Agent's key makes through the API is that Agent's: a schedule it makes is an agent's schedule, which the service holds to the Agent's one-time limits, and an artifact it makes without naming an Agent belongs to that Agent. A person signed in still makes a user's schedule and an artifact of their own.
import { describe, expect, it, vi } from "vitest";
import {
  accountOfUser,
  type Authenticated,
  type ScheduleCreator,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { callerContext, signedIn } from "../helpers/caller-context.js";
import {
  composeSchedulesForOwner,
  DEFAULT_AGENT_ONCE_LIMITS,
  type SchedulesBoot,
} from "../../modules/schedules/compose.js";

const OWNER = "owner-1";
const AGENT = "agent-a";

/* UNIT_BOUNDARY_DESCRIPTION: the caller an Agent's own key proves, inside its owner's account, allowed to manage its schedules and artifacts. */
const agentKey: Authenticated = {
  principal: {
    kind: "agent",
    id: AGENT,
    account: { kind: "account", id: accountOfUser(OWNER), owner: OWNER },
  },
  credential: {
    kind: "agentKey",
    id: "key-1",
    scopes: { itself: ["schedules:manage", "artifacts:manage"], subAgents: [] },
  },
};

function setup(caller: Authenticated) {
  const made = (type: "cron" | "rrule" | "once") => ({
    id: "s-1",
    name: "nightly",
    agentId: AGENT,
    spec: {
      type,
      cron: "0 3 * * *",
      rrule: "FREQ=DAILY",
      at: "2026-12-08T03:00:00.000Z",
      timezone: "UTC",
      task: "report",
      enabled: true,
      sessionMode: "fresh",
      createdBy: "user",
    },
  });
  const schedules = {
    createCron: vi.fn(async (_input: object, _createdBy?: ScheduleCreator) =>
      made("cron"),
    ),
    createRRule: vi.fn(async (_input: object, _createdBy?: ScheduleCreator) =>
      made("rrule"),
    ),
    createOnce: vi.fn(
      async (_input: object, _createdBy?: ScheduleCreator, _origin?: object) =>
        made("once"),
    ),
  };
  const artifactLibrary = {
    create: vi.fn(async (_input: object, _attribution: object) => ({
      id: "art-1",
    })),
  };
  const ctx = callerContext({ schedules, artifactLibrary }, caller);
  markTermsProven(ctx);
  return { api: appRouter.createCaller(ctx), schedules, artifactLibrary };
}

const base = { name: "nightly", agentId: AGENT, task: "report" };

describe("what an Agent's key makes", () => {
  // TEST_SCENARIO: each of the three ways to make a schedule tells the service an Agent made it, so the service applies the Agent's limits; a person signed in makes a user's schedule.
  it.each([
    ["createCron", { ...base, cron: "0 3 * * *" }],
    ["createRRule", { ...base, rrule: "FREQ=DAILY", timezone: "UTC" }],
    ["createOnce", { ...base, timezone: "UTC" }],
  ] as const)(
    "marks a schedule made with %s as the agent's",
    async (op, input) => {
      const byAgent = setup(agentKey);
      await byAgent.api.schedules[op](input as never);
      expect(byAgent.schedules[op].mock.calls[0]).toEqual([
        expect.objectContaining({ agentId: AGENT }),
        "agent",
      ]);

      const byPerson = setup(signedIn(OWNER));
      await byPerson.api.schedules[op](input as never);
      expect(byPerson.schedules[op].mock.calls[0]?.[1]).toBe("user");
    },
  );

  // TEST_SCENARIO: a one-time schedule an Agent's key ties to a Session, by the Session's id, reaches the service as the agent's, with the Session apart from the schedule's own fields, as the service takes it.
  it("hands the Session a one-time schedule is tied to to the service", async () => {
    const { api, schedules } = setup(agentKey);
    const origin = { sessionId: "sess-1", mode: "continue" } as const;
    await api.schedules.createOnce({ ...base, timezone: "UTC", origin });
    expect(schedules.createOnce.mock.calls[0]).toEqual([
      { ...base, timezone: "UTC" },
      "agent",
      origin,
    ]);
  });

  // TEST_SCENARIO: an artifact made with an Agent's key that names no Agent belongs to that Agent and is written by it; one that names the Agent is the same.
  it("gives an artifact made with an Agent's key to that Agent", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await api.artifactLibrary.create({ title: "Report", content: "<p>ok</p>" });
    await api.artifactLibrary.create({
      title: "Report",
      content: "<p>ok</p>",
      agentId: AGENT,
    });
    for (const [, attribution] of artifactLibrary.create.mock.calls)
      expect(attribution).toEqual({ author: "agent", agentId: AGENT });
  });

  // TEST_SCENARIO: a person signed in who names no Agent makes an artifact of their own, written by them.
  it("leaves a person's artifact with no Agent", async () => {
    const { api, artifactLibrary } = setup(signedIn(OWNER));
    await api.artifactLibrary.create({ title: "Report", content: "<p>ok</p>" });
    expect(artifactLibrary.create.mock.calls[0]?.[1]).toEqual({
      author: "user",
    });
  });
});

describe("an Agent's key and the one-time limits", () => {
  /* UNIT_BOUNDARY_DESCRIPTION: the schedules service the API composes for the owner, over a store that counts the Agent's one-time schedules as given and keeps the one it makes. */
  function limited(
    counts: { open: number; recent: number },
    caller: Authenticated,
  ) {
    const create = vi.fn(async (input: { name: string; spec: object }) => ({
      id: "s-1",
      agentId: AGENT,
      name: input.name,
      spec: input.spec,
    }));
    const repo = {
      countAgentOnce: vi.fn(async () => counts),
      create,
      get: async () => null,
    };
    const boot = {
      repo,
      runner: { sync: async () => {} },
      agentOnceLimits: DEFAULT_AGENT_ONCE_LIMITS,
      resolveProfile: async () => null,
    } as unknown as SchedulesBoot;
    const { schedules } = composeSchedulesForOwner({
      boot,
      owner: OWNER,
      agentBinding: "*",
    });
    const ctx = callerContext({ schedules }, caller);
    markTermsProven(ctx);
    return { api: appRouter.createCaller(ctx), create };
  }
  const once = { ...base, timezone: "UTC" };

  // TEST_SCENARIO: an Agent's key that already holds the most open one-time schedules, or made the most this hour, is refused another, whether or not it ties it to a Session; one below both limits makes it.
  it("holds a one-time schedule made with an Agent's key to the Agent's limits", async () => {
    const { maxOpen, maxPerHour } = DEFAULT_AGENT_ONCE_LIMITS;
    const full = limited({ open: maxOpen, recent: 0 }, agentKey);
    await expect(full.api.schedules.createOnce(once)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    await expect(
      full.api.schedules.createOnce({
        ...once,
        origin: { sessionId: "sess-1", mode: "report" },
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    const busy = limited({ open: 0, recent: maxPerHour }, agentKey);
    await expect(busy.api.schedules.createOnce(once)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(full.create).not.toHaveBeenCalled();
    expect(busy.create).not.toHaveBeenCalled();

    const room = limited(
      { open: maxOpen - 1, recent: maxPerHour - 1 },
      agentKey,
    );
    await room.api.schedules.createOnce(once);
    expect(room.create).toHaveBeenCalledOnce();
  });

  // TEST_SCENARIO: the limits are the Agent's, not a person's: the owner signed in makes a one-time schedule however many the Agent holds.
  it("leaves a person's one-time schedule outside the Agent's limits", async () => {
    const { maxOpen, maxPerHour } = DEFAULT_AGENT_ONCE_LIMITS;
    const { api, create } = limited(
      { open: maxOpen, recent: maxPerHour },
      signedIn(OWNER),
    );
    await api.schedules.createOnce(once);
    expect(create).toHaveBeenCalledOnce();
  });
});
