import {
  and,
  eq,
  isNotNull,
  lt,
  type Db,
  environments as table,
  environmentTombstones,
} from "db";
import type {
  DeletedEnvironmentRecord,
  EnvironmentRecord,
} from "../domain/environment.js";

export interface EnvironmentsRepository {
  insert(record: EnvironmentRecord): Promise<void>;
  get(agentId: string): Promise<EnvironmentRecord | null>;
  getByHost(
    host: string,
  ): Promise<EnvironmentRecord | DeletedEnvironmentRecord | null>;
  listByOwningAgent(owningAgentId: string): Promise<EnvironmentRecord[]>;
  listByOwner(owner: string): Promise<EnvironmentRecord[]>;
  listExpired(now: Date): Promise<EnvironmentRecord[]>;
  listAgentIds(): Promise<string[]>;
  listOwningAgentIds(): Promise<string[]>;
  findByName(
    owningAgentId: string,
    name: string,
  ): Promise<EnvironmentRecord | null>;
  update(
    agentId: string,
    patch: Partial<Pick<EnvironmentRecord, "name" | "expiresAt" | "endpoints">>,
  ): Promise<void>;
  delete(agentId: string): Promise<void>;
}

type Row = typeof table.$inferSelect;

function fromRow(row: Row): EnvironmentRecord {
  return {
    agentId: row.agentId,
    owningAgentId: row.owningAgentId,
    owner: row.owner,
    name: row.name,
    host: row.host,
    endpoints: row.endpoints,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

export function createEnvironmentsRepository(db: Db): EnvironmentsRepository {
  return {
    async insert(record) {
      await db.transaction(async (tx) => {
        await tx.insert(table).values(record);
        await tx
          .delete(environmentTombstones)
          .where(eq(environmentTombstones.host, record.host));
      });
    },

    async get(agentId) {
      const [row] = await db
        .select()
        .from(table)
        .where(eq(table.agentId, agentId));
      return row ? fromRow(row) : null;
    },

    async getByHost(host) {
      const [row] = await db.select().from(table).where(eq(table.host, host));
      if (row) return fromRow(row);
      const [deleted] = await db
        .select()
        .from(environmentTombstones)
        .where(eq(environmentTombstones.host, host));
      return deleted ? { ...deleted, deleted: true } : null;
    },

    async listByOwningAgent(owningAgentId) {
      const rows = await db
        .select()
        .from(table)
        .where(eq(table.owningAgentId, owningAgentId));
      return rows.map(fromRow);
    },

    async listByOwner(owner) {
      const rows = await db.select().from(table).where(eq(table.owner, owner));
      return rows.map(fromRow);
    },

    async listExpired(now) {
      const rows = await db
        .select()
        .from(table)
        .where(and(isNotNull(table.expiresAt), lt(table.expiresAt, now)));
      return rows.map(fromRow);
    },

    async listAgentIds() {
      const rows = await db.select({ id: table.agentId }).from(table);
      return rows.map((r) => r.id);
    },

    async listOwningAgentIds() {
      const rows = await db
        .selectDistinct({ id: table.owningAgentId })
        .from(table);
      return rows.map((r) => r.id);
    },

    async findByName(owningAgentId, name) {
      const [row] = await db
        .select()
        .from(table)
        .where(
          and(eq(table.owningAgentId, owningAgentId), eq(table.name, name)),
        );
      return row ? fromRow(row) : null;
    },

    async update(agentId, patch) {
      if (Object.keys(patch).length === 0) return;
      await db.update(table).set(patch).where(eq(table.agentId, agentId));
    },

    async delete(agentId) {
      await db.transaction(async (tx) => {
        const [deleted] = await tx
          .delete(table)
          .where(eq(table.agentId, agentId))
          .returning({ host: table.host, endpoints: table.endpoints });
        if (!deleted) return;
        await tx
          .insert(environmentTombstones)
          .values({
            host: deleted.host,
            endpoints: deleted.endpoints.map(({ name }) => ({ name })),
          })
          .onConflictDoNothing();
      });
    },
  };
}
