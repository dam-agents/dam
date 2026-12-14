// TEST_OVERVIEW: the audit line of a rule an owner writes, edits or revokes names the rule's path without the query values it carries. The rule keeps the whole path, because it matches it, and the log keeps the path and the names of its query parameters.
import { noHostCopy, signedInOwner } from "../helpers/escalation.js";
import { describe, expect, it, vi, type MockInstance } from "vitest";
import { createEgressRulesService } from "../../modules/egress-rules/services/egress-rules-service.js";
import type { EgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import type { NewEgressRule } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import type { EgressRuleRow } from "../../modules/egress-rules/domain/types.js";
import type { AgentL7HostsPort } from "../../modules/egress-rules/infrastructure/k8s-agent-l7-hosts-port.js";
import * as securityLogModule from "../../core/security-log.js";

const PATH = "/f?X-Amz-Signature=s3cr3t&sig=a%20b";

function rowFrom(r: NewEgressRule): EgressRuleRow {
  return {
    id: r.id,
    agentId: r.agentId,
    host: r.host,
    ...(r.port ? { port: r.port } : {}),
    method: r.method,
    pathPattern: r.pathPattern,
    verdict: r.verdict,
    decidedBy: r.decidedBy,
    decidedAt: new Date(0),
    status: "active",
    source: r.source,
  };
}

function world(seed: EgressRuleRow[] = []) {
  const rows = [...seed];
  const repo = {
    insert: async (row: NewEgressRule) => {
      const r = rowFrom(row);
      rows.push(r);
      return r;
    },
    getById: async (id: string) => rows.find((r) => r.id === id) ?? null,
    updateTakeOwnership: async (input: {
      id: string;
      method: string;
      pathPattern: string;
      verdict: EgressRuleRow["verdict"];
      decidedBy: string;
      source: EgressRuleRow["source"];
    }) => {
      const r = rows.find((x) => x.id === input.id);
      if (!r) return null;
      Object.assign(r, {
        method: input.method,
        pathPattern: input.pathPattern,
        verdict: input.verdict,
        decidedBy: input.decidedBy,
        source: input.source,
      });
      return r;
    },
    revoke: async (id: string) => {
      const r = rows.find((x) => x.id === id);
      if (r) r.status = "revoked";
    },
    listForAgent: async (agentId: string) =>
      rows.filter((r) => r.agentId === agentId && r.status === "active"),
  } as unknown as EgressRulesRepository;
  const l7Hosts: AgentL7HostsPort = { set: async () => {} };
  const service = createEgressRulesService({
    ...signedInOwner(),
    copyHost: noHostCopy,
    repo,
    l7Hosts,
    trustedHosts: [],
    isAgentOwnedBy: async () => true,
    ownerSub: "sub-1",
    actor: "sub-1",
    resolveUserEmail: async () => null,
  });
  return { service, rows };
}

function auditLineOf(
  log: MockInstance<typeof securityLogModule.securityLog>,
  event: string,
): Record<string, unknown> {
  const call = log.mock.calls.find(([, name]) => name === event);
  if (!call) throw new Error(`no ${event} line`);
  return call[2].detail as Record<string, unknown>;
}

function expectNoQueryValue(
  log: MockInstance<typeof securityLogModule.securityLog>,
): void {
  const lines = JSON.stringify(log.mock.calls);
  expect(lines).not.toContain("s3cr3t");
  expect(lines).not.toContain("a%20b");
}

describe("the audit line of a rule an owner writes, edits or revokes", () => {
  // TEST_SCENARIO: the owner allows the whole path of a request, query included, so the rule matches it; the audit line of that create names the path and its parameter names, never a query value.
  it("names a created rule's path without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();

    await w.service.create({
      agentId: "a1",
      host: "api.example.com",
      method: "GET",
      pathPattern: PATH,
      verdict: "allow",
    });

    expect(w.rows.map((r) => r.pathPattern)).toEqual([PATH]);
    expect(auditLineOf(log, "egress_rule.create")).toMatchObject({
      pathPattern: "/f",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });

  // TEST_SCENARIO: the owner edits a rule's path to a whole path with a query, and the rule keeps it; the audit line of the edit names the path and its parameter names only.
  it("names an edited rule's path without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world([
      rowFrom({
        id: "r1",
        agentId: "a1",
        host: "api.example.com",
        method: "GET",
        pathPattern: "/f",
        verdict: "allow",
        decidedBy: "sub-1",
        source: "manual",
      }),
    ]);

    await w.service.update({ id: "r1", pathPattern: PATH });

    expect(w.rows.map((r) => r.pathPattern)).toEqual([PATH]);
    expect(auditLineOf(log, "egress_rule.update")).toMatchObject({
      pathPattern: "/f",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });

  // TEST_SCENARIO: the owner revokes that rule, and its stored path is what the audit line would have copied verbatim; the line names the path and its parameter names only, while the rule already written keeps the whole path.
  it("names a revoked rule's path without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world([
      rowFrom({
        id: "r1",
        agentId: "a1",
        host: "api.example.com",
        method: "GET",
        pathPattern: PATH,
        verdict: "allow",
        decidedBy: "sub-1",
        source: "manual",
      }),
    ]);

    await w.service.revoke("r1");

    expect(w.rows.map((r) => r.pathPattern)).toEqual([PATH]);
    expect(auditLineOf(log, "egress_rule.revoke")).toMatchObject({
      pathPattern: "/f",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });
});
