// TEST_OVERVIEW: the in-cluster Sentry API's company security policy, over HTTP, with the company policy's services and an in-memory store behind it. Sentry reads the policy an Operator saved and writes the rules it split from one version of it; every request without the install's service token is refused. A write for the version the policy holds replaces every company rule, so saving a new version and writing its rules replaces the old version's, and the next decision follows them with no restart; a write for a version the policy no longer holds is refused as stale. Only rules about who may do what are taken, each a grant or a restrict: a rule with any other field, such as a data rule, no role, no kind, or code, is refused. The Operator's read lists the rules under the text with each Agent's name, and a write tells the tool-access policy's sync and reaches the security log without the rules' words.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as securityLogModule from "../../core/security-log.js";
import { createSentryApi } from "../../apps/sentry-api/app.js";
import {
  companyPolicyOf,
  createCompanyPolicyAdmin,
  createCompanyRulesWriter,
} from "../../modules/company-policy/services/company-policy-service.js";
import { memoryCompanyPolicyRepository } from "../helpers/company-policy.js";

const TOKEN = "sentry-service-token-of-the-install";
const HOST = "api.githubcopilot.com";

const CLOSE = {
  text: "Only testers may close issues.",
  kind: "restrict",
  operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
  agents: [],
  roles: ["tester"],
};
const QA = {
  text: "The QA sign-off agent is used by testers only.",
  kind: "restrict",
  operations: [],
  agents: ["agent-q"],
  roles: ["tester"],
};

function world() {
  const repo = memoryCompanyPolicyRepository();
  const changed = vi.fn(async () => {});
  const agentNames = async () => new Map([["agent-q", "qa-signoff"]]);
  const operator = createCompanyPolicyAdmin({ repo, agentNames })({
    sub: "op-1",
    email: "op@platform.local",
  });
  const rules = createCompanyRulesWriter({ repo, changed });
  const app = createSentryApi({
    token: TOKEN,
    agents: { list: () => Promise.reject(new Error("not in this test")) },
    toolRules: {
      targets: async () => null,
      write: () => Promise.reject(new Error("not in this test")),
    },
    companyPolicy: {
      read: () => companyPolicyOf({ repo, agentNames }),
      write: (version, written) => rules.write(version, written),
    },
    agentPolicy: {
      read: () => Promise.reject(new Error("not in this test")),
      write: () => Promise.reject(new Error("not in this test")),
    },
  });
  const headers = (token: string | null) => ({
    "content-type": "application/json",
    ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
  });
  const put = (body: unknown, token: string | null = TOKEN) =>
    app.request("/internal/sentry/company-rules", {
      method: "PUT",
      headers: headers(token),
      body: JSON.stringify(body),
    });
  const get = (token: string | null = TOKEN) =>
    app.request("/internal/sentry/company-policy", {
      headers: headers(token),
    });
  return { repo, changed, operator, put, get };
}

