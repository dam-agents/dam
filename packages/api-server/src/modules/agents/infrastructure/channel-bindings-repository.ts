import type { Db, DbTx } from "db";
import {
  channels,
  eq,
  and,
  inArray,
  slackDmBridges,
  sql,
  telegramConversations,
} from "db";
import {
  ChannelType,
  type ChannelConfig,
  type SessionPair,
} from "api-server-api";
import { isUniqueViolation } from "../../../core/db-errors.js";

function toChannelConfig(row: {
  type: string;
  config: unknown;
  profileId?: string | null;
  sessionPair?: unknown;
  platformSubagentProfile?: string | null;
  platformSubagentSettings?: unknown;
  createdAt?: Date;
}): ChannelConfig {
  const config = row.config as Record<string, unknown>;
  return {
    type: row.type as ChannelType,
    ...config,
    ...(row.profileId !== undefined && {
      profileId: row.profileId,
      pair: (row.sessionPair as SessionPair | null | undefined) ?? null,
      platformSubagentProfileId: row.platformSubagentProfile ?? null,
      platformSubagentSettings:
        (row.platformSubagentSettings as Record<string, string> | null) ?? null,
    }),
    ...(row.createdAt !== undefined && {
      createdAt: row.createdAt.toISOString(),
    }),
  } as ChannelConfig;
}

export function listChannelsByOwner(db: Db, owner: string) {
  return async (): Promise<Map<string, ChannelConfig[]>> => {
    const condition = owner ? eq(channels.owner, owner) : undefined;
    const rows = await db.select().from(channels).where(condition);
    const map = new Map<string, ChannelConfig[]>();
    for (const row of rows) {
      const list = map.get(row.agentId) ?? [];
      list.push(toChannelConfig(row));
      map.set(row.agentId, list);
    }
    return map;
  };
}

export function listChannelsByAgent(db: Db, owner: string) {
  return async (agentId: string): Promise<ChannelConfig[]> => {
    const rows = await db
      .select()
      .from(channels)
      .where(and(eq(channels.agentId, agentId), eq(channels.owner, owner)));
    return rows.map(toChannelConfig);
  };
}

export function hasAnyBinding(db: Db) {
  return async (agentId: string): Promise<boolean> => {
    const rows = await db
      .select({ agentId: channels.agentId })
      .from(channels)
      .where(eq(channels.agentId, agentId))
      .limit(1);
    return rows.length > 0;
  };
}

export async function upsertChannelTx(
  tx: DbTx,
  owner: string,
  agentId: string,
  channel: ChannelConfig,
): Promise<void> {
  const { type, ...config } = channel;
  const updated = await tx
    .update(channels)
    .set({
      owner,
      config:
        config.postOnly === true
          ? sql`(${channels.config} - 'ambient' - 'history' - 'postOnly' - 'default') || ${JSON.stringify(config)}::jsonb`
          : sql`(${channels.config} - 'ambient' - 'history' - 'postOnly') || ${JSON.stringify(config)}::jsonb`,
    })
    .where(
      and(
        eq(channels.agentId, agentId),
        eq(channels.type, type),
        sql`${channels.config}->>'slackChannelId' = ${channel.slackChannelId}`,
      ),
    )
    .returning({ agentId: channels.agentId });
  if (updated.length > 0) return;
  await tx.insert(channels).values({ agentId, owner, type, config });
}

export async function listChannelsByAgentTx(
  tx: DbTx,
  owner: string,
  agentId: string,
): Promise<ChannelConfig[]> {
  const rows = await tx
    .select()
    .from(channels)
    .where(and(eq(channels.agentId, agentId), eq(channels.owner, owner)));
  return rows.map(toChannelConfig);
}

export function deleteChannelByType(db: Db, owner: string) {
  return async (agentId: string, type: ChannelType): Promise<void> => {
    await db
      .delete(channels)
      .where(
        and(
          eq(channels.agentId, agentId),
          eq(channels.owner, owner),
          eq(channels.type, type),
        ),
      );
  };
}

