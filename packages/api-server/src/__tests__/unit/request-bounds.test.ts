// TEST_OVERVIEW: the wrapper that puts the whole egress check inside its bounds, against a fake check and fake bounds. The scenarios pin that a request outside a bound never reaches the check, that every bound is asked again after the check allows, that a sub-agent's request its parent's rules do not allow passes only with the owner's answer for that parent, and that the wrapper only ever turns an allow into a refusal.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as securityLogModule from "../../core/security-log.js";
import type { ExtAuthzDecision } from "../../modules/approvals/services/ext-authz-gate.js";
import {
  type AllowedForParent,
  type AskedForParent,
  withinBounds,
  type GateRequest,
  type OutOfBounds,
  type ParentStanding,
  type RequestBounds,
} from "../../modules/approvals/services/request-bounds.js";
import { noBounds } from "../helpers/approvals-fakes.js";

const REQUEST: GateRequest = {
  agentId: "builder",
  host: "API.Example.Test",
  port: 443,
  tls: true,
  method: "GET",
  path: "/v1/items?token=1",
};

const OUTSIDE: OutOfBounds = {
  basis: "credential",
  reason: "credential-stale",
  detail: { connection: "conn-1" },
  response: { status: 503, headers: {}, body: "not yet" },
};

/* UNIT_BOUNDARY_DESCRIPTION: a check that gives one answer, inside a bound that answers each state in turn and then keeps the last. */
function world(input: {
  bound: (OutOfBounds | null)[];
  check?: ExtAuthzDecision;
}) {
  const asked: string[] = [];
  let reads = 0;
  const gate = withinBounds(
    {
      ...noBounds,
      grants: async () => {
        asked.push("bound");
        return input.bound[Math.min(reads++, input.bound.length - 1)] ?? null;
      },
    },
    {
      gateRequest: async () => {
        asked.push("check");
        return input.check ?? "allow";
      },
    },
  );
  return { gate, asked };
}

const REFUSED = {
  verdict: "refuse",
  basis: "credential",
  response: OUTSIDE.response,
};

describe("an egress check inside its bounds", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks the bound before the check, and again after it allows", async () => {
    const w = world({ bound: [null] });
    expect(await w.gate.gateRequest(REQUEST)).toBe("allow");
    expect(w.asked).toEqual(["bound", "check", "bound"]);
  });

  it("refuses a request outside a bound without asking the check", async () => {
    const w = world({ bound: [OUTSIDE] });
    expect(await w.gate.gateRequest(REQUEST)).toEqual(REFUSED);
    expect(w.asked).toEqual(["bound"]);
  });

  it.each<[string, Partial<RequestBounds>]>([
    ["parent", { parent: async () => ({ kind: "outside", outside: OUTSIDE }) }],
    ["grants", { grants: async () => OUTSIDE }],
  ])("asks every bound it is given: %s", async (_name, bound) => {
    const gate = withinBounds(
      { ...noBounds, ...bound },
      { gateRequest: async () => "allow" },
    );
    expect(await gate.gateRequest(REQUEST)).toEqual(REFUSED);
  });

  it("refuses a request that left its bound while the check waited", async () => {
    const w = world({ bound: [null, OUTSIDE] });
    expect(await w.gate.gateRequest(REQUEST)).toEqual(REFUSED);
    expect(w.asked).toEqual(["bound", "check", "bound"]);
  });

  it.each<ExtAuthzDecision>([
    "deny",
    {
      verdict: "refuse",
      basis: "rule",
      response: { status: 403, headers: {}, body: "its own rule" },
    },
  ])("keeps the check's own refusal as it is: %j", async (check) => {
    const w = world({ bound: [null, OUTSIDE], check });
    expect(await w.gate.gateRequest(REQUEST)).toEqual(check);
    expect(w.asked).toEqual(["bound", "check"]);
  });

  it("fails when a bound cannot be read, which the gateway answers as a denial", async () => {
    const gate = withinBounds(
      {
        ...noBounds,
        grants: async () => {
          throw new Error("database is away");
        },
      },
      { gateRequest: async () => "allow" },
    );
    await expect(gate.gateRequest(REQUEST)).rejects.toThrow("database is away");
  });

  it("logs the refusal with its reason, the Agent and the host, and no query", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    await world({ bound: [OUTSIDE] }).gate.gateRequest(REQUEST);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toMatchObject([
      "warn",
      "egress.decision",
      {
        agentId: "builder",
        target: "api.example.test",
        decision: "deny",
        reason: "credential-stale",
        detail: { basis: "credential", connection: "conn-1", method: "GET" },
      },
    ]);
    expect(JSON.stringify(log.mock.calls[0])).not.toContain("token=1");
  });
});

