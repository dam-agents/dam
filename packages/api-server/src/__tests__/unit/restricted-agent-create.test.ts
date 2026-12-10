// TEST_OVERVIEW: a Restricted Agent is asked for only when an Agent is made, and only by a person who turned the restricted-agents feature on. A create that asks for one without the feature is refused before any Agent is made, plain or from a starter kit, and no other API call takes the mark, so nothing sets or clears it later.
import type { Permission } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { callerContext, userKeyCaller } from "../helpers/caller-context.js";

const MAKE: Permission[] = ["agents:manage", "kits:manage"];

function setup(featureOn: boolean) {
  const create = vi.fn(async () => {
    throw new Error("made");
  });
  const apply = vi.fn(async () => {
    throw new Error("made");
  });
  const ctx = callerContext(
    {
      agents: { create },
      starterKits: { apply },
      features: { flags: async () => ({ "restricted-agents": featureOn }) },
      terms: { isAccepted: async () => true },
    },
    userKeyCaller(MAKE),
  );
  return { caller: appRouter.createCaller(ctx), create, apply };
}

const AGENT = { name: "vault", templateId: "default", restricted: true };
const KIT = {
  catalog: "platform",
  kitId: "generalist",
  name: "vault",
  connectionIds: [],
  skipSchedules: [],
  scheduleOverrides: [],
  restricted: true,
};

describe("asking for a Restricted Agent", () => {
  // TEST_SCENARIO: a person who never turned the feature on asks the API for a restricted agent. The create is refused and no agent is made.
  it("refuses a restricted create without the feature", async () => {
    const w = setup(false);
    await expect(w.caller.agents.create(AGENT)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(w.create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the same person asks for a restricted agent from a starter kit. The apply is refused and no agent is made.
  it("refuses a restricted starter kit apply without the feature", async () => {
    const w = setup(false);
    await expect(w.caller.starterKits.create(KIT)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(w.apply).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a person with the feature on asks for a restricted agent. The create reaches the service with the mark.
  it("passes a restricted create on with the feature", async () => {
    const w = setup(true);
    await expect(w.caller.agents.create(AGENT)).rejects.toThrow("made");
    expect(w.create).toHaveBeenCalledWith(
      expect.objectContaining({ restricted: true }),
    );
  });

  // TEST_SCENARIO: every API call's input is read for a field that names the mark. Only the two calls that make an Agent take one, beside the usage record of that choice, which names no Agent. So no later call, from a person or from an Agent's own key, sets or clears it.
  it("is taken by the calls that make an Agent and by no call on an Agent that exists", () => {
    const takers = Object.entries(
      appRouter._def.procedures as unknown as Record<
        string,
        { _def: { inputs: unknown[] } }
      >,
    )
      .filter(([, procedure]) =>
        procedure._def.inputs.some(
          (input) =>
            input instanceof z.ZodObject && "restricted" in input.shape,
        ),
      )
      .map(([path]) => path)
      .sort();
    expect(takers).toEqual([
      "agents.create",
      "starterKits.create",
      "usage.entryPointChosen",
    ]);
  });
});