export function findChannelOwnerByAgent(db: Db) {
  return async (agentId: string): Promise<string | null> => {
    const rows = await db
      .select({ owner: channels.owner })
      .from(channels)
      .where(eq(channels.agentId, agentId))
      .limit(1);
    return rows[0]?.owner ?? null;
  };
}

export interface SlackBindingRow {
  agentId: string;
  owner: string;
  teamId: string;
  ambient: boolean;
  history: boolean;
  isDefault: boolean;
  postOnly: boolean;
}

const slackChannelIs = (slackChannelId: string) =>
  and(
    eq(channels.type, ChannelType.Slack),
    sql`${channels.config}->>'slackChannelId' = ${slackChannelId}`,
  );

export function findSlackBindingsByChannelId(db: Db) {
  return async (slackChannelId: string): Promise<SlackBindingRow[]> => {
    const rows = await db
      .select({
        agentId: channels.agentId,
        owner: channels.owner,
        teamId: sql<string | null>`${channels.config}->>'teamId'`,
        ambient: sql<string | null>`${channels.config}->>'ambient'`,
        history: sql<string | null>`${channels.config}->>'history'`,
        isDefault: sql<string | null>`${channels.config}->>'default'`,
        postOnly: sql<string | null>`${channels.config}->>'postOnly'`,
        createdAt: channels.createdAt,
      })
      .from(channels)
      .where(slackChannelIs(slackChannelId))
      .orderBy(channels.createdAt, channels.agentId);
    return rows.map((row) => ({
      agentId: row.agentId,
      owner: row.owner,
      teamId: row.teamId ?? "",
      ambient: row.ambient === "true",
      history: row.history === "true",
      isDefault: row.isDefault === "true",
      postOnly: row.postOnly === "true",
    }));
  };
}

export function claimUnscopedSlackBindings(db: Db) {
  return async (teamId: string): Promise<number> =>
    db.transaction(async (tx) => {
      await tx.execute(sql`
        DELETE FROM channels c
        WHERE c.type = ${ChannelType.Slack}
          AND coalesce(c.config->>'teamId', '') = ''
          AND EXISTS (
            SELECT 1 FROM channels d
            WHERE d.type = ${ChannelType.Slack}
              AND d.agent_id = c.agent_id
              AND d.config->>'teamId' = ${teamId}
              AND d.config->>'slackChannelId' = c.config->>'slackChannelId'
          )`);
      await tx.execute(sql`
        UPDATE channels c SET config = c.config - 'default'
        WHERE c.type = ${ChannelType.Slack}
          AND coalesce(c.config->>'teamId', '') = ''
          AND c.config->>'default' = 'true'
          AND EXISTS (
            SELECT 1 FROM channels d
            WHERE d.type = ${ChannelType.Slack}
              AND d.config->>'teamId' = ${teamId}
              AND d.config->>'slackChannelId' = c.config->>'slackChannelId'
              AND d.config->>'default' = 'true'
          )`);
      const claimed = await tx
        .update(channels)
        .set({
          config: sql`jsonb_set(${channels.config}, '{teamId}', to_jsonb(${teamId}::text))`,
        })
        .where(
          and(
            eq(channels.type, ChannelType.Slack),
            sql`coalesce(${channels.config}->>'teamId', '') = ''`,
          ),
        )
        .returning({ agentId: channels.agentId });
      return claimed.length;
    });
}

/* UNIT_BOUNDARY_DESCRIPTION: holds the bindings of Restricted Agents to the
 * rule their binds keep (#7610): a Slack binding stays only for a DM people
 * talk to it in, which only its owner's own DM can be since the bind checks,
 * or the DM its owner's own DM Bridge settled; every channel, group DM and
 * post-only binding is released, and so is every Telegram chat. It deletes
 * only what breaks the rule, so it may run at every start. */
