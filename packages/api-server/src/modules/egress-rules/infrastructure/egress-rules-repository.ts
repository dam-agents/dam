import { and, desc, eq, sql, type Db, type DbTx } from "db";
import { egressRules } from "db";
import {
  canonicalEgressHost,
  PLATFORM_ENVIRONMENTS_SOURCE,
} from "api-server-api";
import type {
  EgressPreset,
  EgressRuleSource,
  RuleVerdict,
} from "api-server-api";
import type { EgressRuleRow } from "../domain/types.js";
import { hostMatchCandidates } from "../domain/host-match.js";
import { rulePortCovers } from "../domain/port-match.js";
import { denyIgnoresPathCase } from "../domain/path-case.js";

export interface EgressRulesRepository {
  findMatch(
    agentId: string,
    host: string,
    port: number,
    tls: boolean,
    method: string,
    path: string,
    only?: "restricted",
    /* UNIT_BOUNDARY_DESCRIPTION: whether a matching row speaks for the request; the first row that does wins, in the lookup's order. */
    rowSpeaks?: (row: EgressRuleRow) => boolean,
  ): Promise<EgressRuleRow | null>;
  listUserRulesForHost(agentId: string, host: string): Promise<EgressRuleRow[]>;
  listConnectionDerivedForAgent(agentId: string): Promise<EgressRuleRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the rules of an Agent's Connections that are kept out: a person removed the rule, or the Agent that granted the Connection did not reach the host. Each is a revoked row that still names its Connection. The platform never writes such a rule again on its own; it deletes the rows it withdraws itself, so every row here is someone's decision. */
  listConnectionKeptOutForAgent(agentId: string): Promise<EgressRuleRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: records that a Connection's rule is kept out of an Agent from the start, as a revoked row, so no later change of the Agent's Connections writes it. */
  insertKeptOut(row: NewEgressRule): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: forgets a rule the platform itself withdraws, such as a Connection's rule once the grant is gone, so its row is never read as a person's removal. */
  forget(id: string): Promise<void>;
  revokePresetRowsForAgent(agentId: string): Promise<void>;
  markPresetUnderConnections(
    agentId: string,
    hosts: readonly string[],
    source: EgressRuleSource,
  ): Promise<void>;
  markSeededConnectionRows(
    hosts: readonly string[],
    source: EgressRuleSource,
  ): Promise<number>;
  getPresetForAgent(agentId: string): Promise<EgressPreset>;
  getById(id: string): Promise<EgressRuleRow | null>;
  getActiveByTuple(
    agentId: string,
    host: string,
    port: number | null,
    method: string,
    pathPattern: string,
  ): Promise<EgressRuleRow | null>;
  insert(row: NewEgressRule): Promise<EgressRuleRow>;
  insertAll(rows: readonly NewEgressRule[]): Promise<void>;
  insertOrPromoteFromPreset(row: NewEgressRule): Promise<EgressRuleRow>;
  updateTakeOwnership(input: TakeOwnershipInput): Promise<EgressRuleRow | null>;
  listForAgent(agentId: string): Promise<EgressRuleRow[]>;
  platformRule(
    agentId: string,
  ): Promise<{ active: EgressRuleRow | null; everHeld: boolean }>;
  restorePresetSource(id: string): Promise<void>;
  revoke(id: string): Promise<void>;
  deleteForAgent(agentId: string): Promise<void>;
  listDistinctAgentIds(): Promise<string[]>;
  listActiveForPromotionScan(): Promise<
    Array<{
      agentId: string;
      host: string;
      method: string;
      pathPattern: string;
      port?: number;
      source: string;
    }>
  >;
}

export interface NewEgressRule {
  id: string;
  agentId: string;
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
  verdict: RuleVerdict;
  decidedBy: string;
  source: EgressRuleSource;
}

interface TakeOwnershipInput {
  id: string;
  method: string;
  pathPattern: string;
  verdict: RuleVerdict;
  decidedBy: string;
  source: Extract<EgressRuleSource, "manual" | "inbox">;
}

type RawRule = {
  id: string;
  agentId: string;
  host: string;
  port: number | null;
  method: string;
  pathPattern: string;
  verdict: string;
  decidedBy: string;
  decidedAt: Date | string;
  status: string;
  source: string;
  presetSource?: string | null;
} & Record<string, unknown>;

