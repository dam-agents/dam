import { randomUUID } from "node:crypto";
import type { EgressRulesRepository } from "../infrastructure/egress-rules-repository.js";
import { userRuleKeepsOut } from "../domain/connection-rule-yield.js";

export interface ConnectionRulesSync {
  syncForAgent(input: {
    agentId: string;
    decidedBy: string;
    grants: Map<string, { hosts: readonly EgressHostRule[] }>;
    ownedSourceIds: ReadonlySet<string>;
    keepOut?: KeepOut;
  }): Promise<void>;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a Connection's rule must stay out of the Agent from the start: the caller that grants the Connection says so for a host its granting principal does not reach. The rule is then recorded as kept out, and no later sync writes it. */
export type KeepOut = (
  connectionId: string,
  allow: { host: string; port?: number; method: string; pathPattern: string },
) => boolean;

interface EgressHostRule {
  host: string;
  port?: number;
  pathPattern?: string;
}

const SOURCE_PREFIX = "connection:";

function tripleKey(connId: string, host: string, pathPattern: string): string {
  return `${connId} ${host} ${pathPattern}`;
}

function normalizePath(p: string | undefined | null): string {
  return p && p.length > 0 ? p : "*";
}

const tripleOf = (row: {
  source: string;
  host: string;
  pathPattern: string;
}): string | null =>
  row.source.startsWith(SOURCE_PREFIX)
    ? tripleKey(
        row.source.slice(SOURCE_PREFIX.length),
        row.host,
        normalizePath(row.pathPattern),
      )
    : null;

/* UNIT_BOUNDARY_DESCRIPTION: keeps an Agent's network rules in step with the Connections it holds: a rule for each host of each Connection, and none for a Connection it no longer holds. It never writes a rule that is kept out: one a person removed from this Agent, or one the principal that granted the Connection did not reach. Such a rule comes back only when a person adds it. A rule it withdraws itself is forgotten, so only a decision leaves a kept-out row behind. */
export function createConnectionRulesSync(deps: {
  repo: EgressRulesRepository;
}): ConnectionRulesSync {
  return {
    async syncForAgent({
      agentId,
      decidedBy,
      grants,
      ownedSourceIds,
      keepOut,
    }) {
      const current = await deps.repo.listConnectionDerivedForAgent(agentId);
      const currentByTriple = new Map<string, (typeof current)[number]>();
      for (const row of current) {
        const triple = tripleOf(row);
        if (triple) currentByTriple.set(triple, row);
      }
      const keptOut = new Set(
        (await deps.repo.listConnectionKeptOutForAgent(agentId)).flatMap(
          (row) => tripleOf(row) ?? [],
        ),
      );

      const desiredTriples = new Set<string>();
      for (const [connId, { hosts }] of grants) {
        for (const rule of hosts) {
          desiredTriples.add(
            tripleKey(connId, rule.host, normalizePath(rule.pathPattern)),
          );
        }
      }

      for (const [triple, row] of currentByTriple) {
        if (desiredTriples.has(triple)) continue;
        const connId = row.source.slice(SOURCE_PREFIX.length);
        if (!ownedSourceIds.has(connId)) continue;
        if (row.presetSource) await deps.repo.restorePresetSource(row.id);
        else await deps.repo.forget(row.id);
      }

      for (const [connId, { hosts }] of grants) {
        const source = `${SOURCE_PREFIX}${connId}` as const;
        for (const rule of hosts) {
          const pathPattern = normalizePath(rule.pathPattern);
          const triple = tripleKey(connId, rule.host, pathPattern);
          if (currentByTriple.has(triple) || keptOut.has(triple)) continue;
          const allow = {
            host: rule.host,
            ...(rule.port ? { port: rule.port } : {}),
            method: "*",
            pathPattern,
          };
          if (keepOut?.(connId, allow)) {
            await deps.repo.insertKeptOut({
              id: randomUUID(),
              agentId,
              ...allow,
              verdict: "allow",
              decidedBy,
              source,
            });
            keptOut.add(triple);
            continue;
          }
          const userRules = await deps.repo.listUserRulesForHost(
            agentId,
            rule.host,
          );
          if (userRules.some((own) => userRuleKeepsOut(allow, own))) continue;
          await deps.repo.insertOrPromoteFromPreset({
            id: randomUUID(),
            agentId,
            ...allow,
            verdict: "allow",
            decidedBy,
            source,
          });
        }
      }
    },
  };
}
