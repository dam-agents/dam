import {
  StaleAgentPolicyVersion,
  type AgentPolicyRepository,
  type StoredAgentPolicy,
  type StoredAgentPolicyRules,
} from "../../modules/agent-policy/infrastructure/agent-policy-repository.js";

const NONE: StoredAgentPolicy = {
  text: "",
  version: 0,
  updatedAt: null,
  updatedByEmail: null,
  rulesVersion: null,
};

/* UNIT_BOUNDARY_DESCRIPTION: the policies of Agents in memory, with the Postgres repository's rules: a save counts up that Agent's version from 1, and a write of rules replaces that Agent's rules only for the version its policy holds then, else throws StaleAgentPolicyVersion. */
export function memoryAgentPolicyRepository(): AgentPolicyRepository & {
  readonly writes: number;
} {
  const policies = new Map<string, StoredAgentPolicy>();
  const rules = new Map<string, StoredAgentPolicyRules>();
  let writes = 0;
  let next = 0;
  return {
    get writes() {
      return writes;
    },
    async read(agentId) {
      return policies.get(agentId) ?? NONE;
    },
    async save(agentId, text, by) {
      const before = policies.get(agentId) ?? NONE;
      const saved = {
        text,
        version: before.version + 1,
        updatedAt: new Date("2026-12-08T10:00:00Z").toISOString(),
        updatedByEmail: by.email,
        rulesVersion: before.rulesVersion,
      };
      policies.set(agentId, saved);
      return saved;
    },
    async readRules(agentId) {
      return rules.get(agentId) ?? { version: null, rules: [] };
    },
    async readAllRules() {
      return new Map(rules);
    },
    async replaceRules(agentId, version, written) {
      const current = policies.get(agentId)?.version ?? 0;
      if (version !== current)
        throw new StaleAgentPolicyVersion(agentId, version, current);
      writes += 1;
      rules.set(agentId, {
        version,
        rules: written.map((rule) => ({
          id: `agent-rule-${++next}`,
          kind: rule.kind,
          text: rule.text,
          operations: rule.operations.map((o) => ({ ...o })),
          roles: [...rule.roles],
        })),
      });
      policies.set(agentId, {
        ...policies.get(agentId)!,
        rulesVersion: version,
      });
      return { written: written.length };
    },
    async listAgentIds() {
      return [...policies.keys()];
    },
    async deleteFor(agentId) {
      policies.delete(agentId);
      rules.delete(agentId);
    },
  };
}
