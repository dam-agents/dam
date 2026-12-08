// TEST_OVERVIEW: Dambledore is made under the brand's assistant name, and nothing
// TEST_OVERVIEW: is made under a name an Agent of the person's already carries. The
// TEST_OVERVIEW: record names only an Agent the platform made, and only ever one:
// TEST_OVERVIEW: while that Agent is there — renamed, disabled, asleep — it is the
// TEST_OVERVIEW: assistant and nothing else is made, so an Agent the person made
// TEST_OVERVIEW: under the name is never greeted as the assistant. The platform
// TEST_OVERVIEW: makes one at the first admitted request, once, and logs a failure
// TEST_OVERVIEW: rather than failing the request. Concurrent callers make one Agent
// TEST_OVERVIEW: between them, and a caller that loses waits for the winner's Agent
// TEST_OVERVIEW: instead of making a second.
import { describe, expect, it } from "vitest";

import {
  agentStore,
  assistantService,
  NAME,
  OWNER,
  rowStore,
} from "../helpers/assistant-world.js";

describe("the request that gives a person one", () => {
  // TEST_SCENARIO: the person's first admitted request makes one ordinary Agent under the assistant's name, instructed as the greeting says, with no provider chosen for it so it starts on their default profile; the record names it, ready.
  it("makes one Agent at the first admitted request", async () => {
    const w = assistantService();
    await w.ensure();
    expect(w.agents.create).toHaveBeenCalledTimes(1);
    const input = w.agents.create.mock.calls[0]![0];
    expect(input.name).toBe(NAME);
    const instructions = (input as unknown as { instructions: string })
      .instructions;
    expect(instructions).toContain(`I'm ${NAME}, your personal DAM agent.`);
    // TEST_SCENARIO: the standing instructions report the greeting as it now reads, with no provider line at all, since the notice above the composer is what names CurveBender.
    expect(instructions).not.toContain("You're set up with");
    expect(instructions).not.toContain("switch providers");
    expect(instructions).not.toContain("Agent settings");
    expect(w.enrolled).toHaveBeenCalledTimes(1);
    expect(w.provisioned).toHaveBeenCalledTimes(1);
    expect(w.rows.rows.get(OWNER)).toMatchObject({
      agentId: w.agents.ids()[0],
      state: "ready",
    });
    expect(await w.assistants.state()).toMatchObject({ used: false });
  });

  // TEST_SCENARIO: an Agent the person made under the name is not the platform's, so nothing is made and no record exists: the greeting and the landing never speak of their Agent.
  it("makes nothing when the person owns an Agent under the name", async () => {
    const agents = agentStore([NAME]);
    const w = assistantService({ agents });
    await w.ensure();
    expect(agents.create).not.toHaveBeenCalled();
    expect(w.rows.rows.size).toBe(0);
    expect(await w.assistants.state()).toBeNull();
  });

  // TEST_SCENARIO: the person has not accepted the Terms of Use, so nothing is made for them.
  it("makes nothing for a person who is not admitted", async () => {
    const unadmitted = assistantService({ admitted: false });
    await unadmitted.ensure();
    expect(unadmitted.agents.create).not.toHaveBeenCalled();
    expect(unadmitted.rows.rows.size).toBe(0);
  });

  // TEST_SCENARIO: two requests meet the platform at once, the second while the first is between the name check and the store write; the record's primary key settles which of them makes the Agent, so there is one between them.
  it("makes one Agent when two requests race", async () => {
    const agents = agentStore();
    const w = assistantService({ agents });
    const release = agents.holdCreate();
    const first = w.ensure();
    const second = w.ensure();
    release();
    await Promise.all([first, second]);
    expect(agents.named(NAME)).toHaveLength(1);
    expect(w.rows.rows.get(OWNER)).toMatchObject({ state: "ready" });
  });

  // TEST_SCENARIO: a create wrote the Agent and then failed on its bookkeeping, so the record still says `creating` while the Agent is there: the next request asks for that same Agent again — the create resumes it, its finishing steps run — and the record is marked ready only then, instead of handing over a half-made Agent.
  it("finishes an Agent an earlier attempt left half-made", async () => {
    const agents = agentStore();
    await agents.create({ id: "agent-half", name: NAME });
    agents.create.mockClear();
    const rows = rowStore({
      owner: OWNER,
      agentId: "agent-half",
      state: "creating",
      firstResult: null,
      epoch: 0,
      used: false,
      resetAt: null,
      welcomed: false,
    });
    const w = assistantService({ rows, agents });

    await w.ensure();
    expect(agents.create).toHaveBeenCalledWith(
      expect.objectContaining({ id: "agent-half" }),
    );
    expect(agents.ids()).toEqual(["agent-half"]);
    expect(w.provisioned).toHaveBeenCalledTimes(1);
    expect(rows.rows.get(OWNER)).toMatchObject({
      state: "ready",
      agentId: "agent-half",
    });
  });

  // TEST_SCENARIO: the checklist's bookkeeping is what fails, after the Agent was made: the record stays `creating`, so the bookkeeping is retried with the next request and the row is marked ready only once it landed.
  it("keeps the record creating until the bookkeeping lands", async () => {
    const agents = agentStore();
    const w = assistantService({ agents });
    w.provisioned.mockRejectedValueOnce(new Error("checklist store down"));
    await expect(w.ensure()).resolves.toBeUndefined();
    const agent = agents.ids()[0]!;
    expect(w.rows.rows.get(OWNER)).toMatchObject({
      state: "creating",
      agentId: agent,
    });

    await w.ensure();
    expect(w.provisioned).toHaveBeenCalledTimes(2);
    expect(w.rows.rows.get(OWNER)).toMatchObject({ state: "ready" });
  });

  // TEST_SCENARIO: the create fails on the request path, where nobody asked for it and nobody waits to be told: the request completes, the claim is kept, and the next request finishes the same Agent.
  it("never fails the request, and the next request retries", async () => {
    const agents = agentStore();
    const w = assistantService({ agents });
    agents.create.mockRejectedValueOnce(new Error("store is down"));
    await expect(w.ensure()).resolves.toBeUndefined();
    expect(w.rows.rows.get(OWNER)).toMatchObject({ state: "creating" });

    await w.ensure();
    expect(agents.create).toHaveBeenCalledTimes(2);
    expect(w.rows.rows.get(OWNER)).toMatchObject({ state: "ready" });
    expect(w.provisioned).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the person deleted Dammy; the record still says they were given one, so no later request makes another — the reset is their way to ask again.
  it("does not make another after the person deleted theirs", async () => {
    const agents = agentStore();
    const w = assistantService({ agents });
    await w.ensure();
    agents.remove(agents.ids()[0]!);
    await w.ensure();
    expect(agents.create).toHaveBeenCalledTimes(1);
    expect(agents.ids()).toHaveLength(0);
  });

  // TEST_SCENARIO: the person renamed the Agent the platform made; the record still names it, so it is the assistant and no request makes a second one.
  it("keeps the Agent the record names, renamed or not", async () => {
    const agents = agentStore();
    const w = assistantService({ agents });
    await w.ensure();
    const id = agents.ids()[0]!;
    agents.rename(id, "Research helper");
    await w.ensure();
    expect(agents.create).toHaveBeenCalledTimes(1);
    expect(agents.ids()).toEqual([id]);
    expect(await w.assistants.state()).toMatchObject({ agentId: id });
  });

  // TEST_SCENARIO: an Agent of the person's already carries the name when the request arrives, so nothing is made; the name is read from the store on every call, so once they rename that Agent away the next request makes Dammy.
  it("re-reads the name on each call", async () => {
    const agents = agentStore([NAME]);
    const w = assistantService({ agents });
    await w.ensure();
    expect(agents.create).not.toHaveBeenCalled();
    agents.rename(agents.ids()[0]!, "Research helper");
    await w.ensure();
    expect(agents.create).toHaveBeenCalledTimes(1);
    expect(agents.named(NAME)).toHaveLength(1);
  });

  // TEST_SCENARIO: the name is matched exactly and case-sensitively, so an Agent called "dambledore" does not stand in for Dambledore, and no numbered name is ever used for the one it makes.
  it("takes the exact name, never a numbered one", async () => {
    const agents = agentStore(["dambledore", `${NAME} 2`]);
    const w = assistantService({ agents });
    await w.ensure();
    expect(agents.create).toHaveBeenCalledTimes(1);
    expect(agents.create.mock.calls[0]![0]).toMatchObject({ name: NAME });
    expect(agents.named(NAME)).toHaveLength(1);
  });

  // TEST_SCENARIO: the create failed, so the record still says its Agent is being made and the request is answered rather than failed; a later request asks for that same Agent and finishes it.
  it("logs a failed create and retries the same Agent", async () => {
    const agents = agentStore();
    const w = assistantService({ agents });
    agents.create.mockRejectedValueOnce(new Error("apiserver said no"));
    await expect(w.ensure()).resolves.toBeUndefined();
    const pending = w.rows.rows.get(OWNER)!;
    expect(pending.state).toBe("creating");
    await w.ensure();
    expect(agents.create).toHaveBeenCalledTimes(2);
    expect(agents.create.mock.calls[1]![0]).toMatchObject({
      id: pending.agentId,
    });
    expect(agents.ids()).toEqual([pending.agentId]);
    expect(w.rows.rows.get(OWNER)).toMatchObject({ state: "ready" });
  });
});