export function confineRestrictedAgentBindings(db: Db) {
  return async (
    agentIds: readonly string[],
  ): Promise<{ slack: number; telegram: number }> => {
    if (agentIds.length === 0) return { slack: 0, telegram: 0 };
    const ids = [...agentIds];
    return db.transaction(async (tx) => {
      const slack = await tx
        .delete(channels)
        .where(
          and(
            eq(channels.type, ChannelType.Slack),
            inArray(channels.agentId, ids),
            sql`NOT (
              ${channels.config}->>'slackChannelId' LIKE 'D%'
              AND ${channels.config}->>'postOnly' IS DISTINCT FROM 'true'
            )`,
            sql`NOT EXISTS (
              SELECT 1 FROM ${slackDmBridges}
              WHERE ${slackDmBridges.agentId} = ${channels.agentId}
                AND ${slackDmBridges.ownerSub} = ${channels.owner}
                AND ${slackDmBridges.state} = 'active'
                AND ${slackDmBridges.dmChannelId} = ${channels.config}->>'slackChannelId'
            )`,
          ),
        )
        .returning({ agentId: channels.agentId });
      const chats = await tx
        .delete(telegramConversations)
        .where(inArray(telegramConversations.agentId, ids))
        .returning({ agentId: telegramConversations.agentId });
      const telegramRows = await tx
        .delete(channels)
        .where(
          and(
            eq(channels.type, ChannelType.Telegram),
            inArray(channels.agentId, ids),
          ),
        )
        .returning({ agentId: channels.agentId });
      return {
        slack: slack.length,
        telegram: chats.length + telegramRows.length,
      };
    });
  };
}

export function setSlackChannelAmbient(db: Db) {
  return async (
    agentId: string,
    slackChannelId: string,
    ambient: boolean,
  ): Promise<void> => {
    await db
      .update(channels)
      .set({
        config: ambient
          ? sql`${channels.config} || '{"ambient": true}'::jsonb`
          : sql`${channels.config} - 'ambient'`,
      })
      .where(
        and(eq(channels.agentId, agentId), slackChannelIs(slackChannelId)),
      );
  };
}

export function setSlackChannelHistory(db: Db) {
  return async (
    agentId: string,
    slackChannelId: string,
    history: boolean,
  ): Promise<void> => {
    await db
      .update(channels)
      .set({
        config: history
          ? sql`${channels.config} || '{"history": true}'::jsonb`
          : sql`${channels.config} - 'history'`,
      })
      .where(
        and(eq(channels.agentId, agentId), slackChannelIs(slackChannelId)),
      );
  };
}

export function hasSlackChannelHistory(db: Db) {
  return async (agentId: string): Promise<boolean> => {
    const rows = await db
      .select({ agentId: channels.agentId })
      .from(channels)
      .where(
        and(
          eq(channels.agentId, agentId),
          eq(channels.type, ChannelType.Slack),
          sql`${channels.config}->>'history' = 'true'`,
        ),
      )
      .limit(1);
    return rows.length > 0;
  };
}

export function isSlackChannelUniqueViolation(e: unknown): boolean {
  return isUniqueViolation(e, "channels_slack_agent_channel_idx");
}

export function deleteSlackChannelBinding(db: Db) {
  return async (agentId: string, slackChannelId: string): Promise<void> => {
    await db
      .delete(channels)
      .where(
        and(eq(channels.agentId, agentId), slackChannelIs(slackChannelId)),
      );
  };
}

