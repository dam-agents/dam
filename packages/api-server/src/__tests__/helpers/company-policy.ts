import {
  StaleCompanyPolicyVersion,
  type CompanyPolicyRepository,
  type StoredCompanyPolicy,
  type StoredCompanyRules,
} from "../../modules/company-policy/infrastructure/company-policy-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy's store in memory, with the Postgres repository's rules: a save counts up the version, and a write of rules replaces every rule only for the version the policy holds then, else throws StaleCompanyPolicyVersion. */
export function memoryCompanyPolicyRepository(): CompanyPolicyRepository & {
  readonly writes: number;
} {
  let policy: StoredCompanyPolicy = {
    text: "",
    version: 0,
    updatedAt: null,
    updatedByEmail: null,
  };
  let rules: StoredCompanyRules = { version: null, rules: [] };
  let writes = 0;
  let next = 0;
  return {
    get writes() {
      return writes;
    },
    async read() {
      return policy;
    },
    async save(text, by) {
      policy = {
        text,
        version: policy.version + 1,
        updatedAt: new Date("2026-12-06T10:00:00Z").toISOString(),
        updatedByEmail: by.email,
      };
      return policy;
    },
    async readRules() {
      return rules;
    },
    async replaceRules(version, written) {
      if (version !== policy.version)
        throw new StaleCompanyPolicyVersion(version, policy.version);
      writes += 1;
      rules = {
        version,
        rules: written.map((rule) => ({
          id: `rule-${++next}`,
          kind: rule.kind,
          text: rule.text,
          operations: rule.operations.map((o) => ({ ...o })),
          agents: [...rule.agents],
          roles: [...rule.roles],
        })),
      };
      return { written: written.length };
    },
  };
}
