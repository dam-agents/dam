import { asc, companyRules, companySecurityPolicy, type Db, sql } from "db";
import type {
  CompanyRuleInput,
  CompanyRuleOperation,
  PolicyRuleKind,
} from "api-server-api";

const ROW_ID = "company";

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy as stored: its text and version, and who saved it when; version 0 and no text before any save. */
export interface StoredCompanyPolicy {
  readonly text: string;
  readonly version: number;
  readonly updatedAt: string | null;
  readonly updatedByEmail: string | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the company rules as stored, of one policy version, in the order Sentry wrote them; version null before any write. */
export interface StoredCompanyRules {
  readonly version: number | null;
  readonly rules: readonly {
    readonly id: string;
    readonly kind: PolicyRuleKind;
    readonly text: string;
    readonly operations: readonly CompanyRuleOperation[];
    readonly agents: readonly string[];
    readonly roles: readonly string[];
  }[];
}

/* UNIT_BOUNDARY_DESCRIPTION: a write of company rules for a version the policy no longer holds, since an Operator saved a newer one meanwhile, or never held. */
export class StaleCompanyPolicyVersion extends Error {
  constructor(
    readonly written: number,
    readonly current: number,
  ) {
    super(
      `the rules are for version ${written} of the company security policy, which is at version ${current}`,
    );
    this.name = "StaleCompanyPolicyVersion";
  }
}

export interface CompanyPolicyRepository {
  read(): Promise<StoredCompanyPolicy>;
  save(
    text: string,
    by: { sub: string; email: string | null },
  ): Promise<StoredCompanyPolicy>;
  readRules(): Promise<StoredCompanyRules>;
  replaceRules(
    version: number,
    rules: readonly CompanyRuleInput[],
  ): Promise<{ written: number }>;
}

const NONE: StoredCompanyPolicy = {
  text: "",
  version: 0,
  updatedAt: null,
  updatedByEmail: null,
};

// UNIT_BOUNDARY_DESCRIPTION: the company security policy and its rules in Postgres. A save writes the text and counts up the version in one upsert, so two saves at once give two versions and the later text wins whole; before any save the policy is empty at version 0. A write of rules replaces every stored rule in one transaction, after locking the policy's row, so it only lands for the version the policy holds then, and a reader never sees two versions' rules mixed.
export function createCompanyPolicyRepository(db: Db): CompanyPolicyRepository {
  const toPolicy = (
    row: typeof companySecurityPolicy.$inferSelect,
  ): StoredCompanyPolicy => ({
    text: row.text,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    updatedByEmail: row.updatedByEmail,
  });
  return {
    async read() {
      const [row] = await db.select().from(companySecurityPolicy).limit(1);
      return row ? toPolicy(row) : NONE;
    },
    async save(text, by) {
      const [row] = await db
        .insert(companySecurityPolicy)
        .values({
          id: ROW_ID,
          text,
          version: 1,
          updatedBy: by.sub,
          updatedByEmail: by.email,
        })
        .onConflictDoUpdate({
          target: companySecurityPolicy.id,
          set: {
            text,
            version: sql`${companySecurityPolicy.version} + 1`,
            updatedAt: sql`now()`,
            updatedBy: by.sub,
            updatedByEmail: by.email,
          },
        })
        .returning();
      return toPolicy(row!);
    },
    async readRules() {
      const { rows, policy } = await db.transaction(async (tx) => ({
        rows: await tx
          .select()
          .from(companyRules)
          .orderBy(asc(companyRules.position)),
        policy: (
          await tx
            .select({ rulesVersion: companySecurityPolicy.rulesVersion })
            .from(companySecurityPolicy)
            .limit(1)
        )[0],
      }));
      return {
        version: policy?.rulesVersion ?? null,
        rules: rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          text: row.text,
          operations: row.operations as CompanyRuleOperation[],
          agents: row.agents,
          roles: row.roles,
        })),
      };
    },
    async replaceRules(version, rules) {
      return db.transaction(async (tx) => {
        const [policy] = await tx
          .select({ version: companySecurityPolicy.version })
          .from(companySecurityPolicy)
          .for("update");
        const current = policy?.version ?? 0;
        if (current !== version)
          throw new StaleCompanyPolicyVersion(version, current);
        await tx.delete(companyRules);
        if (rules.length > 0)
          await tx.insert(companyRules).values(
            rules.map((rule, position) => ({
              policyVersion: version,
              position,
              kind: rule.kind,
              text: rule.text,
              operations: rule.operations,
              agents: [...rule.agents],
              roles: [...rule.roles],
            })),
          );
        await tx.update(companySecurityPolicy).set({ rulesVersion: version });
        return { written: rules.length };
      });
    },
  };
}
