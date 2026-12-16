import type { Db } from "db";
import { createCompanyPolicyRepository } from "./infrastructure/company-policy-repository.js";
import {
  companyPolicyOf,
  createCompanyPolicyAdmin,
  createCompanyRulesReader,
  createCompanyRulesWriter,
} from "./services/company-policy-service.js";

// UNIT_BOUNDARY_DESCRIPTION: the company security policy, wired for the api-server: the Operator's read and save, Sentry's read and its write of the rules split from a version, the rules an Agent's tool access shows, and the rules as the tool-access policy's data reads them.
export function composeCompanyPolicyModule(deps: {
  db: Db;
  agentNames: () => Promise<ReadonlyMap<string, string>>;
  changed: () => Promise<void> | void;
  sentryOn: (agentId: string) => Promise<boolean>;
  mcpHostOf: (agentId: string, connectionId: string) => Promise<string | null>;
}) {
  const repo = createCompanyPolicyRepository(deps.db);
  return {
    forOperator: createCompanyPolicyAdmin({
      repo,
      agentNames: deps.agentNames,
    }),
    read: () => companyPolicyOf({ repo, agentNames: deps.agentNames }),
    rules: createCompanyRulesWriter({ repo, changed: deps.changed }),
    readRules: () => repo.readRules(),
    forAgent: createCompanyRulesReader({
      repo,
      sentryOn: deps.sentryOn,
      mcpHostOf: deps.mcpHostOf,
    }),
  };
}

export type CompanyPolicyModule = ReturnType<typeof composeCompanyPolicyModule>;
