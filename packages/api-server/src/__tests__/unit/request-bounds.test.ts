// TEST_OVERVIEW: the wrapper that puts the whole egress check inside its bounds, against a fake check and fake bounds. The scenarios pin that a request outside a bound never reaches the check, that every bound is asked again after the check allows, and that the wrapper only ever turns an allow into a refusal.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as securityLogModule from "../../core/security-log.js";
import type { ExtAuthzDecision } from "../../modules/approvals/services/ext-authz-gate.js";
import {
  withinBounds,
  type GateRequest,
  type OutOfBounds,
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

  it.each(Object.keys(noBounds) as (keyof RequestBounds)[])(
    "asks every bound it is given: %s",
    async (name) => {
      const gate = withinBounds(
        { ...noBounds, [name]: async () => OUTSIDE },
        { gateRequest: async () => "allow" },
      );
      expect(await gate.gateRequest(REQUEST)).toEqual(REFUSED);
    },
  );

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
