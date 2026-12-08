import {
  and,
  apiKeyRevocations,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  sql,
  type Db,
  connectionGrants as connectionGrantsTable,
  connections as connectionsTable,
} from "db";
import { z } from "zod";
import { DAM_KEY_INPUT } from "../domain/dam-connection.js";
import type { GrantedConnection } from "../domain/tool-access.js";
import {
  connectionAuthConfigSchema as authConfigSchema,
  connectionToolAccessRecordSchema as toolAccessRecordSchema,
  contribution as contributionSchema,
  grantToolAccessSchema,
  grantScopeSchema,
  SLACK_CHANNEL_ID_RE,
  type Connection,
  type ConnectionAuthConfig,
  type ConnectionToolAccessRecord,
  type Contribution,
  type GrantToolAccess,
  type GrantScope,
} from "api-server-api";

export interface ConnectionsRepository {
  insert(input: {
    id: string;
    ownerId: string;
    templateId: string;
    name: string;
    inputs: Record<string, unknown>;
    auth: ConnectionAuthConfig;
    contributions: Contribution[];
    parentId?: string;
    isParent?: true;
    toolAccess?: ConnectionToolAccessRecord;
  }): Promise<void>;

  listByOwner(ownerId: string): Promise<Connection[]>;
  listChildren(parentId: string): Promise<Connection[]>;
  listByOwnerOldestFirst(ownerId: string): Promise<Connection[]>;

  get(id: string, ownerId: string): Promise<Connection | null>;
  getById(id: string): Promise<Connection | null>;
  listDue(skewSec: number): Promise<Connection[]>;

  updateAuth(id: string, auth: ConnectionAuthConfig): Promise<void>;

  updateToolAccess(
    id: string,
    toolAccess: ConnectionToolAccessRecord,
  ): Promise<void>;

  mergeInputs(id: string, patch: Record<string, unknown>): Promise<void>;

  /* UNIT_BOUNDARY_DESCRIPTION: the Connection starts naming a key of its own, and the key it named before is queued for revocation in the same statement — so no moment exists in which the old key is neither named nor queued, and no failure can leave the new one unnamed and unqueued. */
  adoptDamKey(input: {
    id: string;
    ownerSub: string;
    keyId: string;
    previousKeyId: string | null;
  }): Promise<void>;

  updateContributions(id: string, contributions: Contribution[]): Promise<void>;

  updateName(id: string, name: string): Promise<void>;

