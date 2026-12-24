import { randomUUID } from "node:crypto";
import { sql, type Db } from "db";
import {
  CHILD_INHERITED_SOURCE,
  type EgressRulesService,
} from "api-server-api";
import { hostCopy } from "./domain/host-copy.js";
import type { EgressRuleRow } from "./domain/types.js";
import { createEgressRulesRepository } from "./infrastructure/egress-rules-repository.js";
import { insideHostFor } from "api-server-api";
import { rulePortCovers } from "./domain/port-match.js";
import {
  createEgressRulesService,
  type CreateEgressRulesServiceDeps,
} from "./services/egress-rules-service.js";
import {
  createPresetSeeder,
  markTrustedRowsTakenOver,
} from "./services/preset-seeder.js";
import { createKitRulesSeeder } from "./services/kit-rules-seeder.js";
import {
  createConnectionRulesSync,
  type ConnectionRulesSync,
} from "./services/connection-rules-sync.js";
import { createApprovedRuleWriter } from "./services/approved-rule-writer.js";
import { reachesPastAgent } from "./domain/agent-reach.js";
import { createAgentL7HostsPort } from "./infrastructure/k8s-agent-l7-hosts-port.js";
import type { AgentL7HostsPort } from "./infrastructure/k8s-agent-l7-hosts-port.js";
import { reconcileL7Promotions } from "./services/l7-promotion-reconcile.js";
import type { K8sClient } from "../agents/infrastructure/k8s.js";
import { AGENTS_PLURAL } from "../agents/infrastructure/labels.js";

