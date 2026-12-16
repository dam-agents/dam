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
  connectionGrants as connectionGrantsTable,
  connections as connectionsTable,
  toolRules as toolRulesTable,
  toolAnswers as toolAnswersTable,
} from "db";
import { z } from "zod";
import { DAM_KEY_INPUT } from "../domain/dam-connection.js";
import type { GrantedConnection } from "../domain/tool-access.js";
import type { ToolAccessSnapshot } from "../domain/tool-access-data.js";
import {
  accessOfRows,
  answerRuleOf,
  descriptionRewriteOf,
  type DescribedRule,
  type DescriptionGroups,
  modeOfRows,
  personSaveOf,
  type SaveChoices,
  rowsOfAccess,
  storesAccess,
  rowsOfMode,
  scopeOfAnswerRule,
  type DescriptionToolRule,
  type SkippedDescriptionRule,
  type ToolRuleOrigin,
  type ToolRuleRow,
} from "./tool-rule-rows.js";
import {
  connectionAuthConfigSchema as authConfigSchema,
  connectionToolAccessRecordSchema as toolAccessRecordSchema,
  contribution as contributionSchema,
  grantScopeSchema,
  SLACK_CHANNEL_ID_RE,
  type Connection,
  type ConnectionAuthConfig,
  type ConnectionToolAccessRecord,
  type Contribution,
  type GrantToolAccess,
  type GrantScope,
  DAM_TEMPLATE_ID,
  type ToolAnswerRule,
  type ToolMode,
} from "api-server-api";

export type ConnectionToolList = Omit<ConnectionToolAccessRecord, "mode">;

/* UNIT_BOUNDARY_DESCRIPTION: the remembered answer of one ask once rule of a grant, with the rule it belongs to. `rule` is null for a rule of one operation, which the tool access does not show yet. */
export interface GrantToolAnswerRow {
  readonly ruleId: string;
  readonly connectionId: string;
  readonly agentId: string;
  readonly rule: ToolAnswerRule | null;
  readonly verdict: "allow" | "deny";
  readonly answeredBy: string;
  readonly answeredAt: Date;
}

/* UNIT_BOUNDARY_DESCRIPTION: where one tool rule of a grant came from, with the rule it is: from the Agent's description, with the description's words as its reason, set by a person, or copied from the tool access of the release before. `chosen` says whether a person chose it, null for a rule written before the platform kept that. `rule` is null for a row the tool access cannot name. */
export interface GrantToolRuleOriginRow {
  readonly connectionId: string;
  readonly rule: ToolAnswerRule | null;
  readonly mode: ToolRuleRow["mode"];
  readonly origin: ToolRuleOrigin;
  readonly reason: string | null;
  readonly described: DescribedRule | null;
  readonly chosen: boolean | null;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

/* UNIT_BOUNDARY_DESCRIPTION: what one write of a grant's rules from its Agent's description did: the rules it wrote anew, the rules whose words it changed in place (mode and remembered answer kept), the rules it left as they were, the description rules it deleted, and the rules it skipped: one whose scope holds a rule a person set, or the release before copied, which a description never overrides, and one looser than the rule above it (the nearest rule a person set for a wider scope, its tool's for an operation and then its group's, or the Connection's tool mode where a person set none), which names what it was looser than. `filled` says the grant had no rule of its own, so it followed its Connection's tool mode until the description's Ask once group rules replaced it. */
export interface DescriptionRulesWrite {
  readonly written: number;
  readonly reworded: number;
  readonly unchanged: number;
  readonly removed: number;
  readonly skipped: readonly SkippedDescriptionRule[];
  readonly filled: boolean;
}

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

  /* UNIT_BOUNDARY_DESCRIPTION: stores the tools the api-server read from an MCP Connection's server. The tool mode is a tool rule and is not written here. */
  updateToolList(id: string, list: ConnectionToolList): Promise<void>;

