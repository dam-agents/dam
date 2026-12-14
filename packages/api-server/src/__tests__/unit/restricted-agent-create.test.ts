// TEST_OVERVIEW: a Restricted Agent is asked for only when an Agent is made. No other API call takes the mark, so nothing sets or clears it later.
import { appRouter } from "api-server-api/router";
import { expect, it } from "vitest";
import { z } from "zod";

// TEST_SCENARIO: every API call's input is read for a field that names the mark. Only the two calls that make an Agent take one, beside the usage record of that choice, which names no Agent. So no later call, from a person or from an Agent's own key, sets or clears it.
it("the mark is taken by the calls that make an Agent and by no call on an Agent that exists", () => {
  const takers = Object.entries(
    appRouter._def.procedures as unknown as Record<
      string,
      { _def: { inputs: unknown[] } }
    >,
  )
    .filter(([, procedure]) =>
      procedure._def.inputs.some(
        (input) => input instanceof z.ZodObject && "restricted" in input.shape,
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