export function composeEgressRulesModule(
  deps: Omit<CreateEgressRulesServiceDeps, "repo" | "copyHost"> & { db: Db },
): {
  service: EgressRulesService;
} {
  const { db, ...serviceDeps } = deps;
  return {
    service: createEgressRulesService({
      ...serviceDeps,
      repo: createEgressRulesRepository(db),
      copyHost: createHostCopyAdapter(db),
    }),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a parent's copy of its rules for one host onto its sub-agent, in one transaction that holds the sub-agent's copy lock. Both Agents' rules are read inside it, so the copy is decided on what it writes against. Each rule is written as copied from the parent. A rule the store answers with the other verdict, because one was written meanwhile, rolls the whole copy back, so a copy never lands without its denies. */
export function createHostCopyAdapter(
  db: Db,
): CreateEgressRulesServiceDeps["copyHost"] {
  return ({ parentId, agentId, host, decidedBy }) =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(pg_catalog.hashtext(${`egress-copy:${agentId}`}))`,
      );
      const repo = createEgressRulesRepository(tx);
      const copy = hostCopy(
        host,
        await repo.listForAgent(parentId),
        await repo.listForAgent(agentId),
      );
      if (!copy.ok) return { copy, written: [] };
      const written: EgressRuleRow[] = [];
      for (const rule of copy.rules) {
        const row = await repo.insert({
          id: randomUUID(),
          agentId,
          ...rule,
          decidedBy,
          source: CHILD_INHERITED_SOURCE,
        });
        if (row.verdict !== rule.verdict)
          throw new Error(
            `a rule for ${row.host} changed while it was copied; nothing was copied`,
          );
        written.push(row);
      }
      return { copy, written };
    });
}

// UNIT_BOUNDARY_DESCRIPTION: what the gate's rule lookup reads for a Restricted Agent: whether an Agent is one, the install's hosts inside the organization, and which hosts each Connection the Agent holds opens there.
export interface RestrictedEgress {
  isRestricted(agentId: string): Promise<boolean>;
  insideHosts: readonly string[];
  connectionOpens(
    agentId: string,
  ): Promise<(connectionId: string, host: string) => boolean>;
}

const CONNECTION_SOURCE_PREFIX = "connection:";

// UNIT_BOUNDARY_DESCRIPTION: the rule that speaks for a request, as the egress gate reads it. For a Restricted Agent no stored allowance speaks but the ones its Connections and the platform give: a deny rule refuses, a Connection's rule allows its host only where the Connection opens it for a Restricted Agent, the platform's rule allows the Agent's own Environments, a host inside the organization is allowed on its default port, and every other host is answered as outside, whatever allow rule is stored. So an allowance that reached the store by any path opens nothing on a Restricted Agent.
export function createEgressRuleMatchAdapter(
  db: Db,
  restricted?: RestrictedEgress,
) {
  const repo = createEgressRulesRepository(db);
  const shown = (row: {
    host: string;
    port?: number | null | undefined;
    method: string;
    pathPattern: string;
  }) => ({
    host: row.host,
    ...(row.port ? { port: row.port } : {}),
    method: row.method,
    pathPattern: row.pathPattern,
  });
  return {
    async match(
      agentId: string,
      host: string,
      port: number,
      tls: boolean,
      method: string,
      path: string,
    ) {
      if (!restricted || !(await restricted.isRestricted(agentId))) {
        const row = await repo.findMatch(
          agentId,
          host,
          port,
          tls,
          method,
          path,
        );
        return row ? { verdict: row.verdict, rule: shown(row) } : null;
      }
      const lookup = (rowSpeaks?: (rule: EgressRuleRow) => boolean) =>
        repo.findMatch(
          agentId,
          host,
          port,
          tls,
          method,
          path,
          "restricted",
          rowSpeaks,
        );
      const fromConnection = (rule: EgressRuleRow) =>
        rule.verdict === "allow" &&
        rule.source.startsWith(CONNECTION_SOURCE_PREFIX);
      /* UNIT_BOUNDARY_DESCRIPTION: the Agent's Connections are read only when a Connection's rule would allow the request, so a request no Connection's rule speaks for costs no more than before. */
      let row = await lookup();
      if (row && fromConnection(row)) {
        const opens = await restricted.connectionOpens(agentId);
        row = await lookup(
          (rule) =>
            !fromConnection(rule) ||
            opens(
              rule.source.slice(CONNECTION_SOURCE_PREFIX.length),
              rule.host,
            ),
        );
      }
      if (row) return { verdict: row.verdict, rule: shown(row) };
      const any = { method: "*", pathPattern: "*" };
      const inside = insideHostFor(restricted.insideHosts, host);
      return inside !== null && rulePortCovers(undefined, port, tls)
        ? { verdict: "allow" as const, rule: { host: inside, ...any } }
        : {
            verdict: "deny" as const,
            rule: { host, ...any },
            outside: true as const,
          };
    },
  };
}

export function createPromotionRulesReader(db: Db) {
  const repo = createEgressRulesRepository(db);
  return async (agentId: string) =>
    (await repo.listForAgent(agentId)).map((row) => ({
      id: row.id,
      host: row.host,
      ...(row.port ? { port: row.port } : {}),
      method: row.method,
      pathPattern: row.pathPattern,
      source: row.source,
    }));
}

export function createEgressRuleWriterAdapter(
  db: Db,
  l7Hosts: AgentL7HostsPort,
) {
  return createApprovedRuleWriter({
    repo: createEgressRulesRepository(db),
    inTransaction: (write) =>
      db.transaction((tx) => write(createEgressRulesRepository(tx))),
    l7Hosts,
  });
}

export function createKitRulesSeederAdapter(db: Db, l7Hosts: AgentL7HostsPort) {
  return createKitRulesSeeder({
    repo: createEgressRulesRepository(db),
    l7Hosts,
  });
}

export function createPresetSeederAdapter(
  db: Db,
  trustedHosts: readonly string[],
) {
  const repo = createEgressRulesRepository(db);
  return createPresetSeeder({ repo, trustedHosts });
}

export function markTrustedRowsTakenOverAdapter(
  db: Db,
  trustedHosts: readonly string[],
): Promise<number> {
  return markTrustedRowsTakenOver({
    repo: createEgressRulesRepository(db),
    trustedHosts,
  });
}

export interface AgentL7Source {
  listAgentL7State: () => Promise<
    Array<{ agentId: string; current: string[] }>
  >;
  l7Hosts: AgentL7HostsPort;
}

export function createK8sAgentL7Source(k8sClient: K8sClient): AgentL7Source {
  return {
    l7Hosts: createAgentL7HostsPort(k8sClient),
    listAgentL7State: async () => {
      const agents = await k8sClient.listCustomObjects(AGENTS_PLURAL);
      return agents.flatMap((a) => {
        const id = a.metadata?.name;
        if (!id) return [];
        const spec = (a.spec ?? {}) as { l7Hosts?: string[] };
        return [{ agentId: id, current: spec.l7Hosts ?? [] }];
      });
    },
  };
}

export function createL7PromotionReconcile(
  db: Db,
  source: AgentL7Source,
  log: (message: string) => void,
): () => Promise<{ scanned: number; drifted: number; failed: number }> {
  const repo = createEgressRulesRepository(db);
  return () =>
    reconcileL7Promotions({
      repo,
      listAgentL7State: source.listAgentL7State,
      l7Hosts: source.l7Hosts,
      log,
    });
}

export { createAgentL7HostsPort };

/* UNIT_BOUNDARY_DESCRIPTION: one sync of an Agent's Connection rules is one transaction, so a sync that fails writes nothing: no rule, and no record that a rule is kept out. */
export function createConnectionRulesSyncAdapter(db: Db): ConnectionRulesSync {
  return {
    syncForAgent: (input) =>
      db.transaction((tx) =>
        createConnectionRulesSync({
          repo: createEgressRulesRepository(tx),
        }).syncForAgent(input),
      ),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether one Agent's own network rules, as they are at this moment, let through every request an allow rule would. A grant to a sub-agent asks it for each host: a rule the granting principal does not fully reach is not granted. An allow for a wildcard host is never reached, because the check reads one named host at a time; a person grants those. */
export function composeBoundaryReach(
  db: Db,
): (agentId: string) => Promise<(allow: ReachAsked) => boolean> {
  const repo = createEgressRulesRepository(db);
  return async (agentId) => {
    const rules = await repo.listForAgent(agentId);
    return (allow) =>
      !allow.host.trim().startsWith("*") && !reachesPastAgent(allow, rules);
  };
}

interface ReachAsked {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
}

export function createEgressRulesCleanupHook(
  db: Db,
): (agentId: string) => Promise<void> {
  const repo = createEgressRulesRepository(db);
  return (agentId) => repo.deleteForAgent(agentId);
}

export function listEgressRuleAgentIds(db: Db): Promise<string[]> {
  return createEgressRulesRepository(db).listDistinctAgentIds();
}
