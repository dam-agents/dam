import type {
  CompanyPolicy,
  CompanyPolicyService,
  CompanyRuleInput,
  CompanyRulesReader,
} from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import type { CompanyPolicyRepository } from "../infrastructure/company-policy-repository.js";

export type CompanyPolicyForOperator = (operator: {
  sub: string;
  email: string | null;
}) => CompanyPolicyService;

/* UNIT_BOUNDARY_DESCRIPTION: the policy and its rules as the Operator page shows them, each Agent a rule covers with its name, or null for an Agent the install no longer holds. */
export async function companyPolicyOf(deps: {
  repo: CompanyPolicyRepository;
  agentNames: () => Promise<ReadonlyMap<string, string>>;
}): Promise<CompanyPolicy> {
  const [policy, rules] = await Promise.all([
    deps.repo.read(),
    deps.repo.readRules(),
  ]);
  const names = rules.rules.some((rule) => rule.agents.length > 0)
    ? await deps.agentNames()
    : new Map<string, string>();
  return {
    ...policy,
    rulesVersion: rules.version,
    rules: rules.rules.map((rule) => ({
      text: rule.text,
      kind: rule.kind,
      operations: [...rule.operations],
      agents: rule.agents.map((id) => ({ id, name: names.get(id) ?? null })),
      roles: [...rule.roles],
    })),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: an Operator's read and save of the company security policy. A save logs who saved which version and how long the text is, never the text; Sentry picks the new version up and splits it, with no Agent or gateway restart.
export function createCompanyPolicyAdmin(deps: {
  repo: CompanyPolicyRepository;
  agentNames: () => Promise<ReadonlyMap<string, string>>;
}): CompanyPolicyForOperator {
  return (operator) => ({
    get: () => companyPolicyOf(deps),
    async save({ text }) {
      const saved = await deps.repo.save(text, operator);
      securityLog("info", "company_policy.saved", {
        category: "resource",
        actor: operator.sub,
        actorKind: "user",
        surface: "ui",
        target: "company-security-policy",
        result: "success",
        detail: { version: saved.version, chars: text.length },
      });
      return companyPolicyOf(deps);
    },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: Sentry's write of the rules it split from one version of the policy: it replaces every stored rule, tells the tool-access policy's sync so the next decision follows them, and logs the version and how many rules, never their words. A write for a version other than the one the policy holds throws StaleCompanyPolicyVersion.
export function createCompanyRulesWriter(deps: {
  repo: CompanyPolicyRepository;
  changed: () => Promise<void> | void;
}): {
  write(
    version: number,
    rules: readonly CompanyRuleInput[],
  ): Promise<{ version: number; written: number }>;
} {
  return {
    async write(version, rules) {
      const { written } = await deps.repo.replaceRules(version, rules);
      await deps.changed();
      securityLog("info", "company_policy.rules_written", {
        category: "resource",
        actor: "sentry",
        actorKind: "system",
        surface: "other",
        target: "company-security-policy",
        result: "success",
        detail: { version, rules: written },
      });
      return { version, written };
    },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the company rules that decide one Agent's calls on one of its MCP Connections, as its tool access shows them, read-only. An Agent with Sentry off, or a Connection that is not one of its MCP Connections, gets none. A rule covers the Agent when it names no Agent or names this one; one that names no operation covers every call of the Agent, and one that names a tool or an operation of it on the Connection's MCP server shows under that tool or operation.
export function createCompanyRulesReader(deps: {
  repo: CompanyPolicyRepository;
  sentryOn: (agentId: string) => Promise<boolean>;
  mcpHostOf: (agentId: string, connectionId: string) => Promise<string | null>;
}): CompanyRulesReader {
  return {
    async forAgent({ agentId, connectionId }) {
      const [stored, on, host] = await Promise.all([
        deps.repo.readRules(),
        deps.sentryOn(agentId),
        deps.mcpHostOf(agentId, connectionId),
      ]);
      const none = { version: stored.version, agentWide: [], tools: [] };
      if (!on || host === null) return none;
      const covering = stored.rules.filter(
        (rule) => rule.agents.length === 0 || rule.agents.includes(agentId),
      );
      return {
        version: stored.version,
        agentWide: covering
          .filter((rule) => rule.operations.length === 0)
          .map((rule) => ({
            text: rule.text,
            kind: rule.kind,
            roles: [...rule.roles],
          })),
        tools: covering.flatMap((rule) =>
          rule.operations
            .filter((o) => o.host.toLowerCase() === host.toLowerCase())
            .map((o) => ({
              tool: o.tool,
              operation: o.operation,
              text: rule.text,
              kind: rule.kind,
              roles: [...rule.roles],
            })),
        ),
      };
    },
  };
}
