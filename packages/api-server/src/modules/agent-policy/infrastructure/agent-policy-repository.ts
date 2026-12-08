import { agentPolicies, agentPolicyRules, asc, type Db, eq, sql } from "db";
import type {
  AgentPolicyRuleInput,
  CompanyRuleOperation,
  PolicyRuleKind,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: an Agent's policy as stored: its text and version, and who saved it when; version 0 and no text before any save. `rulesVersion` is the version whose rules are stored, or null before Sentry wrote any. */
export interface StoredAgentPolicy {
  readonly text: string;
  readonly version: number;
  readonly updatedAt: string | null;
  readonly updatedByEmail: string | null;
  readonly rulesVersion: number | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: one rule of an Agent's policy as stored, in the order Sentry wrote it. */
export interface StoredAgentPolicyRule {
  readonly id: string;
  readonly kind: PolicyRuleKind;
  readonly text: string;
  readonly operations: readonly CompanyRuleOperation[];
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent's policy rules as stored, of one version; version null before any write. */
export interface StoredAgentPolicyRules {
  readonly version: number | null;
  readonly rules: readonly StoredAgentPolicyRule[];
}

/* UNIT_BOUNDARY_DESCRIPTION: a write of an Agent's policy rules for a version its policy no longer holds, since the owner saved a newer one meanwhile, or never held. */
export class StaleAgentPolicyVersion extends Error {
  constructor(
    readonly agentId: string,
    readonly written: number,
    readonly current: number,
  ) {
    super(
      `the rules are for version ${written} of the policy of agent ${agentId}, which is at version ${current}`,
    );
    this.name = "StaleAgentPolicyVersion";
  }
}

export interface AgentPolicyRepository {
  read(agentId: string): Promise<StoredAgentPolicy>;
  save(
    agentId: string,
    text: string,
    by: { sub: string; email: string | null },
  ): Promise<StoredAgentPolicy>;
  readRules(agentId: string): Promise<StoredAgentPolicyRules>;
  /* UNIT_BOUNDARY_DESCRIPTION: every Agent's policy rules, by Agent, for the tool-access policy's data. */
  readAllRules(): Promise<ReadonlyMap<string, StoredAgentPolicyRules>>;
  replaceRules(
    agentId: string,
    version: number,
    rules: readonly AgentPolicyRuleInput[],
  ): Promise<{ written: number }>;
  listAgentIds(): Promise<string[]>;
  deleteFor(agentId: string): Promise<void>;
}

const NONE: StoredAgentPolicy = {
  text: "",
  version: 0,
  updatedAt: null,
  updatedByEmail: null,
  rulesVersion: null,
};

const toRule = (
  row: typeof agentPolicyRules.$inferSelect,
): StoredAgentPolicyRule => ({
  id: row.id,
  kind: row.kind,
  text: row.text,
  operations: row.operations as CompanyRuleOperation[],
  roles: row.roles,
});

// UNIT_BOUNDARY_DESCRIPTION: the policies of Agents and their rules in Postgres. A save writes the text and counts up the version in one upsert, so two saves at once give two versions and the later text wins whole; before any save an Agent's policy is empty at version 0. A write of rules replaces every stored rule of that Agent in one transaction, after locking its policy's row, so it only lands for the version the policy holds then, and a reader never sees two versions' rules mixed. Deleting an Agent's policy deletes its rules with it.
export function createAgentPolicyRepository(db: Db): AgentPolicyRepository {
  const toPolicy = (
    row: typeof agentPolicies.$inferSelect,
  ): StoredAgentPolicy => ({
    text: row.text,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    updatedByEmail: row.updatedByEmail,
    rulesVersion: row.rulesVersion,
  });
  return {
    async read(agentId) {
      const [row] = await db
        .select()
        .from(agentPolicies)
        .where(eq(agentPolicies.agentId, agentId))
        .limit(1);
      return row ? toPolicy(row) : NONE;
    },
    async save(agentId, text, by) {
      const [row] = await db
        .insert(agentPolicies)
        .values({
          agentId,
          text,
          version: 1,
          updatedBy: by.sub,
          updatedByEmail: by.email,
        })
        .onConflictDoUpdate({
          target: agentPolicies.agentId,
          set: {
            text,
            version: sql`${agentPolicies.version} + 1`,
            updatedAt: sql`now()`,
            updatedBy: by.sub,
            updatedByEmail: by.email,
          },
        })
        .returning();
      return toPolicy(row!);
    },
    async readRules(agentId) {
      const { rows, policy } = await db.transaction(async (tx) => ({
        rows: await tx
          .select()
          .from(agentPolicyRules)
          .where(eq(agentPolicyRules.agentId, agentId))
          .orderBy(asc(agentPolicyRules.position)),
        policy: (
          await tx
            .select({ rulesVersion: agentPolicies.rulesVersion })
            .from(agentPolicies)
            .where(eq(agentPolicies.agentId, agentId))
            .limit(1)
        )[0],
      }));
      return {
        version: policy?.rulesVersion ?? null,
        rules: rows.map(toRule),
      };
    },
    async readAllRules() {
      const { rows, policies } = await db.transaction(async (tx) => ({
        rows: await tx
          .select()
          .from(agentPolicyRules)
          .orderBy(
            asc(agentPolicyRules.agentId),
            asc(agentPolicyRules.position),
          ),
        policies: await tx
          .select({
            agentId: agentPolicies.agentId,
            rulesVersion: agentPolicies.rulesVersion,
          })
          .from(agentPolicies),
      }));
      const byAgent = new Map<
        string,
        { version: number | null; rules: StoredAgentPolicyRule[] }
      >();
      for (const policy of policies)
        if (policy.rulesVersion !== null)
          byAgent.set(policy.agentId, {
            version: policy.rulesVersion,
            rules: [],
          });
      for (const row of rows) byAgent.get(row.agentId)?.rules.push(toRule(row));
      return byAgent;
    },
    async replaceRules(agentId, version, rules) {
      return db.transaction(async (tx) => {
        const [policy] = await tx
          .select({ version: agentPolicies.version })
          .from(agentPolicies)
          .where(eq(agentPolicies.agentId, agentId))
          .for("update");
        const current = policy?.version ?? 0;
        if (current !== version)
          throw new StaleAgentPolicyVersion(agentId, version, current);
        await tx
          .delete(agentPolicyRules)
          .where(eq(agentPolicyRules.agentId, agentId));
        if (rules.length > 0)
          await tx.insert(agentPolicyRules).values(
            rules.map((rule, position) => ({
              agentId,
              policyVersion: version,
              position,
              kind: rule.kind,
              text: rule.text,
              operations: rule.operations,
              roles: [...rule.roles],
            })),
          );
        await tx
          .update(agentPolicies)
          .set({ rulesVersion: version })
          .where(eq(agentPolicies.agentId, agentId));
        return { written: rules.length };
      });
    },
    async listAgentIds() {
      return (
        await db.select({ agentId: agentPolicies.agentId }).from(agentPolicies)
      ).map((row) => row.agentId);
    },
    async deleteFor(agentId) {
      await db.delete(agentPolicies).where(eq(agentPolicies.agentId, agentId));
    },
  };
}