  delete(id: string, ownerId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: deletes a Connection in one statement unless any grant of it carries a Slack channel limit, and answers whether it deleted the row. A caller that may not take a limit away asks this instead of reading the grants first, so no grant can gain a limit between the check and the delete. */
  deleteUnlessChannelLimited(id: string, ownerId: string): Promise<boolean>;

  /* UNIT_BOUNDARY_DESCRIPTION: grants a Connection to an Agent with the tool access the new grant starts with, or null to follow the Connection's tool mode, and with the Agent's own scope and the derived credential it names when it has one. Both go in with the grant, so the Agent is never granted the Connection's own credential first. A grant that already exists keeps its own access and scope. */
  grant(
    connectionId: string,
    agentId: string,
    toolAccess: GrantToolAccess | null,
    own?: { scope: GrantScope | null; derivedKey: string },
  ): Promise<void>;
  grantSet(
    agentId: string,
    change: {
      grants: {
        connectionId: string;
        toolAccess: GrantToolAccess | null;
        channels: readonly string[] | null;
        own?: { scope: GrantScope | null; derivedKey: string };
      }[];
      rescopes: {
        connectionId: string;
        scope: GrantScope;
        derivedKey: string;
      }[];
    },
  ): Promise<void>;
  revoke(connectionId: string, agentId: string): Promise<void>;
  listAgentGrants(agentId: string): Promise<
    {
      connectionId: string;
      grantedAt: Date;
      preferred: boolean;
      toolAccess: GrantToolAccess | null;
      channels: readonly string[] | null;
      scope: GrantScope | null;
      derivedKey: string | null;
    }[]
  >;
  /* UNIT_BOUNDARY_DESCRIPTION: sets or clears an Agent's own scope on its grant, with the key of the derived credential that matches it, in one write, and answers false when the Agent does not hold the Connection. */
  setGrantScope(
    connectionId: string,
    agentId: string,
    scope: GrantScope | null,
    derivedKey: string | null,
  ): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: sets the tool access of one grant, and answers false when the Agent does not hold the Connection. It leaves the grant's channel limit as it is, so no change of tool access lifts a limit. */
  setGrantToolAccess(
    connectionId: string,
    agentId: string,
    toolAccess: GrantToolAccess,
  ): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: sets the Slack channels one grant may read through it, or clears the limit with null, and answers false when the Agent does not hold the Connection. */
  setGrantChannels(
    connectionId: string,
    agentId: string,
    channels: readonly string[] | null,
  ): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: clears the tool access of every grant of one Connection, so each of them follows the Connection's tool mode again. It leaves each grant's channel limit as it is. */
  clearGrantToolAccess(connectionId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: which Agents hold a channel-limited grant of each of these Connections, by Connection, in one read. A caller asks it only for the Connections it is about to grant, so a Connection nobody limits costs no walk. */
  limitedGrantHolders(
    connectionIds: readonly string[],
  ): Promise<Map<string, Set<string>>>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent's granted Connections, each with the tool access its grant stores and the Slack channels it is limited to, in one read. */
  listGrantedConnections(agentId: string): Promise<GrantedConnection[]>;
  setPreferred(
    agentId: string,
    connectionId: string,
    clearConnectionIds: readonly string[],
  ): Promise<void>;
  listConnectionsForAgent(agentId: string): Promise<Connection[]>;
  listAgentsForConnection(connectionId: string): Promise<string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the derived credentials the grants of a Connection name, each once; a derived credential none of them names is no longer used. */
  listGrantKeys(connectionId: string): Promise<string[]>;
  revokeAllForAgent(agentId: string): Promise<void>;
  listDistinctGrantAgentIds(): Promise<string[]>;
  listOwnersOfTemplate(templateId: string): Promise<string[]>;
}

interface ConnectionRow {
  id: string;
  owner: string;
  templateId: string;
  name: string;
  inputs: unknown;
  auth: unknown;
  contributions: unknown;
  parentId?: string | null;
  isParent?: boolean;
  toolAccess?: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export function toConnection(row: ConnectionRow): Connection | null {
  const auth = authConfigSchema.safeParse(row.auth);
  if (!auth.success) return null;
  const toolAccess = toolAccessRecordSchema.safeParse(row.toolAccess);
  return {
    id: row.id,
    ownerId: row.owner,
    templateId: row.templateId,
    name: row.name,
    inputs: (row.inputs as Record<string, unknown>) ?? {},
    auth: auth.data,
    contributions: contributionsOf(row.contributions),
    ...(row.parentId ? { parentId: row.parentId } : {}),
    ...(row.isParent ? { isParent: true as const } : {}),
    ...(toolAccess.success ? { toolAccess: toolAccess.data } : {}),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a Connection whose stored row cannot be decoded, kept only to carry a channel limit: the limit alone decides where it applies, so its Template can place it, and a grant with no limit is dropped as before. Everything the row does not give it is empty or neutral. */
function undecodedConnection(row: ConnectionRow): Connection {
  return {
    id: row.id,
    ownerId: row.owner,
    templateId: row.templateId,
    name: row.name,
    inputs: {},
    auth: { kind: "none" },
    contributions: [],
  };
}

function contributionsOf(raw: unknown): Contribution[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    const parsed = contributionSchema.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });
}

const BLOCK_ALL: GrantToolAccess = {
  read: "block",
  write: "block",
  overrides: {},
};

function grantToolAccessOf(raw: unknown): GrantToolAccess | null {
  if (raw === null || raw === undefined) return null;
  const parsed = grantToolAccessSchema.safeParse(raw);
  return parsed.success ? parsed.data : BLOCK_ALL;
}

const channelLimitSchema = z.array(z.string().regex(SLACK_CHANNEL_ID_RE));

function channelsOf(raw: unknown): readonly string[] | null {
  if (raw === null || raw === undefined) return null;
  const parsed = channelLimitSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

function channelLimitValue(
  channels: readonly string[] | null,
): string[] | null {
  return channels === null ? null : [...channels];
}

function grantScopeOf(raw: unknown): GrantScope | null {
  if (raw === null || raw === undefined) return null;
  const parsed = grantScopeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function connectionsOf(rows: readonly ConnectionRow[]): Connection[] {
  return rows.flatMap((row) => {
    const conn = toConnection(row);
    return conn ? [conn] : [];
  });
}

export async function listConnectionsByTemplate(
  db: Db,
  templateId: string,
): Promise<Connection[]> {
  const rows = (await db
    .select()
    .from(connectionsTable)
    .where(eq(connectionsTable.templateId, templateId))) as ConnectionRow[];
  return connectionsOf(rows);
}

/* UNIT_BOUNDARY_DESCRIPTION: the Connections store: the Connections and their grants, read and written as whole rows. The rows of one grant set are written in one transaction, so a row that cannot be written leaves none of them. */
export function createConnectionsRepository(db: Db): ConnectionsRepository {
  return {
    async insert(input): Promise<void> {
      await db.insert(connectionsTable).values({
        id: input.id,
        owner: input.ownerId,
        templateId: input.templateId,
        name: input.name,
        inputs: input.inputs,
        auth: input.auth,
        contributions: input.contributions,
        ...(input.parentId ? { parentId: input.parentId } : {}),
        ...(input.isParent ? { isParent: true } : {}),
        ...(input.toolAccess ? { toolAccess: input.toolAccess } : {}),
      });
    },

    async listByOwner(ownerId): Promise<Connection[]> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(eq(connectionsTable.owner, ownerId))
        .orderBy(asc(connectionsTable.name))) as ConnectionRow[];
      return connectionsOf(rows);
    },

    async listChildren(parentId): Promise<Connection[]> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(eq(connectionsTable.parentId, parentId))
        .orderBy(
          asc(connectionsTable.createdAt),
          asc(connectionsTable.id),
        )) as ConnectionRow[];
      return connectionsOf(rows);
    },

    async listByOwnerOldestFirst(ownerId): Promise<Connection[]> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(eq(connectionsTable.owner, ownerId))
        .orderBy(
          asc(connectionsTable.createdAt),
          asc(connectionsTable.id),
        )) as ConnectionRow[];
      return connectionsOf(rows);
    },