const noDefaultYet = (slackChannelId: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ${channels} d WHERE d.${sql.raw(channels.type.name)} = ${ChannelType.Slack} AND d.${sql.raw(channels.config.name)}->>'slackChannelId' = ${slackChannelId} AND d.${sql.raw(channels.config.name)}->>'default' = 'true')`;

const MARK_DEFAULT = sql`${channels.config} || '{"default": true}'::jsonb`;

export function isSlackDefaultUniqueViolation(e: unknown): boolean {
  return isUniqueViolation(e, "channels_slack_default_agent_idx");
}

async function claimDefault(
  runner: Db | DbTx,
  owner: string,
  agentId: string,
  slackChannelId: string,
): Promise<boolean> {
  try {
    const claimed = await runner
      .update(channels)
      .set({ config: MARK_DEFAULT })
      .where(
        and(
          eq(channels.agentId, agentId),
          eq(channels.owner, owner),
          slackChannelIs(slackChannelId),
          noDefaultYet(slackChannelId),
        ),
      )
      .returning({ agentId: channels.agentId });
    return claimed.length > 0;
  } catch (e) {
    if (isSlackDefaultUniqueViolation(e)) return false;
    throw e;
  }
}

export function claimSlackDefaultIfVacantTx(
  tx: DbTx,
  owner: string,
  agentId: string,
  slackChannelId: string,
): Promise<boolean> {
  return claimDefault(tx, owner, agentId, slackChannelId);
}

/* UNIT_BOUNDARY_DESCRIPTION: gives a conversation's vacant default to the
 * Agent that was connected there first among those people can reach, of any
 * owner. A binding that turns post-only gives its default up, and without
 * this a plain mention there would reach no one while other Agents are
 * connected. Returns the Agent that took it, or null when none is reachable
 * or the conversation has a default already. */
export async function handSlackDefaultToFirstReachableTx(
  tx: DbTx,
  slackChannelId: string,
): Promise<string | null> {
  try {
    const taken = await tx
      .update(channels)
      .set({ config: MARK_DEFAULT })
      .where(
        and(
          slackChannelIs(slackChannelId),
          noDefaultYet(slackChannelId),
          sql`${channels.agentId} = (SELECT r.agent_id FROM ${channels} r WHERE r.type = ${ChannelType.Slack} AND r.config->>'slackChannelId' = ${slackChannelId} AND coalesce(r.config->>'postOnly', '') <> 'true' ORDER BY r.created_at, r.agent_id LIMIT 1)`,
        ),
      )
      .returning({ agentId: channels.agentId });
    return taken[0]?.agentId ?? null;
  } catch (e) {
    if (isSlackDefaultUniqueViolation(e)) return null;
    throw e;
  }
}

class NoSuchBinding extends Error {}

export function setSlackChannelDefault(db: Db) {
  return async (agentId: string, slackChannelId: string): Promise<boolean> => {
    try {
      await db.transaction(async (tx) => {
        await tx
          .update(channels)
          .set({ config: sql`${channels.config} - 'default'` })
          .where(slackChannelIs(slackChannelId));
        const marked = await tx
          .update(channels)
          .set({ config: MARK_DEFAULT })
          .where(
            and(eq(channels.agentId, agentId), slackChannelIs(slackChannelId)),
          )
          .returning({ agentId: channels.agentId });
        if (marked.length === 0) throw new NoSuchBinding();
      });
      return true;
    } catch (e) {
      if (e instanceof NoSuchBinding || isSlackDefaultUniqueViolation(e))
        return false;
      throw e;
    }
  };
}

export interface SlackBoundConversation {
  id: string;
  teamId: string;
  customEmoji?: string[] | null;
  history?: true;
  postOnly?: true;
}

type SlackBoundConversationConfig = {
  slackChannelId: string;
  teamId?: string;
  customEmoji?: string[] | null;
  history?: boolean;
  postOnly?: boolean;
};

export function findSlackChannelsByAgent(db: Db) {
  return async (agentId: string): Promise<SlackBoundConversation[]> => {
    const rows = await db
      .select({ config: channels.config })
      .from(channels)
      .where(
        and(
          eq(channels.agentId, agentId),
          eq(channels.type, ChannelType.Slack),
        ),
      )
      .orderBy(sql`${channels.config}->>'slackChannelId'`);
    return rows
      .map((r) => r.config as Partial<SlackBoundConversationConfig>)
      .filter((c): c is SlackBoundConversationConfig => !!c.slackChannelId)
      .map((c) => ({
        id: c.slackChannelId,
        teamId: c.teamId ?? "",
        ...(c.customEmoji ? { customEmoji: c.customEmoji } : {}),
        ...(c.history === true ? { history: true as const } : {}),
        ...(c.postOnly === true ? { postOnly: true as const } : {}),
      }));
  };
}

export function deleteSlackChannelByAgent(db: Db, owner: string) {
  return async (agentId: string, slackChannelId: string): Promise<boolean> => {
    const deleted = await db
      .delete(channels)
      .where(
        and(
          eq(channels.agentId, agentId),
          eq(channels.owner, owner),
          eq(channels.type, ChannelType.Slack),
          sql`${channels.config}->>'slackChannelId' = ${slackChannelId}`,
        ),
      )
      .returning({ agentId: channels.agentId });
    return deleted.length > 0;
  };
}