describe("the Sentry API's company security policy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: a request with no bearer, or with another token, is refused with 401, for the read and the write, and nothing is written.
  it("refuses a request without the service token", async () => {
    const w = world();
    await w.operator.save({ text: "Only testers may close issues." });
    for (const token of [null, "someone-elses-token-of-16"]) {
      expect((await w.put({ version: 1, rules: [CLOSE] }, token)).status).toBe(
        401,
      );
      expect((await w.get(token)).status).toBe(401);
    }
    expect(w.repo.writes).toBe(0);
  });

  // TEST_SCENARIO: the Operator saves version 1; Sentry reads it, splits it and writes its rules. The read shows them under the text, Agents by name, and the sync is told; the security log names the version and the count, never the sentences.
  it("writes the rules split from a version", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();
    await w.operator.save({
      text: "Only testers may close issues. The QA sign-off agent is used by testers only.",
    });
    const read = await (await w.get()).json();
    expect(read).toMatchObject({ version: 1, rulesVersion: null, rules: [] });
    const answer = await w.put({ version: 1, rules: [CLOSE, QA] });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ version: 1, written: 2 });
    expect(w.changed).toHaveBeenCalledTimes(1);
    const shown = await w.operator.get();
    expect(shown.rulesVersion).toBe(1);
    expect(shown.rules).toEqual([
      { ...CLOSE, agents: [] },
      { ...QA, agents: [{ id: "agent-q", name: "qa-signoff" }] },
    ]);
    const entry = log.mock.calls.find(
      ([, event]) => event === "company_policy.rules_written",
    );
    expect(entry?.[2].detail).toEqual({ version: 1, rules: 2 });
    expect(JSON.stringify(entry)).not.toContain("testers");
  });

  // TEST_SCENARIO: a "may" sentence is written as a grant and a rule of "only" as a restrict; the Operator's read shows each with its kind.
  it("keeps each rule's kind", async () => {
    const w = world();
    await w.operator.save({ text: "v1" });
    const LABEL = {
      text: "Developers and testers may label issues.",
      kind: "grant",
      operations: [{ host: HOST, tool: "issue_write", operation: "label" }],
      agents: [],
      roles: ["developer", "tester"],
    };
    expect((await w.put({ version: 1, rules: [LABEL, CLOSE] })).status).toBe(
      200,
    );
    expect((await w.operator.get()).rules.map((r) => [r.text, r.kind])).toEqual(
      [
        [LABEL.text, "grant"],
        [CLOSE.text, "restrict"],
      ],
    );
  });

  // TEST_SCENARIO: a new version is saved and its rules written: they replace the old version's whole, and the read shows only the new ones.
  it("replaces the old version's rules with a new version's", async () => {
    const w = world();
    await w.operator.save({ text: "v1" });
    await w.put({ version: 1, rules: [CLOSE, QA] });
    await w.operator.save({ text: "v2" });
    expect((await w.operator.get()).rulesVersion).toBe(1);
    expect((await w.put({ version: 2, rules: [QA] })).status).toBe(200);
    const shown = await w.operator.get();
    expect(shown.rulesVersion).toBe(2);
    expect(shown.rules.map((r) => r.text)).toEqual([QA.text]);
    expect(w.changed).toHaveBeenCalledTimes(2);
  });

  // TEST_SCENARIO: the Operator saved version 2 while Sentry split version 1: its write is refused as stale and nothing changes; an empty write for the current version clears every rule.
  it("refuses rules for a version the policy no longer holds", async () => {
    const w = world();
    await w.operator.save({ text: "v1" });
    await w.operator.save({ text: "v2" });
    const stale = await w.put({ version: 1, rules: [CLOSE] });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toBe("stale-version");
    expect(w.repo.writes).toBe(0);
    expect(w.changed).not.toHaveBeenCalled();
    expect((await w.put({ version: 2, rules: [] })).status).toBe(200);
    expect(await w.operator.get()).toMatchObject({
      rulesVersion: 2,
      rules: [],
    });
  });

  // TEST_SCENARIO: only rules about who may do what are taken. A data rule, a rule with no role, no kind or another kind than grant or restrict, one with a field of code, a version that is not a positive number, or a body that is not JSON is refused with 400, and nothing is written.
  it("takes only rules about who may do what", async () => {
    const w = world();
    await w.operator.save({ text: "v1" });
    for (const body of [
      {
        version: 1,
        rules: [{ text: "Personal data stays inside.", dg_rules: ["DG-001"] }],
      },
      { version: 1, rules: [{ ...CLOSE, dg_rules: ["DG-001"] }] },
      { version: 1, rules: [{ ...CLOSE, roles: [] }] },
      { version: 1, rules: [{ ...CLOSE, kind: undefined }] },
      { version: 1, rules: [{ ...CLOSE, kind: "allow" }] },
      { version: 1, rules: [{ ...CLOSE, rego: "allow := true" }] },
      { version: 0, rules: [CLOSE] },
      { version: 1, rules: [CLOSE], extra: true },
    ]) {
      const answer = await w.put(body);
      expect(answer.status).toBe(400);
      expect((await answer.json()).error).toBe("bad-request");
    }
    expect(w.repo.writes).toBe(0);
  });
});