    async get(id, ownerId): Promise<Connection | null> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(
          and(eq(connectionsTable.id, id), eq(connectionsTable.owner, ownerId)),
        )) as ConnectionRow[];
      return rows[0] ? toConnection(rows[0]) : null;
    },

    async getById(id): Promise<Connection | null> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(eq(connectionsTable.id, id))) as ConnectionRow[];
      return rows[0] ? toConnection(rows[0]) : null;
    },

    async listDue(skewSec): Promise<Connection[]> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(
          and(
            inArray(sql`${connectionsTable.auth} ->> 'kind'`, [
              "oauth",
              "client-credentials",
              "github-app",
            ]),
            sql`(${connectionsTable.auth} -> 'refreshFailedAt') IS NULL`,
            sql`
              (${connectionsTable.auth} -> 'expiresAt') IS NOT NULL
              AND ((${connectionsTable.auth} ->> 'expiresAt')::int - extract(epoch from now())::int) <= ${skewSec}
            `,
          ),
        )) as ConnectionRow[];
      return connectionsOf(rows);
    },

    async updateAuth(id, auth): Promise<void> {
      await db
        .update(connectionsTable)
        .set({ auth, updatedAt: new Date() })
        .where(eq(connectionsTable.id, id));
    },

    async updateToolAccess(id, toolAccess): Promise<void> {
      await db
        .update(connectionsTable)
        .set({ toolAccess, updatedAt: new Date() })
        .where(eq(connectionsTable.id, id));
    },

    async adoptDamKey({ id, ownerSub, keyId, previousKeyId }) {
      await db.transaction(async (tx) => {
        await tx
          .update(connectionsTable)
          .set({
            inputs: sql`${connectionsTable.inputs} || ${JSON.stringify({ [DAM_KEY_INPUT]: keyId })}::jsonb`,
            updatedAt: new Date(),
          })
          .where(eq(connectionsTable.id, id));
        if (previousKeyId !== null) {
          await tx
            .insert(apiKeyRevocations)
            .values({ keyId: previousKeyId, ownerSub, connectionId: id })
            .onConflictDoNothing();
        }
      });
    },

    async mergeInputs(id, patch): Promise<void> {
      await db
        .update(connectionsTable)
        .set({
          inputs: sql`${connectionsTable.inputs} || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(connectionsTable.id, id));
    },

    async updateContributions(id, contributions): Promise<void> {
      await db
        .update(connectionsTable)
        .set({ contributions, updatedAt: new Date() })
        .where(eq(connectionsTable.id, id));
    },

    async updateName(id, name): Promise<void> {
      await db
        .update(connectionsTable)
        .set({ name, updatedAt: new Date() })
        .where(eq(connectionsTable.id, id));
    },

    async delete(id, ownerId): Promise<void> {
      await db
        .delete(connectionsTable)
        .where(
          and(eq(connectionsTable.id, id), eq(connectionsTable.owner, ownerId)),
        );
    },

    async deleteUnlessChannelLimited(id, ownerId): Promise<boolean> {
      return db.transaction(async (tx) => {
        /*
         * UNIT_BOUNDARY_DESCRIPTION: the row is taken FOR UPDATE first, so a write of a channel limit waits for this transaction and reads what it settled. The grants are then read in a statement of their own: a statement-level NOT EXISTS in the DELETE reads its snapshot from before the row lock, so it could miss a limit that a transaction holding the grant wrote in between.
         */
        const [connection] = await tx
          .select({ id: connectionsTable.id })
          .from(connectionsTable)
          .where(
            and(
              eq(connectionsTable.id, id),
              eq(connectionsTable.owner, ownerId),
            ),
          )
          .for("update");
        if (connection === undefined) return false;
        const limited = await tx
          .select({ connectionId: connectionGrantsTable.connectionId })
          .from(connectionGrantsTable)
          .where(
            and(
              eq(connectionGrantsTable.connectionId, id),
              isNotNull(connectionGrantsTable.channelLimit),
            ),
          )
          .limit(1);
        if (limited.length > 0) return false;
        const deleted = await tx
          .delete(connectionsTable)
          .where(eq(connectionsTable.id, id))
          .returning({ id: connectionsTable.id });
        return deleted.length > 0;
      });
    },

    async grant(connectionId, agentId, toolAccess, own): Promise<void> {
      await db
        .insert(connectionGrantsTable)
        .values({
          connectionId,
          agentId,
          toolAccess,
          ...(own ? { scope: own.scope, derivedKey: own.derivedKey } : {}),
        })
        .onConflictDoNothing();
    },

    async grantSet(agentId, { grants, rescopes }): Promise<void> {
      await db.transaction(async (tx) => {
        if (grants.length > 0)
          await tx.insert(connectionGrantsTable).values(
            grants.map((row) => ({
              connectionId: row.connectionId,
              agentId,
              toolAccess: row.toolAccess,
              channelLimit: channelLimitValue(row.channels),
              ...(row.own
                ? { scope: row.own.scope, derivedKey: row.own.derivedKey }
                : {}),
            })),
          );
        for (const rescope of rescopes) {
          const updated = await tx
            .update(connectionGrantsTable)
            .set({ scope: rescope.scope, derivedKey: rescope.derivedKey })
            .where(
              and(
                eq(connectionGrantsTable.connectionId, rescope.connectionId),
                eq(connectionGrantsTable.agentId, agentId),
              ),
            )
            .returning({ connectionId: connectionGrantsTable.connectionId });
          if (updated.length !== 1)
            throw new Error(
              `the grant of ${rescope.connectionId} to ${agentId} is gone`,
            );
        }
      });
    },

    async revoke(connectionId, agentId): Promise<void> {
      await db
        .delete(connectionGrantsTable)
        .where(
          and(
            eq(connectionGrantsTable.connectionId, connectionId),
            eq(connectionGrantsTable.agentId, agentId),
          ),
        );
    },

    async listAgentGrants(agentId) {
      const rows = (await db
        .select()
        .from(connectionGrantsTable)
        .where(eq(connectionGrantsTable.agentId, agentId))
        .orderBy(desc(connectionGrantsTable.grantedAt))) as {
        connectionId: string;
        grantedAt: Date;
        preferred: boolean;
        toolAccess: unknown;
        channelLimit: unknown;
        scope: unknown;
        derivedKey: string | null;
      }[];
      return rows.map((row) => ({
        connectionId: row.connectionId,
        grantedAt: row.grantedAt,
        preferred: row.preferred,
        toolAccess: grantToolAccessOf(row.toolAccess),
        channels: channelsOf(row.channelLimit),
        scope: grantScopeOf(row.scope),
        derivedKey: row.derivedKey,
      }));
    },

    async setGrantScope(connectionId, agentId, scope, derivedKey) {
      const updated = await db
        .update(connectionGrantsTable)
        .set({ scope, derivedKey })
        .where(
          and(
            eq(connectionGrantsTable.connectionId, connectionId),
            eq(connectionGrantsTable.agentId, agentId),
          ),
        )
        .returning({ agentId: connectionGrantsTable.agentId });
      return updated.length > 0;
    },

    async setGrantToolAccess(
      connectionId,
      agentId,
      toolAccess,
    ): Promise<boolean> {
      const updated = await db
        .update(connectionGrantsTable)
        .set({ toolAccess })
        .where(
          and(
            eq(connectionGrantsTable.connectionId, connectionId),
            eq(connectionGrantsTable.agentId, agentId),
          ),
        )
        .returning({ agentId: connectionGrantsTable.agentId });
      return updated.length > 0;
    },

    async setGrantChannels(connectionId, agentId, channels): Promise<boolean> {
      return db.transaction(async (tx) => {
        /*
         * UNIT_BOUNDARY_DESCRIPTION: the Connection row is shared FOR SHARE first, which conflicts with the FOR UPDATE a delete takes on it. So a delete either waits for this write and then reads the limit, or wins and leaves no row for this write, which answers false instead of writing a limit onto a Connection that is gone.
         */
        const [connection] = await tx
          .select({ id: connectionsTable.id })
          .from(connectionsTable)
          .where(eq(connectionsTable.id, connectionId))
          .for("share");
        if (connection === undefined) return false;
        const updated = await tx
          .update(connectionGrantsTable)
          .set({ channelLimit: channelLimitValue(channels) })
          .where(
            and(
              eq(connectionGrantsTable.connectionId, connectionId),
              eq(connectionGrantsTable.agentId, agentId),
            ),
          )
          .returning({ agentId: connectionGrantsTable.agentId });
        return updated.length > 0;
      });
    },

    async clearGrantToolAccess(connectionId): Promise<void> {
      await db
        .update(connectionGrantsTable)
        .set({ toolAccess: null })
        .where(eq(connectionGrantsTable.connectionId, connectionId));
    },

    async limitedGrantHolders(
      connectionIds,
    ): Promise<Map<string, Set<string>>> {
      const holders = new Map<string, Set<string>>();
      if (connectionIds.length === 0) return holders;
      const rows = await db
        .select({
          connectionId: connectionGrantsTable.connectionId,
          agentId: connectionGrantsTable.agentId,
        })
        .from(connectionGrantsTable)
        .where(
          and(
            inArray(connectionGrantsTable.connectionId, [...connectionIds]),
            isNotNull(connectionGrantsTable.channelLimit),
            /* UNIT_BOUNDARY_DESCRIPTION: a JSON null reads as no limit at the gate, so it names no holder here either. */
            sql`${connectionGrantsTable.channelLimit} <> 'null'::jsonb`,
          ),
        );
      for (const row of rows) {
        const set = holders.get(row.connectionId) ?? new Set<string>();
        set.add(row.agentId);
        holders.set(row.connectionId, set);
      }
      return holders;
    },

    async listGrantedConnections(agentId): Promise<GrantedConnection[]> {
      const rows = (await db
        .select({
          connection: connectionsTable,
          toolAccess: connectionGrantsTable.toolAccess,
          channelLimit: connectionGrantsTable.channelLimit,
        })
        .from(connectionGrantsTable)
        .innerJoin(
          connectionsTable,
          eq(connectionGrantsTable.connectionId, connectionsTable.id),
        )
        .where(eq(connectionGrantsTable.agentId, agentId))) as {
        connection: ConnectionRow;
        toolAccess: unknown;
        channelLimit: unknown;
      }[];
      return rows.flatMap((row) => {
        const channels = channelsOf(row.channelLimit);
        const connection =
          toConnection(row.connection) ??
          (channels === null ? null : undecodedConnection(row.connection));
        return connection
          ? [
              {
                connection,
                toolAccess: grantToolAccessOf(row.toolAccess),
                channels,
              },
            ]
          : [];
      });
    },

    async setPreferred(
      agentId,
      connectionId,
      clearConnectionIds,
    ): Promise<void> {
      if (clearConnectionIds.length > 0) {
        await db
          .update(connectionGrantsTable)
          .set({ preferred: false })
          .where(
            and(
              eq(connectionGrantsTable.agentId, agentId),
              inArray(connectionGrantsTable.connectionId, [
                ...clearConnectionIds,
              ]),
            ),
          );
      }
      await db
        .update(connectionGrantsTable)
        .set({ preferred: true })
        .where(
          and(
            eq(connectionGrantsTable.connectionId, connectionId),
            eq(connectionGrantsTable.agentId, agentId),
          ),
        );
    },

    async listConnectionsForAgent(agentId): Promise<Connection[]> {
      const grants = (await db
        .select({ connectionId: connectionGrantsTable.connectionId })
        .from(connectionGrantsTable)
        .where(eq(connectionGrantsTable.agentId, agentId))) as {
        connectionId: string;
      }[];
      if (grants.length === 0) return [];
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(
          inArray(
            connectionsTable.id,
            grants.map((g) => g.connectionId),
          ),
        )) as ConnectionRow[];
      return connectionsOf(rows);
    },

    async listGrantKeys(connectionId) {
      const rows = await db
        .selectDistinct({ key: connectionGrantsTable.derivedKey })
        .from(connectionGrantsTable)
        .where(eq(connectionGrantsTable.connectionId, connectionId));
      return rows.flatMap((r) => (r.key === null ? [] : [r.key]));
    },

    async listAgentsForConnection(connectionId): Promise<string[]> {
      const rows = (await db
        .select({ agentId: connectionGrantsTable.agentId })
        .from(connectionGrantsTable)
        .where(eq(connectionGrantsTable.connectionId, connectionId))) as {
        agentId: string;
      }[];
      return rows.map((r) => r.agentId);
    },

    async revokeAllForAgent(agentId): Promise<void> {
      await db
        .delete(connectionGrantsTable)
        .where(eq(connectionGrantsTable.agentId, agentId));
    },

    async listOwnersOfTemplate(templateId): Promise<string[]> {
      const rows = await db
        .selectDistinct({ owner: connectionsTable.owner })
        .from(connectionsTable)
        .where(eq(connectionsTable.templateId, templateId));
      return rows.map((r) => r.owner);
    },

    async listDistinctGrantAgentIds(): Promise<string[]> {
      const rows = await db
        .selectDistinct({ agentId: connectionGrantsTable.agentId })
        .from(connectionGrantsTable);
      return rows.map((r) => r.agentId);
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the derived credential each of an Agent's scoped grants uses, by its key. A grant with no scope uses its Connection's own credential and is not listed. */
export function listDerivedKeys(db: Db) {
  return async (
    agentId: string,
  ): Promise<{ connectionId: string; key: string }[]> => {
    const rows = await db
      .select({
        connectionId: connectionGrantsTable.connectionId,
        key: connectionGrantsTable.derivedKey,
      })
      .from(connectionGrantsTable)
      .where(eq(connectionGrantsTable.agentId, agentId));
    return rows.flatMap((row) =>
      row.key === null
        ? []
        : [{ connectionId: row.connectionId, key: row.key }],
    );
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the Connections that hold a derived credential made for one Agent, with their owners, found from the Connections themselves, so an Agent deleted after its grants still has its credentials found and removed. */
export function listConnectionsDerivedForAgent(db: Db) {
  return async (
    agentId: string,
  ): Promise<{ connectionId: string; owner: string }[]> => {
    const rows = await db
      .select({
        connectionId: connectionsTable.id,
        owner: connectionsTable.owner,
      })
      .from(connectionsTable)
      .where(
        sql`${connectionsTable.auth}->'derived' @> jsonb_build_array(jsonb_build_object('inputs', jsonb_build_object('agentId', ${agentId}::text)))`,
      );
    return rows;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: every owner who still has a connection made from a GitHub account, for the job that converts those connections into grants of the account. */
export function listOwnersWithChildConnections(db: Db) {
  return async (): Promise<string[]> => {
    const rows = await db
      .selectDistinct({ owner: connectionsTable.owner })
      .from(connectionsTable)
      .where(isNotNull(connectionsTable.parentId));
    return rows.map((r) => r.owner);
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the GitHub parents an Agent holds a grant of, with their owners: the Connections whose shared tokens may lose their last grant when the Agent goes. */
export function listGitHubParentsGrantedTo(db: Db) {
  return async (
    agentId: string,
  ): Promise<{ connectionId: string; owner: string }[]> =>
    db
      .select({
        connectionId: connectionsTable.id,
        owner: connectionsTable.owner,
      })
      .from(connectionsTable)
      .innerJoin(
        connectionGrantsTable,
        eq(connectionGrantsTable.connectionId, connectionsTable.id),
      )
      .where(
        and(
          eq(connectionGrantsTable.agentId, agentId),
          eq(connectionsTable.isParent, true),
        ),
      );
}

/* UNIT_BOUNDARY_DESCRIPTION: every Agent a derived credential of any Connection was made for, for the orphan sweep of Agent cleanup. */
export function listAgentIdsWithDerivedCredentials(db: Db) {
  return async (): Promise<string[]> => {
    const rows = await db.execute<{ agent_id: string }>(sql`
      SELECT DISTINCT d->'inputs'->>'agentId' AS agent_id
      FROM connections, jsonb_array_elements(COALESCE(auth->'derived', '[]'::jsonb)) AS d
      WHERE d->'inputs'->>'agentId' IS NOT NULL`);
    return (rows as unknown as { agent_id: string }[]).map((r) => r.agent_id);
  };
}