describe("a sub-agent's request its parent's rules do not allow", () => {
  const PARENT_REFUSAL: OutOfBounds = {
    basis: "parent",
    reason: "parent-not-asked",
    detail: { parent: "builder" },
    response: { status: 403, headers: {}, body: "send it again" },
  };
  const within: ParentStanding = { kind: "within" };
  const asks = (parentId = "builder"): ParentStanding => ({
    kind: "asks",
    asked: { parentId, outsideOrganization: false },
    unanswered: PARENT_REFUSAL,
  });
  const denies: ParentStanding = {
    kind: "outside",
    outside: { ...PARENT_REFUSAL, reason: "parent-denies" },
  };
  const forParent = (answeredFor: string): AllowedForParent => ({
    verdict: "allow",
    answeredFor,
  });

  /* UNIT_BOUNDARY_DESCRIPTION: a parent that stands in one way before the check and in another after it, around a check that gives one answer. */
  function family(
    [before, after]: readonly [ParentStanding, ParentStanding],
    check: ExtAuthzDecision | AllowedForParent,
  ) {
    const told: (AskedForParent | null)[] = [];
    let reads = 0;
    const gate = withinBounds(
      { ...noBounds, parent: async () => (reads++ === 0 ? before : after) },
      {
        gateRequest: async (_request, asked) => {
          told.push(asked);
          return check;
        },
      },
    );
    return { told, decide: () => gate.gateRequest(REQUEST) };
  }

  const refused = { verdict: "refuse", basis: "parent" };

  it("tells the check which parent the owner is asked for", async () => {
    const w = family([asks(), asks()], "deny");
    expect(await w.decide()).toBe("deny");
    expect(w.told).toEqual([
      { parentId: "builder", outsideOrganization: false },
    ]);
    const alone = family([within, within], "allow");
    await alone.decide();
    expect(alone.told).toEqual([null]);
  });

  // TEST_SCENARIO: every way a check can allow, against where the parent stands before and after it. The request passes in the first three rows only: the parent's rules allow it now, or the owner answered for this parent.
  it.each<
    [
      string,
      readonly [ParentStanding, ParentStanding],
      ExtAuthzDecision | AllowedForParent,
      "allow" | typeof refused,
    ]
  >([
    ["its parent allows it throughout", [within, within], "allow", "allow"],
    [
      "the owner allowed it for both, once",
      [asks(), asks()],
      forParent("builder"),
      "allow",
    ],
    [
      "the owner allowed it for both, and its parent now has the rule",
      [asks(), within],
      forParent("builder"),
      "allow",
    ],
    ["nobody answered for its parent", [asks(), asks()], "allow", refused],
    [
      "the owner answered for another parent",
      [asks(), asks()],
      forParent("scratch"),
      refused,
    ],
    [
      "its parent lost the rule while the owner was asked for it alone",
      [within, asks()],
      "allow",
      refused,
    ],
    [
      "its parent denies it by now, whatever the owner answered",
      [asks(), denies],
      forParent("builder"),
      refused,
    ],
    ["its parent denies it", [denies, denies], "allow", refused],
  ])("%s", async (_name, standings, check, decision) => {
    const w = family(standings, check);
    if (decision === "allow") expect(await w.decide()).toBe("allow");
    else expect(await w.decide()).toMatchObject(decision);
  });

  it("asks nobody when its parent denies it", async () => {
    const w = family([denies, denies], "allow");
    await w.decide();
    expect(w.told).toEqual([]);
  });

  it("holds it to its grants too, before the owner is asked", async () => {
    const told: unknown[] = [];
    const gate = withinBounds(
      { parent: async () => asks(), grants: async () => OUTSIDE },
      {
        gateRequest: async (_request, asked) => {
          told.push(asked);
          return forParent("builder");
        },
      },
    );
    expect(await gate.gateRequest(REQUEST)).toEqual(REFUSED);
    expect(told).toEqual([]);
  });
});