  /* UNIT_BOUNDARY_DESCRIPTION: sets a Connection's tool mode, and clears the tool rules of every grant of it in the same write, so every Agent that holds it follows the mode again. */
  setToolMode(id: string, mode: ToolMode, actor: string): Promise<void>;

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
  /* UNIT_BOUNDARY_DESCRIPTION: sets the tool access of one grant, and answers "not-granted" when the Agent does not hold the Connection. With `startedFrom`, the access the client read before it changed it, it writes nothing and answers "changed" when the grant's rules no longer store that access, checked under the lock the write takes, so a save never puts back rules written since the client read them. It leaves the grant's channel limit as it is, so no change of tool access lifts a limit. A rule the new access keeps with the same mode stays as it is, with its remembered answer and where it came from, unless `choices` names it as chosen or reset to the description: then only where it came from changes, in place, and its answer stays. Every other rule is written again as set by the actor, so a rule whose mode changed loses its answer. A rule from the description that the new access leaves out but still decides the same way, because it equals its group's or its tool's rule, also stays, so saving one rule never takes the others away from the description. `readTools` tells the read tools, which decide a tool's group. */
  setGrantToolAccess(
    connectionId: string,
    agentId: string,
    toolAccess: GrantToolAccess,
    actor: string,
    readTools?: readonly string[],
    choices?: SaveChoices,
    startedFrom?: GrantToolAccess,
  ): Promise<"saved" | "not-granted" | "changed">;
  /* UNIT_BOUNDARY_DESCRIPTION: sets the Slack channels one grant may read through it, or clears the limit with null, and answers false when the Agent does not hold the Connection. */
  setGrantChannels(
    connectionId: string,
    agentId: string,
    channels: readonly string[] | null,
  ): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: writes the rules of one grant that its Agent's description decides, and answers null when the Agent does not hold the Connection. Only rules whose origin is the description are rewritten: a rule of the same scope that a person set, or that the release before copied, is kept and the description's skipped. A rule of a tool or an operation looser than the rule above it (the nearest rule a person set for a wider scope, its tool's for an operation and then its group's, or the Connection's tool mode where a person set none) is skipped too; `connection` and `readTools` give the mode's rule for the tool's group. A description rule kept with the same mode keeps its remembered answer, and only its words change; one whose mode changes is written again and loses its answer; one the description no longer names is deleted. Both group rules are the description's `groups` unless a person chose them, or set them to something other than the grant's starting access, so a tool the description does not name asks once, or is blocked where the Connection blocks it. */
  writeDescriptionToolRules(
    connectionId: string,
    agentId: string,
    rules: readonly DescriptionToolRule[],
    opts: { actor: string } & DescriptionGroups,
  ): Promise<DescriptionRulesWrite | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: where each tool rule of one Agent's grants came from. */
  listToolRuleOrigins(agentId: string): Promise<GrantToolRuleOriginRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the remembered answers of every ask once rule of one Agent's grants. */
  listToolAnswers(agentId: string): Promise<GrantToolAnswerRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: remembers one answer for each of some tool rules, by id, replacing an answer they held. Only a grant's rule that is still ask once takes it: a rule deleted, written again or set to another mode since it asked is skipped. Answers the answers written. */
  rememberToolAnswers(
    ruleIds: readonly string[],
    answer: { verdict: "allow" | "deny"; answeredBy: string },
  ): Promise<GrantToolAnswerRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: forgets the remembered answer of one rule of a grant, and answers it, or null when the rule had none. */
  resetToolAnswer(
    connectionId: string,
    agentId: string,
    rule: ToolAnswerRule,
  ): Promise<GrantToolAnswerRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent's granted Connections, each with its tool mode, the tool access its grant stores and the Slack channels it is limited to, in one consistent read, so a change between the reads never mixes an old and a new rule. */
  listGrantedConnections(agentId: string): Promise<GrantedConnection[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: every grant of the install, each granted Connection and every tool rule, in one consistent read, for the copy the tool-access policy decides from. */
  readToolAccessSnapshot(): Promise<ToolAccessSnapshot>;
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

const toolListSchema = toolAccessRecordSchema.omit({ mode: true });

/* UNIT_BOUNDARY_DESCRIPTION: a stored Connection row as a Connection, with the tool mode its tool rules store; the row's `tool_access` holds only the tools last read from its server. */
export function toConnection(
  row: ConnectionRow,
  mode?: ToolMode,
): Connection | null {
  const auth = authConfigSchema.safeParse(row.auth);
  if (!auth.success) return null;
  const list = toolListSchema.safeParse(row.toolAccess);
  const toolAccess: ConnectionToolAccessRecord | null =
    list.success || mode !== undefined
      ? {
          ...(mode !== undefined ? { mode } : {}),
          tools: list.success ? list.data.tools : null,
          listedAt: list.success ? list.data.listedAt : null,
          listError: list.success ? list.data.listError : null,
        }
      : null;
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
    ...(toolAccess ? { toolAccess } : {}),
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

type Reader = Pick<Db, "select">;

const CONSISTENT_READ = {
  isolationLevel: "repeatable read",
  accessMode: "read only",
} as const;

interface StoredToolRule extends ToolRuleRow {
  readonly id: string;
  readonly connectionId: string;
  readonly agentId: string | null;
  readonly origin: ToolRuleOrigin;
  readonly reason: string | null;
  readonly describedMode: ToolRuleRow["mode"] | null;
  readonly describedReason: string | null;
  readonly chosen: boolean | null;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

const toolAnswerColumns = {
  ruleId: toolAnswersTable.ruleId,
  connectionId: toolRulesTable.connectionId,
  agentId: toolRulesTable.agentId,
  toolGroup: toolRulesTable.toolGroup,
  tool: toolRulesTable.tool,
  operation: toolRulesTable.operation,
  mode: toolRulesTable.mode,
  verdict: toolAnswersTable.verdict,
  answeredBy: toolAnswersTable.answeredBy,
  answeredAt: toolAnswersTable.answeredAt,
};

function answerRowOf(
  row: ToolRuleRow & {
    connectionId: string;
    agentId: string | null;
    ruleId: string;
    verdict: "allow" | "deny";
    answeredBy: string;
    answeredAt: Date;
  },
): GrantToolAnswerRow | null {
  if (row.agentId === null) return null;
  return {
    ruleId: row.ruleId,
    connectionId: row.connectionId,
    agentId: row.agentId,
    rule: answerRuleOf(row),
    verdict: row.verdict,
    answeredBy: row.answeredBy,
    answeredAt: row.answeredAt,
  };
}

const toolRuleColumns = {
  id: toolRulesTable.id,
  connectionId: toolRulesTable.connectionId,
  agentId: toolRulesTable.agentId,
  toolGroup: toolRulesTable.toolGroup,
  tool: toolRulesTable.tool,
  operation: toolRulesTable.operation,
  mode: toolRulesTable.mode,
  origin: toolRulesTable.origin,
  reason: toolRulesTable.reason,
  describedMode: toolRulesTable.describedMode,
  describedReason: toolRulesTable.describedReason,
  chosen: toolRulesTable.chosen,
  updatedBy: toolRulesTable.updatedBy,
  updatedAt: toolRulesTable.updatedAt,
};

function rulesByConnection(
  rules: readonly StoredToolRule[],
): Map<string, StoredToolRule[]> {
  const byConnection = new Map<string, StoredToolRule[]>();
  for (const rule of rules) {
    const list = byConnection.get(rule.connectionId) ?? [];
    list.push(rule);
    byConnection.set(rule.connectionId, list);
  }
  return byConnection;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool mode each of some Connections stores in its tool rules, by Connection. A Connection with no mode rule is absent. */
async function storedToolModesOf(
  db: Reader,
  connectionIds: readonly string[],
): Promise<Map<string, ToolMode>> {
  if (connectionIds.length === 0) return new Map();
  const rules = await db
    .select(toolRuleColumns)
    .from(toolRulesTable)
    .where(
      and(
        inArray(toolRulesTable.connectionId, [...connectionIds]),
        isNull(toolRulesTable.agentId),
      ),
    );
  const modes = new Map<string, ToolMode>();
  for (const [connectionId, rows] of rulesByConnection(rules)) {
    const mode = modeOfRows(rows);
    if (mode) modes.set(connectionId, mode);
  }
  return modes;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access each grant of one Agent stores in its tool rules, by Connection. A grant with no rule is absent, and follows its Connection's tool mode. */
async function grantAccessesOf(
  db: Reader,
  agentId: string,
): Promise<Map<string, GrantToolAccess>> {
  const rules = await db
    .select(toolRuleColumns)
    .from(toolRulesTable)
    .where(eq(toolRulesTable.agentId, agentId));
  const accesses = new Map<string, GrantToolAccess>();
  for (const [connectionId, rows] of rulesByConnection(rules)) {
    const access = accessOfRows(rows);
    if (access) accesses.set(connectionId, access);
  }
  return accesses;
}

async function insertToolRules(
  tx: DbTx,
  scope: {
    connectionId: string;
    agentId: string | null;
    actor: string;
    origin?: ToolRuleOrigin;
  },
  rows: readonly (ToolRuleRow & {
    readonly reason?: string | null;
    readonly origin?: ToolRuleOrigin;
    readonly described?: DescribedRule | null;
    readonly chosen?: boolean;
  })[],
): Promise<void> {
  if (rows.length === 0) return;
  const updatedAt = new Date();
  await tx.insert(toolRulesTable).values(
    rows.map((row) => ({
      connectionId: scope.connectionId,
      agentId: scope.agentId,
      toolGroup: row.toolGroup,
      tool: row.tool,
      operation: row.operation,
      mode: row.mode,
      origin: row.origin ?? scope.origin ?? ("user" as const),
      reason: row.reason ?? null,
      describedMode: row.described?.mode ?? null,
      describedReason: row.described?.reason ?? null,
      chosen: row.chosen ?? false,
      updatedBy: scope.actor,
      updatedAt,
    })),
  );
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

/* UNIT_BOUNDARY_DESCRIPTION: the rows of one grant, locked for the rest of the transaction, or null when the Agent does not hold the Connection. */
async function lockedGrantRows(
  tx: DbTx,
  connectionId: string,
  agentId: string,
): Promise<StoredToolRule[] | null> {
  const held = await tx
    .select({ agentId: connectionGrantsTable.agentId })
    .from(connectionGrantsTable)
    .where(
      and(
        eq(connectionGrantsTable.connectionId, connectionId),
        eq(connectionGrantsTable.agentId, agentId),
      ),
    )
    .for("update");
  if (held.length === 0) return null;
  return tx
    .select(toolRuleColumns)
    .from(toolRulesTable)
    .where(
      and(
        eq(toolRulesTable.connectionId, connectionId),
        eq(toolRulesTable.agentId, agentId),
      ),
    );
}

function grantScopeOf(raw: unknown): GrantScope | null {
  if (raw === null || raw === undefined) return null;
  const parsed = grantScopeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

async function connectionsOf(
  db: Reader,
  rows: readonly ConnectionRow[],
): Promise<Connection[]> {
  const modes = await storedToolModesOf(
    db,
    rows.map((row) => row.id),
  );
  return rows.flatMap((row) => {
    const conn = toConnection(row, modes.get(row.id));
    return conn ? [conn] : [];
  });
}

async function connectionOf(
  db: Db,
  row: ConnectionRow | undefined,
): Promise<Connection | null> {
  if (!row) return null;
  return (await connectionsOf(db, [row]))[0] ?? null;
}

export async function listConnectionsByTemplate(
  db: Db,
  templateId: string,
): Promise<Connection[]> {
  const rows = (await db
    .select()
    .from(connectionsTable)
    .where(eq(connectionsTable.templateId, templateId))) as ConnectionRow[];
  return connectionsOf(db, rows);
}

/* UNIT_BOUNDARY_DESCRIPTION: every Connection whose last read of its server's tool list succeeded and stored at least one tool none of which has a description, oldest first: a list stored before the api-server kept descriptions. */
export async function listConnectionsWithUndescribedTools(
  db: Db,
): Promise<Connection[]> {
  const rows = (await db
    .select()
    .from(connectionsTable)
    .where(
      sql`(${connectionsTable.toolAccess} -> 'tools') @> '[]'::jsonb
        AND (${connectionsTable.toolAccess} -> 'tools') <> '[]'::jsonb
        AND (${connectionsTable.toolAccess} ->> 'listError') IS NULL
        AND NOT jsonb_path_exists(${connectionsTable.toolAccess}, '$.tools[*].description')`,
    )
    .orderBy(
      asc(connectionsTable.createdAt),
      asc(connectionsTable.id),
    )) as ConnectionRow[];
  return connectionsOf(db, rows);
}

/* UNIT_BOUNDARY_DESCRIPTION: the Connections store: the Connections and their grants, read and written as whole rows. The rows of one grant set are written in one transaction, so a row that cannot be written leaves none of them. */
export function createConnectionsRepository(db: Db): ConnectionsRepository {
  return {
    async insert(input): Promise<void> {
      const { mode, ...list } = input.toolAccess ?? {};
      await db.transaction(async (tx) => {
        await tx.insert(connectionsTable).values({
          id: input.id,
          owner: input.ownerId,
          templateId: input.templateId,
          name: input.name,
          inputs: input.inputs,
          auth: input.auth,
          contributions: input.contributions,
          ...(input.parentId ? { parentId: input.parentId } : {}),
          ...(input.isParent ? { isParent: true } : {}),
          ...(input.toolAccess ? { toolAccess: list } : {}),
        });
        if (mode !== undefined) {
          await insertToolRules(
            tx,
            { connectionId: input.id, agentId: null, actor: input.ownerId },
            rowsOfMode(mode),
          );
        }
      });
    },

    async listByOwner(ownerId): Promise<Connection[]> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(eq(connectionsTable.owner, ownerId))
        .orderBy(asc(connectionsTable.name))) as ConnectionRow[];
      return connectionsOf(db, rows);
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
      return connectionsOf(db, rows);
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
      return connectionsOf(db, rows);
    },

    async get(id, ownerId): Promise<Connection | null> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(
          and(eq(connectionsTable.id, id), eq(connectionsTable.owner, ownerId)),
        )) as ConnectionRow[];
      return connectionOf(db, rows[0]);
    },

    async getById(id): Promise<Connection | null> {
      const rows = (await db
        .select()
        .from(connectionsTable)
        .where(eq(connectionsTable.id, id))) as ConnectionRow[];
      return connectionOf(db, rows[0]);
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
      return connectionsOf(db, rows);
    },

    async updateAuth(id, auth): Promise<void> {
      await db
        .update(connectionsTable)
        .set({ auth, updatedAt: new Date() })
        .where(eq(connectionsTable.id, id));
    },

    async updateToolList(id, list): Promise<void> {
      await db
        .update(connectionsTable)
        .set({
          toolAccess: sql`COALESCE(${connectionsTable.toolAccess}, '{}'::jsonb) || ${JSON.stringify(list)}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(connectionsTable.id, id));
    },

    async setToolMode(id, mode, actor): Promise<void> {
      await db.transaction(async (tx) => {
        await tx
          .delete(toolRulesTable)
          .where(eq(toolRulesTable.connectionId, id));
        await insertToolRules(
          tx,
          { connectionId: id, agentId: null, actor },
          rowsOfMode(mode),
        );
      });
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
      await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(connectionGrantsTable)
          .values({
            connectionId,
            agentId,
            ...(own ? { scope: own.scope, derivedKey: own.derivedKey } : {}),
          })
          .onConflictDoNothing()
          .returning({ agentId: connectionGrantsTable.agentId });
        if (inserted.length === 0 || toolAccess === null) return;
        const [conn] = await tx
          .select({ owner: connectionsTable.owner })
          .from(connectionsTable)
          .where(eq(connectionsTable.id, connectionId));
        if (!conn) return;
        await insertToolRules(
          tx,
          { connectionId, agentId, actor: conn.owner },
          rowsOfAccess(toolAccess),
        );
      });
    },

    async grantSet(agentId, { grants, rescopes }): Promise<void> {
      await db.transaction(async (tx) => {
        if (grants.length > 0)
          await tx.insert(connectionGrantsTable).values(
            grants.map((row) => ({
              connectionId: row.connectionId,
              agentId,
              channelLimit: channelLimitValue(row.channels),
              ...(row.own
                ? { scope: row.own.scope, derivedKey: row.own.derivedKey }
                : {}),
            })),
          );
        const ruled = grants.filter((row) => row.toolAccess !== null);
        if (ruled.length > 0) {
          const owners = new Map(
            (
              await tx
                .select({
                  id: connectionsTable.id,
                  owner: connectionsTable.owner,
                })
                .from(connectionsTable)
                .where(
                  inArray(
                    connectionsTable.id,
                    ruled.map((row) => row.connectionId),
                  ),
                )
            ).map((conn) => [conn.id, conn.owner]),
          );
          for (const row of ruled) {
            const owner = owners.get(row.connectionId);
            if (owner === undefined) continue;
            await insertToolRules(
              tx,
              { connectionId: row.connectionId, agentId, actor: owner },
              rowsOfAccess(row.toolAccess!),
            );
          }
        }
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
      const { rows, accesses } = await db.transaction(
        async (tx) => ({
          rows: await tx
            .select({
              connectionId: connectionGrantsTable.connectionId,
              grantedAt: connectionGrantsTable.grantedAt,
              preferred: connectionGrantsTable.preferred,
              channelLimit: connectionGrantsTable.channelLimit,
              scope: connectionGrantsTable.scope,
              derivedKey: connectionGrantsTable.derivedKey,
            })
            .from(connectionGrantsTable)
            .where(eq(connectionGrantsTable.agentId, agentId))
            .orderBy(desc(connectionGrantsTable.grantedAt)),
          accesses: await grantAccessesOf(tx, agentId),
        }),
        CONSISTENT_READ,
      );
      return rows.map((row) => ({
        connectionId: row.connectionId,
        grantedAt: row.grantedAt,
        preferred: row.preferred,
        toolAccess: accesses.get(row.connectionId) ?? null,
        channels: channelsOf(row.channelLimit),
        scope: grantScopeOf(row.scope),
        derivedKey: row.derivedKey,
      }));
    },

    async actingAsOwner(agentIds) {
      if (agentIds.length === 0) return new Set();
      const rows = await db
        .selectDistinct({ agentId: connectionGrantsTable.agentId })
        .from(connectionGrantsTable)
        .innerJoin(
          connectionsTable,
          eq(connectionsTable.id, connectionGrantsTable.connectionId),
        )
        .where(
          and(
            inArray(connectionGrantsTable.agentId, [...agentIds]),
            eq(connectionsTable.templateId, DAM_TEMPLATE_ID),
            or(
              isNull(connectionGrantsTable.scope),
              sql`${connectionGrantsTable.scope} = 'null'::jsonb`,
              isNull(connectionGrantsTable.derivedKey),
            ),
          ),
        );
      return new Set(rows.map((r) => r.agentId));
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
      actor,
      readTools = [],
      choices = {},
      startedFrom,
    ) {
      return db.transaction(async (tx) => {
        const stored = await lockedGrantRows(tx, connectionId, agentId);
        if (stored === null) return "not-granted" as const;
        if (startedFrom && !storesAccess(stored, startedFrom))
          return "changed" as const;
        const { deleted, inserted, claimed } = personSaveOf(
          stored,
          toolAccess,
          readTools,
          choices,
        );
        if (deleted.length > 0)
          await tx.delete(toolRulesTable).where(
            inArray(
              toolRulesTable.id,
              deleted.map((row) => row.id),
            ),
          );
        const updatedAt = new Date();
        for (const { row, saved } of claimed)
          await tx
            .update(toolRulesTable)
            .set({
              origin: saved.origin,
              reason: saved.reason,
              describedMode: saved.described?.mode ?? null,
              describedReason: saved.described?.reason ?? null,
              chosen: saved.chosen,
              updatedBy: actor,
              updatedAt,
            })
            .where(eq(toolRulesTable.id, row.id));
        await insertToolRules(tx, { connectionId, agentId, actor }, inserted);
        return "saved" as const;
      });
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

    async writeDescriptionToolRules(
      connectionId,
      agentId,
      rules,
      opts,
    ): Promise<DescriptionRulesWrite | null> {
      return db.transaction(async (tx) => {
        const stored = await lockedGrantRows(tx, connectionId, agentId);
        if (stored === null) return null;
        const filled = stored.length === 0;
        const rewrite = descriptionRewriteOf(stored, rules, opts);
        if (rewrite.deleted.length > 0)
          await tx.delete(toolRulesTable).where(
            inArray(
              toolRulesTable.id,
              rewrite.deleted.map((row) => row.id),
            ),
          );
        const updatedAt = new Date();
        for (const { row, described } of rewrite.noted)
          await tx
            .update(toolRulesTable)
            .set({
              describedMode: described?.mode ?? null,
              describedReason: described?.reason ?? null,
            })
            .where(eq(toolRulesTable.id, row.id));
        for (const { row, reason } of rewrite.reworded)
          await tx
            .update(toolRulesTable)
            .set({ reason, updatedBy: opts.actor, updatedAt })
            .where(eq(toolRulesTable.id, row.id));
        await insertToolRules(
          tx,
          {
            connectionId,
            agentId,
            actor: opts.actor,
            origin: "description",
          },
          rewrite.inserted,
        );
        return {
          written: rewrite.inserted.length,
          reworded: rewrite.reworded.length,
          unchanged: rewrite.unchanged,
          removed: rewrite.deleted.length,
          skipped: rewrite.skipped,
          filled,
        };
      });
    },

    async listToolRuleOrigins(agentId): Promise<GrantToolRuleOriginRow[]> {
      const rows = await db
        .select(toolRuleColumns)
        .from(toolRulesTable)
        .where(eq(toolRulesTable.agentId, agentId));
      return rows.map((row) => ({
        connectionId: row.connectionId,
        rule: answerRuleOf(row),
        mode: row.mode,
        origin: row.origin,
        reason: row.reason,
        described: row.describedMode
          ? { mode: row.describedMode, reason: row.describedReason ?? "" }
          : null,
        chosen: row.chosen,
        updatedBy: row.updatedBy,
        updatedAt: row.updatedAt,
      }));
    },

    async listToolAnswers(agentId): Promise<GrantToolAnswerRow[]> {
      const rows = await db
        .select(toolAnswerColumns)
        .from(toolAnswersTable)
        .innerJoin(
          toolRulesTable,
          eq(toolAnswersTable.ruleId, toolRulesTable.id),
        )
        .where(eq(toolRulesTable.agentId, agentId));
      return rows.flatMap((row) => answerRowOf(row) ?? []);
    },

    async rememberToolAnswers(ruleIds, answer): Promise<GrantToolAnswerRow[]> {
      if (ruleIds.length === 0) return [];
      return db.transaction(async (tx) => {
        const rules = await tx
          .select(toolRuleColumns)
          .from(toolRulesTable)
          .where(
            and(
              inArray(toolRulesTable.id, [...ruleIds]),
              eq(toolRulesTable.mode, "ask_once"),
              isNotNull(toolRulesTable.agentId),
            ),
          )
          .for("update");
        if (rules.length === 0) return [];
        const answeredAt = new Date();
        await tx
          .insert(toolAnswersTable)
          .values(
            rules.map((rule) => ({
              ruleId: rule.id,
              verdict: answer.verdict,
              answeredBy: answer.answeredBy,
              answeredAt,
            })),
          )
          .onConflictDoUpdate({
            target: toolAnswersTable.ruleId,
            set: {
              verdict: answer.verdict,
              answeredBy: answer.answeredBy,
              answeredAt,
            },
          });
        return rules.flatMap(
          (rule) =>
            answerRowOf({
              ...rule,
              ruleId: rule.id,
              verdict: answer.verdict,
              answeredBy: answer.answeredBy,
              answeredAt,
            }) ?? [],
        );
      });
    },

    async resetToolAnswer(
      connectionId,
      agentId,
      rule,
    ): Promise<GrantToolAnswerRow | null> {
      const scope = scopeOfAnswerRule(rule);
      return db.transaction(async (tx) => {
        const [found] = await tx
          .select(toolAnswerColumns)
          .from(toolAnswersTable)
          .innerJoin(
            toolRulesTable,
            eq(toolAnswersTable.ruleId, toolRulesTable.id),
          )
          .where(
            and(
              eq(toolRulesTable.connectionId, connectionId),
              eq(toolRulesTable.agentId, agentId),
              scope.toolGroup === null
                ? isNull(toolRulesTable.toolGroup)
                : eq(toolRulesTable.toolGroup, scope.toolGroup),
              scope.tool === null
                ? isNull(toolRulesTable.tool)
                : eq(toolRulesTable.tool, scope.tool),
              scope.operation === null
                ? isNull(toolRulesTable.operation)
                : eq(toolRulesTable.operation, scope.operation),
            ),
          )
          .for("update");
        if (!found) return null;
        await tx
          .delete(toolAnswersTable)
          .where(eq(toolAnswersTable.ruleId, found.ruleId));
        return answerRowOf(found);
      });
    },

    async listGrantedConnections(agentId): Promise<GrantedConnection[]> {
      return db.transaction(async (tx) => {
        const rows = (await tx
          .select({
            connection: connectionsTable,
            channelLimit: connectionGrantsTable.channelLimit,
          })
          .from(connectionGrantsTable)
          .innerJoin(
            connectionsTable,
            eq(connectionGrantsTable.connectionId, connectionsTable.id),
          )
          .where(eq(connectionGrantsTable.agentId, agentId))) as {
          connection: ConnectionRow;
          channelLimit: unknown;
        }[];
        const accesses = await grantAccessesOf(tx, agentId);
        const modes = await storedToolModesOf(
          tx,
          rows.map((row) => row.connection.id),
        );
        return rows.flatMap((row) => {
          const channels = channelsOf(row.channelLimit);
          const connection =
            toConnection(row.connection, modes.get(row.connection.id)) ??
            (channels === null ? null : undecodedConnection(row.connection));
          return connection
            ? [
                {
                  connection,
                  toolAccess: accesses.get(connection.id) ?? null,
                  channels,
                },
              ]
            : [];
        });
      }, CONSISTENT_READ);
    },

    async readToolAccessSnapshot(): Promise<ToolAccessSnapshot> {
      return db.transaction(async (tx) => {
        const grants = await tx
          .select({
            agentId: connectionGrantsTable.agentId,
            connectionId: connectionGrantsTable.connectionId,
          })
          .from(connectionGrantsTable)
          .orderBy(
            asc(connectionGrantsTable.grantedAt),
            asc(connectionGrantsTable.connectionId),
          );
        const granted = [...new Set(grants.map((g) => g.connectionId))];
        const rows =
          granted.length === 0
            ? []
            : ((await tx
                .select()
                .from(connectionsTable)
                .where(
                  inArray(connectionsTable.id, granted),
                )) as ConnectionRow[]);
        const rules = await tx
          .select({
            ...toolRuleColumns,
            verdict: toolAnswersTable.verdict,
            answeredBy: toolAnswersTable.answeredBy,
            answeredAt: toolAnswersTable.answeredAt,
          })
          .from(toolRulesTable)
          .leftJoin(
            toolAnswersTable,
            eq(toolAnswersTable.ruleId, toolRulesTable.id),
          );
        return {
          connections: await connectionsOf(tx, rows),
          grants,
          rules: rules.map(({ verdict, answeredBy, answeredAt, ...rule }) => ({
            ...rule,
            answer:
              verdict !== null && answeredBy !== null && answeredAt !== null
                ? { verdict, answeredBy, answeredAt }
                : null,
          })),
        };
      }, CONSISTENT_READ);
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
      return connectionsOf(db, rows);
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