function toRow(r: RawRule): EgressRuleRow {
  return {
    id: r.id,
    agentId: r.agentId,
    host: r.host,
    ...(r.port ? { port: r.port } : {}),
    method: r.method,
    pathPattern: r.pathPattern,
    verdict: r.verdict as RuleVerdict,
    decidedBy: r.decidedBy,
    decidedAt:
      r.decidedAt instanceof Date ? r.decidedAt : new Date(r.decidedAt),
    status: r.status as "active" | "revoked",
    source: r.source as EgressRuleSource,
    ...(r.presetSource
      ? { presetSource: r.presetSource as EgressRuleSource }
      : {}),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: a rule's path pattern in the form its LIKE comparison reads: `*` stands for any run of characters, and a `%`, `_` or backslash it also carries stands for itself, so a rule written for `/repos/o/r_name` covers that path and no other.
const likePathPattern = sql`replace(replace(replace(replace(path_pattern, '\\', '\\\\'), '%', '\\%'), '_', '\\_'), '*', '%')`;

export function createEgressRulesRepository(
  db: Db | DbTx,
): EgressRulesRepository {
  return {
    async getById(id) {
      const rows = await db
        .select()
        .from(egressRules)
        .where(eq(egressRules.id, id));
      return rows.length ? toRow(rows[0] as RawRule) : null;
    },

    async getActiveByTuple(agentId, host, port, method, pathPattern) {
      const rows = await db
        .select()
        .from(egressRules)
        .where(
          and(
            eq(egressRules.agentId, agentId),
            eq(egressRules.host, host),
            sql`${egressRules.port} IS NOT DISTINCT FROM ${port}`,
            eq(egressRules.method, method),
            eq(egressRules.pathPattern, pathPattern),
            eq(egressRules.status, "active"),
          ),
        );
      return rows.length ? toRow(rows[0] as RawRule) : null;
    },

    async findMatch(
      agentId,
      requestHost,
      port,
      tls,
      method,
      path,
      only,
      rowSpeaks = () => true,
    ) {
      const host = canonicalEgressHost(requestHost);
      const candidates = sql.join(
        hostMatchCandidates(host).map((h) => sql`${h}`),
        sql`, `,
      );
      const pathMatches = denyIgnoresPathCase(host)
        ? sql`(${path} LIKE ${likePathPattern} OR (verdict = 'deny' AND ${path} ILIKE ${likePathPattern}))`
        : sql`${path} LIKE ${likePathPattern}`;
      const speaks =
        only === "restricted"
          ? sql`AND (verdict = 'deny' OR source LIKE 'connection:%' OR source = ${PLATFORM_ENVIRONMENTS_SOURCE})`
          : sql``;
      const rows = await db.execute<RawRule>(sql`
        SELECT id, agent_id AS "agentId", host, port, method, path_pattern AS "pathPattern",
               verdict, decided_by AS "decidedBy", decided_at AS "decidedAt", status, source
        FROM ${egressRules}
        WHERE agent_id = ${agentId}
          AND lower(host) IN (${candidates})
          AND status = 'active'
          AND (method = ${method} OR method = '*')
          AND ${pathMatches}
          ${speaks}
        ORDER BY
          CASE WHEN lower(host) = ${host} THEN 0 WHEN host = '*' THEN 2 ELSE 1 END,
          CASE WHEN method = '*' THEN 1 ELSE 0 END,
          CASE WHEN path_pattern = '*' THEN 1 ELSE 0 END,
          length(path_pattern) DESC,
          CASE WHEN verdict = 'deny' THEN 0 ELSE 1 END
      `);
      const match = (rows as unknown as RawRule[])
        .map(toRow)
        .find((r) => rulePortCovers(r.port, port, tls) && rowSpeaks(r));
      return match ?? null;
    },

    async listUserRulesForHost(agentId, host) {
      const rows = await db.execute<RawRule>(sql`
        SELECT id, agent_id AS "agentId", host, port, method, path_pattern AS "pathPattern",
               verdict, decided_by AS "decidedBy", decided_at AS "decidedAt", status, source
        FROM ${egressRules}
        WHERE agent_id = ${agentId}
          AND host = ${host}
          AND status = 'active'
          AND source IN ('manual', 'inbox')
      `);
      return (rows as unknown as RawRule[]).map(toRow);
    },

    async listConnectionDerivedForAgent(agentId) {
      const rows = await db.execute<RawRule>(sql`
        SELECT id, agent_id AS "agentId", host, port, method, path_pattern AS "pathPattern",
               verdict, decided_by AS "decidedBy", decided_at AS "decidedAt", status, source,
               preset_source AS "presetSource"
        FROM ${egressRules}
        WHERE agent_id = ${agentId}
          AND status = 'active'
          AND source LIKE 'connection:%'
      `);
      return (rows as unknown as RawRule[]).map(toRow);
    },

    async listConnectionKeptOutForAgent(agentId) {
      const rows = await db.execute<RawRule>(sql`
        SELECT id, agent_id AS "agentId", host, port, method, path_pattern AS "pathPattern",
               verdict, decided_by AS "decidedBy", decided_at AS "decidedAt", status, source
        FROM ${egressRules}
        WHERE agent_id = ${agentId}
          AND status = 'revoked'
          AND source LIKE 'connection:%'
      `);
      return (rows as unknown as RawRule[]).map(toRow);
    },

    async insertKeptOut(row) {
      await db.insert(egressRules).values({
        id: row.id,
        agentId: row.agentId,
        host: row.host,
        port: row.port ?? null,
        method: row.method,
        pathPattern: row.pathPattern,
        verdict: row.verdict,
        decidedBy: row.decidedBy,
        source: row.source,
        status: "revoked",
      });
    },

    async forget(id) {
      await db.delete(egressRules).where(eq(egressRules.id, id));
    },

    async revokePresetRowsForAgent(agentId) {
      await db.execute(sql`
        UPDATE ${egressRules}
        SET preset_source = NULL
        WHERE agent_id = ${agentId}
          AND status = 'active'
          AND preset_source IS NOT NULL
      `);
      await db.execute(sql`
        UPDATE ${egressRules}
        SET status = 'revoked'
        WHERE agent_id = ${agentId}
          AND status = 'active'
          AND source LIKE 'preset:%'
      `);
    },

    async markPresetUnderConnections(agentId, hosts, source) {
      if (hosts.length === 0) return;
      const canonical = sql.join(
        hosts.map((h) => sql`${canonicalEgressHost(h)}`),
        sql`, `,
      );
      await db.execute(sql`
        UPDATE ${egressRules}
        SET preset_source = ${source}
        WHERE agent_id = ${agentId}
          AND status = 'active'
          AND source LIKE 'connection:%'
          AND lower(host) IN (${canonical})
          AND port IS NULL
          AND method = '*'
          AND path_pattern = '*'
      `);
    },

    async markSeededConnectionRows(hosts, source) {
      if (hosts.length === 0) return 0;
      const canonical = sql.join(
        hosts.map((h) => sql`${canonicalEgressHost(h)}`),
        sql`, `,
      );
      const marked = await db.execute<{ id: string }>(sql`
        UPDATE ${egressRules} AS taken
        SET preset_source = ${source}
        WHERE taken.status = 'active'
          AND taken.source LIKE 'connection:%'
          AND taken.preset_source IS NULL
          AND lower(taken.host) IN (${canonical})
          AND taken.port IS NULL
          AND taken.method = '*'
          AND taken.path_pattern = '*'
          AND EXISTS (
            SELECT 1 FROM ${egressRules} AS seeded
            WHERE seeded.agent_id = taken.agent_id
              AND seeded.source = ${source}
              AND seeded.decided_at BETWEEN taken.decided_at - interval '5 seconds'
                                        AND taken.decided_at + interval '5 seconds'
          )
          AND EXISTS (
            SELECT 1 FROM ${egressRules} AS current
            WHERE current.agent_id = taken.agent_id
              AND current.status = 'active'
              AND current.source = ${source}
          )
        RETURNING taken.id
      `);
      return (marked as unknown as Array<unknown>).length;
    },

    async getPresetForAgent(agentId) {
      const rows = await db.execute<{ source: string }>(sql`
        SELECT DISTINCT source
        FROM ${egressRules}
        WHERE agent_id = ${agentId}
          AND status = 'active'
          AND source LIKE 'preset:%'
      `);
      const sources = (rows as unknown as Array<{ source: string }>).map(
        (r) => r.source,
      );
      if (sources.includes("preset:all")) return "all";
      if (sources.includes("preset:trusted")) return "trusted";
      return "none";
    },

    async insert(row) {
      const inserted = await db
        .insert(egressRules)
        .values({
          id: row.id,
          agentId: row.agentId,
          host: row.host,
          port: row.port ?? null,
          method: row.method,
          pathPattern: row.pathPattern,
          verdict: row.verdict,
          decidedBy: row.decidedBy,
          source: row.source,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted.length) return toRow(inserted[0] as RawRule);
      const existing = await this.getActiveByTuple(
        row.agentId,
        row.host,
        row.port ?? null,
        row.method,
        row.pathPattern,
      );
      if (!existing)
        throw new Error(
          "egress-rules: insert returned no row and no match found",
        );
      return existing;
    },

    async insertAll(rows) {
      if (rows.length === 0) return;
      await db
        .insert(egressRules)
        .values(
          rows.map((row) => ({
            id: row.id,
            agentId: row.agentId,
            host: row.host,
            port: row.port ?? null,
            method: row.method,
            pathPattern: row.pathPattern,
            verdict: row.verdict,
            decidedBy: row.decidedBy,
            source: row.source,
          })),
        )
        .onConflictDoNothing();
    },
    async insertOrPromoteFromPreset(row) {
      const inserted = await db
        .insert(egressRules)
        .values({
          id: row.id,
          agentId: row.agentId,
          host: row.host,
          port: row.port ?? null,
          method: row.method,
          pathPattern: row.pathPattern,
          verdict: row.verdict,
          decidedBy: row.decidedBy,
          source: row.source,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted.length) return toRow(inserted[0] as RawRule);
      const promoted = await db.execute<RawRule>(sql`
        UPDATE ${egressRules}
        SET preset_source = CASE WHEN ${row.source} LIKE 'connection:%' THEN source END,
            source = ${row.source}, decided_by = ${row.decidedBy}
        WHERE agent_id = ${row.agentId}
          AND host = ${row.host}
          AND port IS NOT DISTINCT FROM ${row.port ?? null}
          AND method = ${row.method}
          AND path_pattern = ${row.pathPattern}
          AND status = 'active'
          AND source LIKE 'preset:%'
        RETURNING id, agent_id AS "agentId", host, port, method, path_pattern AS "pathPattern",
                  verdict, decided_by AS "decidedBy", decided_at AS "decidedAt", status, source
      `);
      const promotedRows = promoted as unknown as RawRule[];
      if (promotedRows.length) return toRow(promotedRows[0]!);
      const existing = await this.getActiveByTuple(
        row.agentId,
        row.host,
        row.port ?? null,
        row.method,
        row.pathPattern,
      );
      if (!existing)
        throw new Error("egress-rules: insertOrPromoteFromPreset found no row");
      return existing;
    },

    async updateTakeOwnership(input) {
      const updated = await db
        .update(egressRules)
        .set({
          method: input.method,
          pathPattern: input.pathPattern,
          verdict: input.verdict,
          decidedBy: input.decidedBy,
          source: input.source,
          presetSource: null,
        })
        .where(
          and(eq(egressRules.id, input.id), eq(egressRules.status, "active")),
        )
        .returning();
      return updated.length ? toRow(updated[0] as RawRule) : null;
    },

    // UNIT_BOUNDARY_DESCRIPTION: an Agent's platform Environments rule: the active one, if any, and whether it ever held one, which a removed rule's revoked row keeps saying, so the platform never adds back a rule its owner removed.
    async platformRule(agentId) {
      const rows = await db
        .select()
        .from(egressRules)
        .where(
          and(
            eq(egressRules.agentId, agentId),
            eq(egressRules.source, PLATFORM_ENVIRONMENTS_SOURCE),
          ),
        );
      const active = rows.find((r) => r.status === "active");
      return {
        active: active ? toRow(active as RawRule) : null,
        everHeld: rows.length > 0,
      };
    },

    async listForAgent(agentId) {
      const rows = await db
        .select()
        .from(egressRules)
        .where(
          and(
            eq(egressRules.agentId, agentId),
            eq(egressRules.status, "active"),
          ),
        )
        .orderBy(desc(egressRules.decidedAt));
      return rows.map((r) => toRow(r as RawRule));
    },

    async listActiveForPromotionScan() {
      const rows = await db
        .select({
          agentId: egressRules.agentId,
          host: egressRules.host,
          method: egressRules.method,
          pathPattern: egressRules.pathPattern,
          port: egressRules.port,
          source: egressRules.source,
        })
        .from(egressRules)
        .where(eq(egressRules.status, "active"));
      return rows.map((r) => ({
        agentId: r.agentId,
        host: r.host,
        method: r.method,
        pathPattern: r.pathPattern,
        source: r.source,
        ...(r.port != null ? { port: r.port } : {}),
      }));
    },

    async restorePresetSource(id) {
      await db.execute(sql`
        UPDATE ${egressRules}
        SET source = preset_source, preset_source = NULL
        WHERE id = ${id}
          AND status = 'active'
          AND preset_source IS NOT NULL
      `);
    },

    async revoke(id) {
      await db
        .update(egressRules)
        .set({ status: "revoked" })
        .where(eq(egressRules.id, id));
    },

    async deleteForAgent(agentId) {
      await db.delete(egressRules).where(eq(egressRules.agentId, agentId));
    },

    async listDistinctAgentIds() {
      const rows = await db.execute<{ agent_id: string }>(sql`
        SELECT DISTINCT agent_id FROM ${egressRules}
      `);
      return (rows as unknown as Array<{ agent_id: string }>).map(
        (r) => r.agent_id,
      );
    },
  };
}
