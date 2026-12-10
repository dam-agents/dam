import { describe, it, expect } from "vitest";
import { noHostCopy, signedInOwner } from "../helpers/escalation.js";
import {
  childEgressSchema,
  egressRuleCreateInputSchema,
  starterKitEgressRuleSchema,
} from "api-server-api";

import type { EgressRuleRow } from "../../modules/egress-rules/domain/types.js";
import type { EgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { createEgressRulesService } from "../../modules/egress-rules/services/egress-rules-service.js";

const base = {
  agentId: "a1",
  method: "GET",
  pathPattern: "/x",
  verdict: "allow" as const,
};

const refusal = /every host/;

describe("egressRuleCreateInputSchema host validation", () => {
  it.each([
    "api.github.com",
    "example.com",
    "sub.domain.example.co.uk",
    "*.example.com",
    "10.0.0.1",
  ])("accepts valid host %s", (host) => {
    expect(
      egressRuleCreateInputSchema.safeParse({ ...base, host }).success,
    ).toBe(true);
  });

  it.each([
    'evil.com" , "injected',
    "host\nkey: value",
    "a b",
    "https://example.com",
    "example.com/path",
    "",
  ])("rejects injection-shaped host %j", (host) => {
    expect(
      egressRuleCreateInputSchema.safeParse({ ...base, host }).success,
    ).toBe(false);
  });

  // TEST_SCENARIO: the gateway reaches a rule for every host over a chain that keeps TLS, so the check it makes carries a server name and no request; the api-server fills in `*` for the method and path. A rule that narrowed either would be saved and never decide a request.
  it.each([
    { method: "GET", pathPattern: "*" },
    { method: "*", pathPattern: "/v1/*" },
    { method: "DELETE", pathPattern: "/repos/*" },
  ])("refuses a rule for every host that narrows by %j", (narrow) => {
    const parsed = egressRuleCreateInputSchema.safeParse({
      ...base,
      host: "*",
      verdict: "deny",
      ...narrow,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message).join()).toMatch(refusal);
  });

  it("accepts a rule for every host that names no method or path", () => {
    for (const verdict of ["allow", "deny"] as const) {
      expect(
        egressRuleCreateInputSchema.safeParse({
          agentId: "a1",
          host: "*",
          method: "*",
          pathPattern: "*",
          verdict,
        }).success,
      ).toBe(true);
    }
  });

  // TEST_SCENARIO: a starter kit brings rules from its own repository, so it meets the same refusal rather than writing a rule the gate cannot enforce.
  it("refuses the same narrowing in a starter kit's rule", () => {
    expect(
      starterKitEgressRuleSchema.safeParse({ host: "*", method: "GET" })
        .success,
    ).toBe(false);
    expect(
      starterKitEgressRuleSchema.safeParse({
        host: "*",
        pathPattern: "/v1/*",
      }).success,
    ).toBe(false);
    expect(starterKitEgressRuleSchema.safeParse({ host: "*" }).success).toBe(
      true,
    );
  });

  // TEST_SCENARIO: the rules a launching agent gives its sub-agent arrive as this schema, so a child's egress cannot hold a rule the gate never reads either.
  it("refuses the same narrowing in a child's egress rules", () => {
    expect(
      childEgressSchema.safeParse({
        open: [{ host: "*", method: "GET", verdict: "deny" }],
      }).success,
    ).toBe(false);
    expect(
      childEgressSchema.safeParse({
        open: [{ host: "*", pathPattern: "/v1/*", verdict: "allow" }],
      }).success,
    ).toBe(false);
    expect(
      childEgressSchema.safeParse({ open: [{ host: "*", verdict: "deny" }] })
        .success,
    ).toBe(true);
  });
});

// TEST_SCENARIO: a rule for every host was written before this refusal, and its owner can still change its method or path. The update meets the same refusal, so the old rule cannot be narrowed instead of created.
describe("egress-rules-service refuses to narrow a rule for every host", () => {
  it("rejects the update and writes nothing", async () => {
    const rule: EgressRuleRow = {
      id: "r1",
      agentId: "a1",
      host: "*",
      method: "*",
      pathPattern: "*",
      verdict: "allow",
      decidedBy: "sub-1",
      decidedAt: new Date(0),
      status: "active",
      source: "manual",
    };
    let written = false;
    const service = createEgressRulesService({
      ...signedInOwner(),
      copyHost: noHostCopy,
      repo: {
        getById: async () => rule,
        listForAgent: async () => [rule],
        updateTakeOwnership: async () => {
          written = true;
          return rule;
        },
      } as unknown as EgressRulesRepository,
      l7Hosts: { set: async () => {} },
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: "sub-1",
      actor: "sub-1",
      resolveUserEmail: async () => null,
    });

    await expect(service.update({ id: "r1", method: "GET" })).rejects.toThrow(
      refusal,
    );
    expect(written).toBe(false);
  });
});
