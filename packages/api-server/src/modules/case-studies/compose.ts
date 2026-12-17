import { Hono } from "hono";
import type { Db } from "db";
import type { CaseStudiesService, CaseStudyAgentService } from "api-server-api";
import type { ApiVariables } from "../../core/http-context.js";
import { createCaseStudiesRepository } from "./infrastructure/case-studies-repository.js";
import { createCaseStudiesService } from "./services/case-studies-service.js";
import { createCaseStudyInspection } from "./services/inspection-service.js";
import { createCaseStudyRetentionSweeper } from "./services/retention-sweeper.js";
import { createCaseStudySubmissions } from "./services/submissions-service.js";
import { createCaseStudiesRoutes } from "./routes.js";
import { createCaseStudyAgent } from "./services/agent-service.js";
import type { CaseStudyRetentionSweeper } from "./services/retention-sweeper.js";

type AppEnv = { Variables: ApiVariables };

export interface CaseStudiesModule {
  sweeper: CaseStudyRetentionSweeper;
  mount(app: Hono<AppEnv>): void;
}

export function composeCaseStudiesModule(deps: {
  db: Db;
  inspectorRole: string;
  retentionDays: number;
  graceDays: number;
}): CaseStudiesModule {
  const repo = createCaseStudiesRepository(deps.db);
  const inspection = createCaseStudyInspection({ repo });
  const sweeper = createCaseStudyRetentionSweeper({
    repo,
    retentionDays: deps.retentionDays,
    graceDays: deps.graceDays,
    now: () => new Date(),
  });
  const routes: Hono<AppEnv> = deps.inspectorRole
    ? createCaseStudiesRoutes({ inspection, inspectorRole: deps.inspectorRole })
    : new Hono();

  return {
    sweeper,
    mount(app) {
      app.route("/", routes);
    },
  };
}

export function composeCaseStudiesForOwner(deps: {
  db: Db;
  owner: string;
  listOwnedAgentIds: () => Promise<string[]>;
  readArtifactText: (artifactId: string) => Promise<string | null>;
  carriesInspectorRole: (sub: string) => Promise<boolean>;
  agentImage: (agentId: string) => Promise<string | null>;
  isRestrictedAgent: (agentId: string) => Promise<boolean>;
}): { caseStudies: CaseStudiesService; caseStudyAgent: CaseStudyAgentService } {
  const repo = createCaseStudiesRepository(deps.db);
  return {
    caseStudies: createCaseStudiesService({
      repo,
      owner: deps.owner,
      listOwnedAgentIds: deps.listOwnedAgentIds,
      readArtifactText: deps.readArtifactText,
    }),
    caseStudyAgent: createCaseStudyAgent({
      owner: deps.owner,
      submissions: createCaseStudySubmissions({ repo, now: () => new Date() }),
      inspection: createCaseStudyInspection({ repo }),
      carriesInspectorRole: deps.carriesInspectorRole,
      agentImage: deps.agentImage,
      isRestrictedAgent: deps.isRestrictedAgent,
      readArtifactText: deps.readArtifactText,
    }),
  };
}
