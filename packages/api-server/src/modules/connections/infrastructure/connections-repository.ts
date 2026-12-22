import {
  and,
  apiKeyRevocations,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type Db,
  type DbTx,
  agentParents,
  heldGrants,
  connectionGrants as connectionGrantsTable,
  connections as connectionsTable,
} from "db";
import { z } from "zod";
import { DAM_KEY_INPUT } from "../domain/dam-connection.js";
import { ParentHoldsNoGrantError } from "../domain/grant-escalation.js";
import type { GrantedConnection } from "../domain/tool-access.js";
import type { DefinitionGrants } from "../domain/derived-credentials.js";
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
  DAM_TEMPLATE_ID,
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
  /* UNIT_BOUNDARY_DESCRIPTION: the sub-agents that hold a Connection as this Agent holds it. Their grants go in the statement that deletes this Agent's, so a caller reads them first to clean up after each. */
  listHeldThrough(
    connectionId: string,
    parentAgentId: string,
  ): Promise<string[]>;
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
  /* UNIT_BOUNDARY_DESCRIPTION: which of some Agents act as their owner on this install: each holds a grant of the platform Connection with no scope or no key of its own, so its gateway sends the Connection's own key, the owner's. The release that took the Agent Editors off such Agents reads them by the same condition. */
  actingAsOwner(agentIds: readonly string[]): Promise<Set<string>>;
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
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent's granted Connections, each with the tool access its grant stores and the Slack channels it is limited to, in one read. */
  listGrantedConnections(agentId: string): Promise<GrantedConnection[]>;
  setPreferred(
    agentId: string,
    connectionId: string,
    clearConnectionIds: readonly string[],
  ): Promise<void>;
  listConnectionsForAgent(agentId: string): Promise<Connection[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: what one Agent's definition says of its grants: each grant of its own with the derived credential it names, and every grant it holds through its parent, read from the table itself, so a grant held through a parent never reads as a grant of its own, even when its parent's is gone. An Agent recorded with grants through two parents fails the read. */
  definitionGrants(agentId: string): Promise<DefinitionGrants>;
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
type NewGrant = Parameters<
  ConnectionsRepository["grantSet"]
>[1]["grants"][number];

const PARENT_GRANT_KEY = "connection_grants_parent_grant_fk";

/* UNIT_BOUNDARY_DESCRIPTION: a write of grants, with the table's refusal of a sub-agent's grant whose parent holds none answered as `ParentHoldsNoGrantError`. The foreign key's name is read from the error or any cause under it. */
async function refusedByParent<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    let cur: unknown = err;
    for (let depth = 0; depth < 5 && cur && typeof cur === "object"; depth++) {
      const obj = cur as { constraint_name?: unknown; cause?: unknown };
      if (obj.constraint_name === PARENT_GRANT_KEY)
        throw new ParentHoldsNoGrantError();
      cur = obj.cause;
    }
    throw err;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: the rows of new grants of one Agent, as the table stores them: the one place that decides how a grant is held. A sub-agent holds every Connection but the platform's own as its parent holds it, so its row names the parent and carries nothing of what the caller passed. The parent is read here, in the transaction that writes the row, so no caller chooses it. Every other grant carries its own terms; the platform's Connection always does, because each Agent holds it with a key of its own. */
async function rowsOf(tx: DbTx, agentId: string, grants: readonly NewGrant[]) {
  const own = (row: NewGrant) => ({
    connectionId: row.connectionId,
    agentId,
    toolAccess: row.toolAccess,
    channelLimit: channelLimitValue(row.channels),
    ...(row.own
      ? { scope: row.own.scope, derivedKey: row.own.derivedKey }
      : {}),
  });
  const [parent] = await tx
    .select({ agentId: agentParents.parentAgentId })
    .from(agentParents)
    .where(eq(agentParents.agentId, agentId));
  if (parent === undefined) return grants.map(own);
  const platform = new Set(
    (
      await tx
        .select({ id: connectionsTable.id })
        .from(connectionsTable)
        .where(
          and(
            inArray(
              connectionsTable.id,
              grants.map((row) => row.connectionId),
            ),
            eq(connectionsTable.templateId, DAM_TEMPLATE_ID),
          ),
        )
    ).map((row) => row.id),
  );
  return grants.map((row) =>
    platform.has(row.connectionId)
      ? own(row)
      : {
          connectionId: row.connectionId,
          agentId,
          parentAgentId: parent.agentId,
        },
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: a parent's grant names another derived credential, so the gateway of each sub-agent that holds the Connection through it is rendered again. The table advances an Agent's generation when its grant's derived credential is written, so each such row is written here, unchanged, in the transaction that changes the parent's. */
async function renderHeldThrough(
  tx: DbTx,
  connectionId: string,
  parentAgentId: string,
): Promise<void> {
  await tx
    .update(connectionGrantsTable)
    .set({ derivedKey: null })
    .where(
      and(
        eq(connectionGrantsTable.connectionId, connectionId),
        eq(connectionGrantsTable.parentAgentId, parentAgentId),
      ),
    );
}

/* UNIT_BOUNDARY_DESCRIPTION: gives grants an Agent already holds another scope and derived credential, each in one write. A grant that is gone fails the whole change. */
async function rescope(
  tx: DbTx,
  agentId: string,
  rescopes: Parameters<ConnectionsRepository["grantSet"]>[1]["rescopes"],
): Promise<void> {
  for (const change of rescopes) {
    const updated = await tx
      .update(connectionGrantsTable)
      .set({ scope: change.scope, derivedKey: change.derivedKey })
      .where(
        and(
          eq(connectionGrantsTable.connectionId, change.connectionId),
          eq(connectionGrantsTable.agentId, agentId),
        ),
      )
      .returning({ connectionId: connectionGrantsTable.connectionId });
    if (updated.length !== 1)
      throw new Error(
        `the grant of ${change.connectionId} to ${agentId} is gone`,
      );
    await renderHeldThrough(tx, change.connectionId, agentId);
  }
}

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

    async grant(connectionId, agentId, toolAccess, own): Promise<void> {
      await refusedByParent(
        db.transaction(async (tx) => {
          await tx
            .insert(connectionGrantsTable)
            .values(
              await rowsOf(tx, agentId, [
                { connectionId, toolAccess, channels: null, own },
              ]),
            )
            .onConflictDoNothing();
        }),
      );
    },

    async grantSet(agentId, { grants, rescopes }): Promise<void> {
      await refusedByParent(
        db.transaction(async (tx) => {
          if (grants.length > 0)
            await tx
              .insert(connectionGrantsTable)
              .values(await rowsOf(tx, agentId, grants));
          await rescope(tx, agentId, rescopes);
        }),
      );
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

    async listHeldThrough(connectionId, parentAgentId): Promise<string[]> {
      const rows = await db
        .select({ agentId: connectionGrantsTable.agentId })
        .from(connectionGrantsTable)
        .where(
          and(
            eq(connectionGrantsTable.connectionId, connectionId),
            eq(connectionGrantsTable.parentAgentId, parentAgentId),
          ),
        );
      return rows.map((row) => row.agentId);
    },

    async listAgentGrants(agentId) {
      const held = heldGrants(db);
      const rows = (await db
        .select()
        .from(held)
        .where(eq(held.agentId, agentId))
        .orderBy(desc(held.grantedAt))) as {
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

    async actingAsOwner(agentIds) {
      if (agentIds.length === 0) return new Set();
      const held = heldGrants(db);
      const rows = await db
        .selectDistinct({ agentId: held.agentId })
        .from(held)
        .innerJoin(connectionsTable, eq(connectionsTable.id, held.connectionId))
        .where(
          and(
            inArray(held.agentId, [...agentIds]),
            eq(connectionsTable.templateId, DAM_TEMPLATE_ID),
            or(
              isNull(held.scope),
              sql`${held.scope} = 'null'::jsonb`,
              isNull(held.derivedKey),
            ),
          ),
        );
      return new Set(rows.map((r) => r.agentId));
    },

    async setGrantScope(connectionId, agentId, scope, derivedKey) {
      return db.transaction(async (tx) => {
        const updated = await tx
          .update(connectionGrantsTable)
          .set({ scope, derivedKey })
          .where(
            and(
              eq(connectionGrantsTable.connectionId, connectionId),
              eq(connectionGrantsTable.agentId, agentId),
            ),
          )
          .returning({ agentId: connectionGrantsTable.agentId });
        await renderHeldThrough(tx, connectionId, agentId);
        return updated.length > 0;
      });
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
         * UNIT_BOUNDARY_DESCRIPTION: the Connection row is shared FOR SHARE first, which conflicts with the lock a delete takes on it. So a delete either waits for this write, or wins and leaves no row for this write, which answers false instead of writing a limit onto a Connection that is gone.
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

    async listGrantedConnections(agentId): Promise<GrantedConnection[]> {
      const held = heldGrants(db);
      const rows = (await db
        .select({
          connection: connectionsTable,
          toolAccess: held.toolAccess,
          channelLimit: held.channelLimit,
        })
        .from(held)
        .innerJoin(connectionsTable, eq(held.connectionId, connectionsTable.id))
        .where(eq(held.agentId, agentId))) as {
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

    async definitionGrants(agentId): Promise<DefinitionGrants> {
      const held = heldGrants(db);
      const [rows, own] = await Promise.all([
        db
          .select({
            connectionId: connectionGrantsTable.connectionId,
            parentAgentId: connectionGrantsTable.parentAgentId,
          })
          .from(connectionGrantsTable)
          .where(eq(connectionGrantsTable.agentId, agentId)),
        db
          .select({ connectionId: held.connectionId, key: held.derivedKey })
          .from(held)
          .where(eq(held.agentId, agentId)),
      ]);
      const parents = new Set(
        rows.flatMap((row) =>
          row.parentAgentId === null ? [] : [row.parentAgentId],
        ),
      );
      if (parents.size > 1)
        throw new Error(`${agentId} holds grants through more than one parent`);
      const throughParent = new Set(
        rows.flatMap((row) =>
          row.parentAgentId === null ? [] : [row.connectionId],
        ),
      );
      const [parent] = parents;
      return {
        derived: own.flatMap((row) =>
          row.key === null || throughParent.has(row.connectionId)
            ? []
            : [{ connectionId: row.connectionId, key: row.key }],
        ),
        heldThroughParent:
          parent === undefined
            ? null
            : { parent, connectionIds: [...throughParent].sort() },
      };
    },

    async listGrantKeys(connectionId) {
      const held = heldGrants(db);
      const rows = await db
        .selectDistinct({ key: held.derivedKey })
        .from(held)
        .where(eq(held.connectionId, connectionId));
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
