import { readFileSync } from "node:fs";
import { createDb } from "db";

import { configureLogger, getLogger } from "./core/logger.js";
import { createXactLock } from "./core/xact-lock.js";
import { backfillGitHubHosts } from "./github-hosts-backfill.js";
import {
  createApi,
  createK8sClient,
} from "./modules/agents/infrastructure/k8s.js";
import { buildCatalog } from "./modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "./modules/connections/domain/connection-template.js";
import { createConnectionsRepository } from "./modules/connections/infrastructure/connections-repository.js";
import { createContributionFanOut } from "./modules/connections/services/contribution-fanout.js";
import { createConnectionRulesSyncAdapter } from "./modules/egress-rules/compose.js";
import { createOutboxRepo } from "./modules/runtime-delivery/infrastructure/outbox-repo.js";
import { createKubernetesSecretStore } from "./modules/secret-store/index.js";

const usage = `usage: github-hosts-cli [--dry-run]

Adds the GitHub host injections a github.com Connection made before this
release lacks (uploads.github.com, for gh --attach) to its row and its Secret,
and delivers to the Agents that hold it. --dry-run lists what it would change
and writes nothing. A rerun is a no-op.`;

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
};

const expandEnvRefs = (value: string): string =>
  value.replace(/\$\(([A-Z0-9_]+)\)/gu, (_, name: string) => {
    const resolved = process.env[name];
    if (resolved === undefined || resolved === "")
      throw new Error(
        `the connection string names $(${name}), which the environment does not carry`,
      );
    return resolved;
  });

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--dry-run")) {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
    return;
  }
  const dryRun = args.includes("--dry-run");
  const databaseUrl = env("DATABASE_URL");
  if (!databaseUrl) throw new Error("DATABASE_URL must be set");
  const caPath = env("DATABASE_CA_CERT_PATH");
  configureLogger({
    level: (env("LOG_LEVEL") ?? "info") as "error" | "warn" | "info" | "debug",
    base: { command: "github-hosts-backfill" },
  });
  const { db, sql } = createDb(expandEnvRefs(databaseUrl), {
    tls: caPath ? { ca: readFileSync(caPath, "utf8") } : undefined,
  });
  try {
    const namespace = env("NAMESPACE") ?? "platform-agents";
    const { api } = createApi(namespace);
    const outbox = createOutboxRepo(db);
    const rulesSync = createConnectionRulesSyncAdapter(db);
    const done = await backfillGitHubHosts({
      templates: createConnectionTemplateRegistry(buildCatalog()),
      repo: createConnectionsRepository(db),
      secretStore: createKubernetesSecretStore({
        k8s: createK8sClient(api, namespace),
      }),
      connectionLock: createXactLock(db),
      fanOut: createContributionFanOut({
        port: {
          setConnectionGrants: async () => {},
          syncEgressHosts: (input) => rulesSync.syncForAgent(input),
        },
        runtimeMutator: {
          bump: (agentId) => outbox.bumpVersion(agentId),
          supersede: async () => {},
          enqueueAfterCommit: async () => {},
        },
      }),
      dryRun,
    });
    for (const c of done) {
      getLogger().info(
        {
          connection: c.id,
          owner: c.owner,
          templateId: c.templateId,
          hosts: c.hosts,
          secret: c.secret,
          agents: c.agents.length,
          dryRun,
        },
        dryRun ? "github-hosts: would add hosts" : "github-hosts: hosts added",
      );
    }
    process.stderr.write(
      `${dryRun ? "would change" : "changed"} ${done.length} connection(s); ${
        dryRun
          ? "nothing was written."
          : "agents are delivered again by the outbox sweep within a minute. A rerun is a no-op."
      }\n`,
    );
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
};

await main();
