import { sql } from "drizzle-orm";
import {
  pgTable,
  pgEnum,
  text,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
  timestamp,
  date,
  boolean,
  bigint,
  integer,
  customType,
  unique,
  smallint,
  check,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const activityOutcomeEnum = pgEnum("activity_outcome", [
  "success",
  "failure",
]);

export const channels = pgTable(
  "channels",
  {
    agentId: text("agent_id").notNull(),
    owner: text("owner").notNull(),
    type: text("type").notNull(),
    config: jsonb("config").notNull(),
    /* UNIT_BOUNDARY_DESCRIPTION: the profile a channel's turns run on; null
     * keeps the pre-profile chain (the agent's channel pair, else its chat
     * pair), so a channel that predates profiles keeps running as it did. */
    profileId: text("profile_id").references(() => profiles.id, {
      onDelete: "restrict",
    }),
    /* UNIT_BOUNDARY_DESCRIPTION: the rest of the chat default's two slots, so a binding runs on what a chat starts on: values of its own in place of the profile, and a subagent profile or values; neither subagent column is the agent picking. */
    sessionPair: jsonb("session_pair"),
    platformSubagentProfile: text("platform_subagent_profile").references(
      () => profiles.id,
      { onDelete: "restrict" },
    ),
    platformSubagentSettings: jsonb("platform_subagent_settings"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("channels_agent_type_idx").on(table.agentId, table.type),
    check(
      "channels_session_pair_xor_profile",
      sql`${table.profileId} is null or ${table.sessionPair} is null`,
    ),
    check(
      "channels_platform_subagent_xor_profile",
      sql`${table.platformSubagentProfile} is null or ${table.platformSubagentSettings} is null`,
    ),
    uniqueIndex("channels_slack_agent_channel_idx")
      .on(
        table.agentId,
        sql`coalesce(${table.config}->>'teamId', '')`,
        sql`(${table.config}->>'slackChannelId')`,
      )
      .where(sql`${table.type} = 'slack'`),
    uniqueIndex("channels_slack_default_agent_idx")
      .on(
        sql`coalesce(${table.config}->>'teamId', '')`,
        sql`(${table.config}->>'slackChannelId')`,
      )
      .where(
        sql`${table.type} = 'slack' AND ${table.config}->>'default' = 'true'`,
      ),
  ],
);

export const identityLinks = pgTable(
  "identity_links",
  {
    provider: text("provider").notNull(),
    externalUserId: text("external_user_id").notNull(),
    keycloakSub: text("keycloak_sub").notNull(),
    teamId: text("team_id"),
    /* UNIT_BOUNDARY_DESCRIPTION: how the link was proven — `oauth` by a
     * Keycloak sign-in, `email` by a pairing that only looked the person up in
     * a trusted workspace. An email link inserts only and never moves a
     * workspace; an OAuth sign-in promotes it. */
    source: text("source").notNull().default("oauth"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.externalUserId] })],
);

export const slackCredentialStateEnum = pgEnum("slack_credential_state", [
  "active",
  "rejected",
]);

export const slackInstalls = pgTable("slack_installs", {
  teamId: text("team_id").primaryKey(),
  teamName: text("team_name"),
  /* UNIT_BOUNDARY_DESCRIPTION: the Slack organization the install handshake
   * said the workspace belongs to, null for a standalone app, a workspace whose
   * install predates this column, or the Helm token import. Anything that pairs
   * a person to a workspace compares it, and an unknown one on either side
   * refuses rather than guesses. */
  enterpriseId: text("enterprise_id"),
  secretPath: text("secret_path").notNull(),
  secretField: text("secret_field").notNull(),
  installedBy: text("installed_by"),
  credentialState: slackCredentialStateEnum("credential_state")
    .notNull()
    .default("active"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const slackDmBridgeStateEnum = pgEnum("slack_dm_bridge_state", [
  "active",
  "revoking",
  "revoked",
]);

/* UNIT_BOUNDARY_DESCRIPTION: what the DM Bridge did, so that undoing it never
 * depends on live Slack lookups or on state another path may have deleted. The
 * row names the exact destination it settled — agent, workspace, DM, person —
 * and its state is what stops turns and delivery after a revoke, including a
 * revoke that a failure left half done. */
export const slackDmBridges = pgTable(
  "slack_dm_bridges",
  {
    agentId: text("agent_id").notNull(),
    teamId: text("team_id").notNull(),
    dmChannelId: text("dm_channel_id").notNull(),
    ownerSub: text("owner_sub").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    state: slackDmBridgeStateEnum("state").notNull().default("active"),
    /* UNIT_BOUNDARY_DESCRIPTION: every connect opens a new generation, so a
     * revoke that started before it can tell it has been superseded and stop
     * instead of deleting what the person reconnected. */
    generation: integer("generation").notNull().default(1),
    /* UNIT_BOUNDARY_DESCRIPTION: the greeting is claimed before it is sent and
     * recorded when Slack took it, so a crash mid-post strands a claim that a
     * later connect may take over once it goes stale, and a recorded post is
     * never repeated. */
    helloClaimedAt: timestamp("hello_claimed_at", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: the claim's own identity. Recording or
     * releasing the greeting applies only with the token this claim returned,
     * so a slow or superseded sender cannot overwrite the bookkeeping of the
     * attempt that replaced it. */
    helloClaimToken: text("hello_claim_token"),
    helloPostedAt: timestamp("hello_posted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.agentId, table.teamId, table.dmChannelId],
    }),
    index("slack_dm_bridges_owner_idx").on(table.ownerSub),
    index("slack_dm_bridges_dm_idx").on(table.teamId, table.dmChannelId),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: a person who pressed Disconnect in their DM with
 * the app, so that nothing pairs them again by their mailbox: the silent
 * pairing, the one-click proof and an explicit connect all refuse while this
 * row exists, and only a completed Get started bind removes it. Its key is the
 * workspace and the Slack user, which is what those three checks read. */
export const slackDmOptOuts = pgTable(
  "slack_dm_opt_outs",
  {
    teamId: text("team_id").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.slackUserId] })],
);

export const slackIgnoredApps = pgTable(
  "slack_ignored_apps",
  {
    channelId: text("channel_id").notNull(),
    botId: text("bot_id").notNull(),
    name: text("name").notNull(),
    ignoredBy: text("ignored_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.botId] })],
);

export const slackLoopGuardDrops = pgTable("slack_loop_guard_drops", {
  channelId: text("channel_id").primaryKey(),
  dropped: integer("dropped").notNull(),
  lastDroppedAt: timestamp("last_dropped_at", {
    withTimezone: true,
  }).notNull(),
  recent: jsonb("recent")
    .$type<
      { at: string; thread: boolean; sender: "agent" | "app"; name: string }[]
    >()
    .notNull(),
});

/* UNIT_BOUNDARY_DESCRIPTION: what decides whether a person in Slack still gets
 * the note that an untagged reply did not reach the Agent: when they first
 * used the platform in Slack, when they last got the note, and when they
 * stopped needing it. A person is keyed by the same keyed hash of their Slack
 * user id that the activity log uses, so no raw Slack id is stored here. */
export const slackUntaggedReplyNotes = pgTable("slack_untagged_reply_notes", {
  actorHash: text("actor_hash").primaryKey(),
  firstUsedAt: timestamp("first_used_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastNotedAt: timestamp("last_noted_at", { withTimezone: true }),
  graduatedAt: timestamp("graduated_at", { withTimezone: true }),
});

/* UNIT_BOUNDARY_DESCRIPTION: a Slack thread an Agent's Session started with
 * start_thread, so every message in it reaches that Session as a turn of its
 * own. A thread has at most one owner across the install. The row lives in
 * the platform, not the Agent, so a reply is routed without waking the Agent
 * to list its Sessions, and a restart keeps it. `deliveredUpTo` is the newest
 * message the Session was handed, the boundary a later turn catches up from. */
export const slackOwnedThreads = pgTable(
  "slack_owned_threads",
  {
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    teamId: text("team_id").notNull(),
    agentId: text("agent_id").notNull(),
    sessionId: text("session_id").notNull(),
    firstLine: text("first_line").notNull(),
    deliveredUpTo: text("delivered_up_to").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.threadTs] }),
    index("slack_owned_threads_session_idx").on(table.agentId, table.sessionId),
  ],
);

export const ownerRequestCards = pgTable(
  "owner_request_cards",
  {
    id: text("id").primaryKey(),
    ownerSub: text("owner_sub").notNull(),
    agentId: text("agent_id").notNull(),
    teamId: text("team_id").notNull(),
    kind: text("kind").notNull(),
    dmChannel: text("dm_channel"),
    messageTs: text("message_ts"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    threads: jsonb("threads").notNull().default([]),
    /* UNIT_BOUNDARY_DESCRIPTION: the request ids of each answer button of the
     * card's last drawing, by the short key the button's value carries, so a
     * click answers exactly the requests the card showed and a value stays
     * within Slack's 2,000 characters. */
    buttons: jsonb("buttons").notNull().default({}),
    /* UNIT_BOUNDARY_DESCRIPTION: the agent's display name at the card's last
     * drawing, so the card can still name the agent once a deletion removed
     * the agent's own record. */
    agentName: text("agent_name"),
    lastChange: timestamp("last_change", { withTimezone: true })
      .defaultNow()
      .notNull(),
    sealedAt: timestamp("sealed_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("owner_request_cards_open_idx")
      .on(table.ownerSub, table.agentId, table.teamId, table.kind)
      .where(
        sql`closed_at IS NULL AND sealed_at IS NULL AND kind IN ('turn', 'background')`,
      ),
    index("owner_request_cards_owner_idx").on(table.ownerSub, table.closedAt),
  ],
);

export const ownerRequestCardItems = pgTable(
  "owner_request_card_items",
  {
    cardId: text("card_id")
      .notNull()
      .references(() => ownerRequestCards.id, { onDelete: "cascade" }),
    requestKind: text("request_kind").notNull(),
    requestId: text("request_id").notNull(),
    host: text("host"),
    state: text("state").notNull().default("waiting"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.cardId, table.requestId] }),
    index("owner_request_card_items_request_idx").on(table.requestId),
  ],
);

export const ownerRequestDismissals = pgTable(
  "owner_request_dismissals",
  {
    ownerSub: text("owner_sub").notNull(),
    agentId: text("agent_id").notNull(),
    host: text("host").notNull(),
    until: timestamp("until", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerSub, table.agentId, table.host] }),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: the request ids each answer button of an owner's
 * `/approvals` list names, by the short key the button's value carries. The
 * list is a private message with no card behind it, so its drawings are kept
 * per owner for a day; a click answers exactly the requests the list showed. */
export const ownerRequestListButtons = pgTable(
  "owner_request_list_buttons",
  {
    ownerSub: text("owner_sub").notNull(),
    key: text("key").notNull(),
    requestIds: jsonb("request_ids").notNull(),
    drawnAt: timestamp("drawn_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.ownerSub, table.key] })],
);

export const telegramConversations = pgTable(
  "telegram_conversations",
  {
    conversationId: text("conversation_id").primaryKey(),
    agentId: text("agent_id").notNull(),
    authorizedBy: text("authorized_by").notNull(),
    ambient: boolean("ambient").notNull().default(false),
    /* UNIT_BOUNDARY_DESCRIPTION: the profile a chat's turns run on (D91), kept
     * on the binding as a Slack channel keeps it on its own row; null is a chat
     * bound before profiles, which follows the agent's default as it always
     * did. */
    profileId: text("profile_id").references(() => profiles.id, {
      onDelete: "restrict",
    }),
    /* UNIT_BOUNDARY_DESCRIPTION: the rest of the chat default's two slots, so a binding runs on what a chat starts on: values of its own in place of the profile, and a subagent profile or values; neither subagent column is the agent picking. */
    sessionPair: jsonb("session_pair"),
    platformSubagentProfile: text("platform_subagent_profile").references(
      () => profiles.id,
      { onDelete: "restrict" },
    ),
    platformSubagentSettings: jsonb("platform_subagent_settings"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("telegram_conversations_agent_idx").on(table.agentId),
    check(
      "telegram_conversations_session_pair_xor_profile",
      sql`${table.profileId} is null or ${table.sessionPair} is null`,
    ),
    check(
      "telegram_conversations_platform_subagent_xor_profile",
      sql`${table.platformSubagentProfile} is null or ${table.platformSubagentSettings} is null`,
    ),
  ],
);

export const egressRules = pgTable(
  "egress_rules",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    host: text("host").notNull(),
    port: integer("port"),
    method: text("method").notNull(),
    pathPattern: text("path_pattern").notNull(),
    verdict: text("verdict").notNull(),
    decidedBy: text("decided_by").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    status: text("status").notNull().default("active"),
    source: text("source").notNull().default("manual"),
    presetSource: text("preset_source"),
  },
  (table) => [
    uniqueIndex("egress_rules_lookup_idx")
      .on(
        table.agentId,
        table.host,
        sql`coalesce(${table.port}, 0)`,
        table.method,
        table.pathPattern,
      )
      .where(sql`${table.status} = 'active'`),
    index("egress_rules_source_idx")
      .on(table.source)
      .where(sql`${table.status} = 'active' AND ${table.source} != 'manual'`),
  ],
);

export const webSearchRules = pgTable(
  "web_search_rules",
  {
    agentId: text("agent_id").primaryKey(),
    verdict: text("verdict").notNull(),
    decidedBy: text("decided_by").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "web_search_rules_verdict",
      sql`${table.verdict} IN ('allow', 'deny')`,
    ),
  ],
);

export const pendingApprovals = pgTable(
  "pending_approvals",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    agentId: text("agent_id").notNull(),
    ownerSub: text("owner_sub").notNull(),
    sessionId: text("session_id"),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    verdict: text("verdict"),
    decidedBy: text("decided_by"),
    status: text("status").notNull().default("pending"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    ownerRoute: text("owner_route"),
  },
  (table) => [
    index("pending_approvals_owner_status_idx").on(
      table.ownerSub,
      table.status,
    ),
    index("pending_approvals_agent_status_idx").on(table.agentId, table.status),
    index("pending_approvals_undelivered_idx")
      .on(table.resolvedAt)
      .where(sql`status = 'resolved' AND delivered_at IS NULL`),
    index("pending_approvals_route_status_idx").on(
      table.ownerRoute,
      table.status,
      table.createdAt,
    ),
  ],
);

export const skillSources = pgTable(
  "skill_sources",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    gitUrl: text("git_url").notNull(),
    path: text("path"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("skill_sources_owner_git_url_path_idx").on(
      table.owner,
      table.gitUrl,
      sql`coalesce(${table.path}, '')`,
    ),
    index("skill_sources_owner_idx").on(table.owner),
  ],
);

export const skillSets = pgTable(
  "skill_sets",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    skills: jsonb("skills").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("skill_sets_owner_name_idx").on(table.owner, table.name),
    index("skill_sets_owner_idx").on(table.owner),
  ],
);

export const agentSkills = pgTable(
  "agent_skills",
  {
    agentId: text("agent_id").notNull(),
    source: text("source").notNull(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    contentHash: text("content_hash"),
    path: text("path"),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.source, table.name] }),
    index("agent_skills_agent_idx").on(table.agentId),
  ],
);

export const agentHiddenSkillSources = pgTable(
  "agent_hidden_skill_sources",
  {
    agentId: text("agent_id").notNull(),
    gitUrl: text("git_url").notNull(),
    path: text("path").notNull().default(""),
    hiddenAt: timestamp("hidden_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.gitUrl, table.path] }),
  ],
);

export const starterKitCatalogEntries = pgTable(
  "starter_kit_catalog_entries",
  {
    catalog: text("catalog").notNull(),
    kitId: text("kit_id").notNull(),
    version: text("version").notNull(),
    source: text("source").notNull(),
    kit: jsonb("kit").notNull(),
    bundledSkills: jsonb("bundled_skills"),
    publisher: jsonb("publisher"),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.catalog, table.kitId] })],
);

export const activityEvents = pgTable(
  "activity_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    actorSub: text("actor_sub"),
    agentId: text("agent_id"),
    surface: text("surface"),
    outcome: activityOutcomeEnum("outcome").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("activity_events_type_occurred_idx").on(table.type, table.occurredAt),
    index("activity_events_actor_occurred_idx")
      .on(table.actorSub, table.occurredAt)
      .where(sql`${table.actorSub} IS NOT NULL`),
    index("activity_events_surface_occurred_idx").on(
      table.surface,
      table.occurredAt,
    ),
    uniqueIndex("activity_events_auth_dedup_idx")
      .on(
        table.actorSub,
        table.surface,
        sql`date_trunc('day', ${table.occurredAt} AT TIME ZONE 'UTC')`,
      )
      .where(sql`${table.type} = 'auth'`),
    uniqueIndex("activity_events_relay_dedup_idx")
      .on(
        table.actorSub,
        table.agentId,
        sql`(${table.payload} ->> 'relay')`,
        sql`date_trunc('day', ${table.occurredAt} AT TIME ZONE 'UTC')`,
      )
      .where(sql`${table.type} = 'relay_attached'`),
    uniqueIndex("activity_events_entry_point_dedup_idx")
      .on(table.actorSub, table.type)
      .where(sql`${table.type} = 'entry_point_chosen'`),
    uniqueIndex("activity_events_agent_oom_dedup_idx")
      .on(
        table.agentId,
        sql`(${table.payload} ->> 'restarts')`,
        sql`date_trunc('day', ${table.occurredAt} AT TIME ZONE 'UTC')`,
      )
      .where(sql`${table.type} = 'agent_oom'`),
  ],
);

export const actorRoles = pgTable("actor_roles", {
  actorSub: text("actor_sub").primaryKey(),
  isCore: boolean("is_core").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const uiEvents = pgTable(
  "ui_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    actorSub: text("actor_sub").notNull(),
    tab: text("tab").notNull(),
    build: text("build").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    route: text("route").notNull(),
    element: text("element"),
    signal: text("signal"),
    flow: text("flow"),
    step: text("step"),
    durationMs: integer("duration_ms"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("ui_events_occurred_idx").on(table.occurredAt),
    index("ui_events_tab_seq_idx").on(table.tab, table.seq),
  ],
);

export const externalActorLinks = pgTable(
  "external_actor_links",
  {
    provider: text("provider").notNull(),
    externalActorHash: text("external_actor_hash").notNull(),
    actorSub: text("actor_sub").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.externalActorHash] }),
  ],
);

export const profiles = pgTable(
  "profiles",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    harness: text("harness").notNull(),
    providerTemplate: text("provider_template").notNull(),
    model: text("model").notNull(),
    /* UNIT_BOUNDARY_DESCRIPTION: the platform sub-agent the profile names, as a
     * provider template and a model of it; a slot following the profile
     * resolves to it while its own sub-agent slot is empty, and both null is
     * "Same as agent" (D193B). */
    subagentProviderTemplate: text("subagent_provider_template"),
    subagentModel: text("subagent_model"),
    settings: jsonb("settings").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("profiles_owner_name_idx").on(table.owner, table.name),
    index("profiles_owner_idx").on(table.owner),
    check(
      "profiles_subagent_xor_template",
      sql`(${table.subagentProviderTemplate} is null) = (${table.subagentModel} is null)`,
    ),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: the default for new agents an owner chose, a
 * profile or values of their own, never both; a new agent's chat default is
 * initialised from it. Deleting the profile removes the row, and new agents
 * then start on the base default. */
export const newAgentDefaults = pgTable(
  "profile_defaults",
  {
    owner: text("owner").primaryKey(),
    profileId: text("profile_id").references(() => profiles.id, {
      onDelete: "cascade",
    }),
    sessionPair: jsonb("session_pair"),
  },
  (table) => [
    check(
      "profile_defaults_profile_xor_pair",
      sql`(${table.profileId} is null) <> (${table.sessionPair} is null)`,
    ),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    ownerSub: text("owner_sub").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    runtimeProtocolVersion: text("runtime_protocol_version"),
    runtimeCapabilities: jsonb("runtime_capabilities"),
    runtimeLastHelloAt: timestamp("runtime_last_hello_at", {
      withTimezone: true,
    }),
    runtimeAgentVersion: text("runtime_agent_version"),
    harnessConfigSnapshot: jsonb("harness_config_snapshot"),
    sessionPair: jsonb("session_pair"),
    channelSessionPair: jsonb("channel_session_pair"),
    scheduledSessionPair: jsonb("scheduled_session_pair"),
    toolApproval: text("tool_approval"),
    sessionProfile: text("session_profile").references(() => profiles.id, {
      onDelete: "restrict",
    }),
    platformSubagentProfile: text("platform_subagent_profile").references(
      () => profiles.id,
      { onDelete: "restrict" },
    ),
    platformSubagentSettings: jsonb("platform_subagent_settings"),
    defaultModelNote: jsonb("default_model_note"),
    skillsSnapshot: jsonb("skills_snapshot"),
    onboardingChecklist: jsonb("onboarding_checklist"),
    starterKit: text("starter_kit"),
    onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
    spawnedByAgentId: text("spawned_by_agent_id"),
  },
  (table) => [
    index("agents_owner_idx").on(table.ownerSub),
    /* UNIT_BOUNDARY_DESCRIPTION: each slot of the chat default is a profile reference or values of its own, never both, so no reader has to decide which one wins. */
    check(
      "agents_session_pair_xor_profile",
      sql`${table.sessionProfile} is null or ${table.sessionPair} is null`,
    ),
    check(
      "agents_platform_subagent_xor_profile",
      sql`${table.platformSubagentProfile} is null or ${table.platformSubagentSettings} is null`,
    ),
  ],
);

export const harnessConfigResets = pgTable(
  "harness_config_resets",
  {
    reset: text("reset").notNull(),
    agentId: text("agent_id").notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.reset, table.agentId] })],
);

export const agentSessions = pgTable(
  "agent_sessions",
  {
    agentId: text("agent_id").notNull(),
    sessionId: text("session_id").notNull(),
    mode: text("mode").notNull(),
    type: text("type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    reportedAt: timestamp("reported_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.sessionId] }),
    index("agent_sessions_created_idx").on(table.createdAt),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: the owner's answer to the platform's offer of a
 * cost review for an Agent: accepted, which is final, or dismissed by Later,
 * which hides the offer only until `decided_at` is old enough. */
export const agentCostReviews = pgTable("agent_cost_reviews", {
  agentId: text("agent_id").primaryKey(),
  decision: text("decision").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/* UNIT_BOUNDARY_DESCRIPTION: the Schedules the platform gave a person's
 * assistant, one row per person and kind: the Agent, the Schedule, and the
 * last alert a run of it raised. A new kind of default Schedule adds rows
 * here, not a table. A row with no `reported_at` has not reported yet, and
 * empty `items` say the last run found nothing to tell. `level` is how much
 * the person chose a run to do, in the kind's own words; a row from before
 * the choice existed has none and runs at the kind's default. */
export const assistantSchedules = pgTable(
  "assistant_schedules",
  {
    owner: text("owner").notNull(),
    kind: text("kind").notNull(),
    agentId: text("agent_id").notNull(),
    scheduleId: text("schedule_id"),
    level: text("level"),
    items: jsonb("items")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.kind] }),
    index("assistant_schedules_agent_idx").on(table.agentId),
  ],
);

export const agentEnv = pgTable(
  "agent_env",
  {
    agentId: text("agent_id").notNull(),
    name: text("name").notNull(),
    value: text("value").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.name] }),
    index("agent_env_agent_idx").on(table.agentId),
  ],
);

export const environments = pgTable(
  "environments",
  {
    agentId: text("agent_id").primaryKey(),
    owningAgentId: text("owning_agent_id").notNull(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    host: text("host").notNull(),
    endpoints: jsonb("endpoints")
      .$type<{ name: string; port: number; ready?: string }[]>()
      .notNull(),
    access: jsonb("access").$type<string[] | null>(),
    // UNIT_BOUNDARY_DESCRIPTION: when the expiry sweep deletes the Environment; null when its owner or Owning Agent keeps it with no expiry.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("environments_owning_agent_idx").on(table.owningAgentId),
    uniqueIndex("environments_host_idx").on(table.host),
    uniqueIndex("environments_owning_agent_name_idx").on(
      table.owningAgentId,
      table.name,
    ),
    index("environments_expires_at_idx").on(table.expiresAt),
  ],
);

// UNIT_BOUNDARY_DESCRIPTION: the Agent Environment Members of each Agent: one row per email its owner or an Agent Editor names, who may open every Environment of that Agent.
export const agentEnvironmentMembers = pgTable(
  "agent_environment_members",
  {
    owningAgentId: text("owning_agent_id").notNull(),
    email: text("email").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owningAgentId, table.email] }),
    index("agent_environment_members_email_idx").on(table.email),
  ],
);

// UNIT_BOUNDARY_DESCRIPTION: the Environment Members of each Environment: one row per email its owner adds to that one Environment, on top of its Agent's members.
export const environmentMembers = pgTable(
  "environment_members",
  {
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.agentId, { onDelete: "cascade" }),
    email: text("email").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.email] }),
    index("environment_members_email_idx").on(table.email),
  ],
);

// UNIT_BOUNDARY_DESCRIPTION: the Agents, of any owner, an owner or an Agent Editor names on an Agent's page to open every Environment of that Agent, beside its people. A row per Agent id; an Agent's rows go when it is deleted, whichever side of the row it is.
export const agentEnvironmentAgentMembers = pgTable(
  "agent_environment_agent_members",
  {
    owningAgentId: text("owning_agent_id").notNull(),
    memberAgentId: text("member_agent_id").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owningAgentId, table.memberAgentId] }),
    index("agent_environment_agent_members_member_idx").on(table.memberAgentId),
  ],
);

// UNIT_BOUNDARY_DESCRIPTION: the Agents, of any owner, the owner adds to one Environment in its Share dialog, beside its people.
export const environmentAgentMembers = pgTable(
  "environment_agent_members",
  {
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.agentId, { onDelete: "cascade" }),
    memberAgentId: text("member_agent_id").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.memberAgentId] }),
    index("environment_agent_members_member_idx").on(table.memberAgentId),
  ],
);

// UNIT_BOUNDARY_DESCRIPTION: when an Agent last opened an Environment through the gate, at most once a minute, so its owner sees whether a listed Agent uses its access. Goes with the Environment and with the Agent.
export const environmentAgentVisits = pgTable(
  "environment_agent_visits",
  {
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.agentId, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.agentId] }),
    index("environment_agent_visits_agent_idx").on(table.agentId),
  ],
);

// UNIT_BOUNDARY_DESCRIPTION: each Agent's Agent Key, as a hash only: the credential its gateway sends to the Environment gate, which reads the Agent from it. One per Agent at most, written while the Agent carries the platform's Environments rule and removed with it and with the Agent. The plaintext lives only in the Agent's gateway Secret.
export const agentKeys = pgTable(
  "agent_keys",
  {
    agentId: text("agent_id").primaryKey(),
    ownerSub: text("owner_sub").notNull(),
    hash: text("hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex("agent_keys_hash_idx").on(table.hash)],
);

// UNIT_BOUNDARY_DESCRIPTION: no longer read or written; agent_environment_members holds the list. Kept for one release, with environments.access, so a rollback still finds them.
export const environmentAccessLists = pgTable("environment_access_lists", {
  owningAgentId: text("owning_agent_id").primaryKey(),
  owner: text("owner").notNull(),
  emails: jsonb("emails").$type<string[]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const agentEditors = pgTable(
  "agent_editors",
  {
    agentId: text("agent_id").notNull(),
    email: text("email").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.email] }),
    index("agent_editors_email_idx").on(table.email),
  ],
);

export const agentChatFormPreferences = pgTable("agent_chat_form_preferences", {
  agentId: text("agent_id").primaryKey(),
  preferences: jsonb("preferences").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/* UNIT_BOUNDARY_DESCRIPTION: the Agents whose owner lets the sub-agents and Environments they launch have network access of their own, wider than the Agent's: one row per Agent with the toggle on, none with it off. A child is bound by the row of the root Agent of its launch chain, never by one of its own. */
export const agentChildEgressGrants = pgTable("agent_child_egress_grants", {
  agentId: text("agent_id").primaryKey(),
  grantedBy: text("granted_by").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const agentPublicProfiles = pgTable("agent_public_profiles", {
  agentId: text("agent_id").primaryKey(),
  name: text("name").notNull(),
  ownerSub: text("owner_sub").notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const termsAcceptances = pgTable(
  "terms_acceptances",
  {
    sub: text("sub").notNull(),
    version: text("version").notNull(),
    hash: text("hash").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.sub, table.version] })],
);

export const agentSkillPublishes = pgTable(
  "agent_skill_publishes",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    skillName: text("skill_name").notNull(),
    sourceId: text("source_id").notNull(),
    sourceName: text("source_name").notNull(),
    sourceGitUrl: text("source_git_url").notNull(),
    prUrl: text("pr_url").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    prState: text("pr_state"),
    prStateCheckedAt: timestamp("pr_state_checked_at", { withTimezone: true }),
    prEtag: text("pr_etag"),
    prStateCheckFailures: integer("pr_state_check_failures")
      .notNull()
      .default(0),
  },
  (table) => [index("agent_skill_publishes_agent_idx").on(table.agentId)],
);

export const connections = pgTable(
  "connections",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    templateId: text("template_id").notNull(),
    name: text("name").notNull(),
    inputs: jsonb("inputs").notNull(),
    auth: jsonb("auth").notNull(),
    contributions: jsonb("contributions").notNull(),
    /* UNIT_BOUNDARY_DESCRIPTION: what the owner lets an Agent do with the tools of an MCP Connection: its tool mode, and the tools the api-server read from the server. Null on a Connection that is not an MCP Connection, and on one made before the column, which takes its Template's default mode. */
    toolAccess: jsonb("tool_access"),
    parentId: text("parent_id").references((): AnyPgColumn => connections.id, {
      onDelete: "cascade",
    }),
    isParent: boolean("is_parent").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("connections_owner_idx").on(table.owner),
    index("connections_parent_idx").on(table.parentId),
    uniqueIndex("connections_owner_name_unique_idx").on(
      table.owner,
      table.name,
      table.isParent,
    ),
    check(
      "connections_parent_has_no_parent",
      sql`NOT (${table.isParent} AND ${table.parentId} IS NOT NULL)`,
    ),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: what a child Agent (a sub-agent or an Environment) takes from the Agent that launched it, chosen once at launch: its connections (`parent`, the parent's grants mirrored live, revokes included; `subset`, the ones named, copied once; `none`) and its egress (`parent`, the root's rules, live). A child without a row is one launched before the choice existed, whose grants are its own. */
export const agentInheritance = pgTable(
  "agent_inheritance",
  {
    agentId: text("agent_id").primaryKey(),
    parentAgentId: text("parent_agent_id").notNull(),
    connectionsFrom: text("connections_from").notNull(),
    egressFrom: text("egress_from").notNull().default("parent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("agent_inheritance_parent_idx").on(table.parentAgentId)],
);

/* UNIT_BOUNDARY_DESCRIPTION: which Agent is whose sub-agent: one row per sub-agent, naming its parent, written before the sub-agent exists and never changed. The key allows one parent at most. The table's own guard, in the migration that makes it, refuses any update, a parent that is itself a sub-agent, and a sub-agent that already is a parent, so sub-agents are one level deep whichever code writes here. The role `parentAgent` and the reach of the parent's editors come from this row alone, never from a launch link or an inheritance record. */
export const agentParents = pgTable(
  "agent_parents",
  {
    agentId: text("agent_id").primaryKey(),
    parentAgentId: text("parent_agent_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("agent_parents_parent_idx").on(table.parentAgentId),
    check(
      "agent_parents_not_its_own_parent",
      sql`${table.agentId} <> ${table.parentAgentId}`,
    ),
  ],
);

export const connectionGrants = pgTable(
  "connection_grants",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    preferred: boolean("preferred").notNull().default(false),
    toolAccess: jsonb("tool_access"),
    /* UNIT_BOUNDARY_DESCRIPTION: the Agent's own scope on a GitHub or platform Connection: the repositories and permissions, or the platform's reach. Null: the grant uses the Connection's own credential, as before. */
    scope: jsonb("scope"),
    /* UNIT_BOUNDARY_DESCRIPTION: which derived credential of the Connection matches `scope`, so its gateway sends that one and never the Connection's own. Written with `scope`; null with it. */
    derivedKey: text("derived_key"),
    /* UNIT_BOUNDARY_DESCRIPTION: the Slack channel ids the Agent may read through this grant, when its owner limited the grant to some channels. Null: no limit. It is its own column and not part of `tool_access`, so a tool mode or tool access written afterwards never lifts it. */
    channelLimit: jsonb("channel_limit"),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.agentId] }),
    index("connection_grants_agent_idx").on(table.agentId),
  ],
);

export const satellites = pgTable(
  "satellites",
  {
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("tools"),
    filesWritable: boolean("files_writable").notNull().default(false),
    description: text("description"),
    host: text("host"),
    maxConcurrent: integer("max_concurrent").notNull(),
    tools: jsonb("tools").notNull(),
    nextSequence: integer("next_sequence").notNull().default(1),
    incarnation: uuid("incarnation").notNull().defaultRandom(),
    draining: boolean("draining").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.name] })],
);

export const satelliteGrants = pgTable(
  "satellite_grants",
  {
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    agentId: text("agent_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.name, table.agentId] }),
    index("satellite_grants_agent_idx").on(table.agentId),
  ],
);

export const satelliteJobs = pgTable(
  "satellite_jobs",
  {
    owner: text("owner").notNull(),
    satellite: text("satellite").notNull(),
    sequence: integer("sequence").notNull(),
    agentId: text("agent_id").notNull(),
    tool: text("tool").notNull(),
    args: jsonb("args").notNull(),
    status: text("status").notNull(),
    isError: boolean("is_error").notNull().default(false),
    exitCode: integer("exit_code"),
    output: text("output"),
    images: jsonb("images"),
    truncated: boolean("truncated").notNull().default(false),
    reason: text("reason"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    cancelSentAt: timestamp("cancel_sent_at", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: Retired with the per-Job satellite file
     * transfer, and kept because a released api-server still selects them, so a
     * drop would break an image rollback. Drop them in a later release. */
    transferTokenHash: text("transfer_token_hash"),
    transferDirection: text("transfer_direction"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    wokeAt: timestamp("woke_at", { withTimezone: true }),
    awaitedUntil: timestamp("awaited_until", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.satellite, table.sequence] }),
    index("satellite_jobs_dispatch_idx").on(
      table.owner,
      table.satellite,
      table.status,
    ),
    index("satellite_jobs_agent_idx").on(table.agentId),
    index("satellite_jobs_lease_idx").on(table.leaseUntil),
  ],
);

export const runtimeStateOutbox = pgTable(
  "runtime_state_outbox",
  {
    agentId: text("agent_id").primaryKey(),
    version: bigint("version", { mode: "number" }).notNull().default(0),
    lastEnqueuedAt: timestamp("last_enqueued_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
    lastSettledVersion: bigint("last_settled_version", { mode: "number" })
      .notNull()
      .default(0),
    lastAppliedVersion: bigint("last_applied_version", { mode: "number" })
      .notNull()
      .default(0),
    lastAppliedHash: text("last_applied_hash"),
    lastAppliedAt: timestamp("last_applied_at", { withTimezone: true }),
    applyFailures: jsonb("apply_failures")
      .notNull()
      .default(sql`'[]'::jsonb`),
    applyAttempts: integer("apply_attempts").notNull().default(0),
    droppedContributionKinds: jsonb("dropped_contribution_kinds")
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (table) => [
    index("runtime_state_outbox_retry_idx")
      .on(table.applyAttempts)
      .where(
        sql`${table.applyFailures} <> '[]'::jsonb OR ${table.lastSettledVersion} < ${table.version}`,
      ),
  ],
);

export const runtimeEvents = pgTable(
  "runtime_events",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
  },
  (table) => [
    index("runtime_events_agent_pending_idx")
      .on(table.agentId, table.version)
      .where(sql`${table.dispatchedAt} IS NULL`),
    index("runtime_events_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.dispatchedAt} IS NULL`),
    /* UNIT_BOUNDARY_DESCRIPTION: the harness-config dedupe timestamp is read
     * from this Agent's retained events, dispatched ones included. */
    index("runtime_events_harness_config_idx")
      .on(table.agentId)
      .where(sql`${table.kind} = 'harness-config'`),
  ],
);

export const schedules = pgTable(
  "schedules",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    spec: jsonb("spec").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    nextRun: timestamp("next_run", { withTimezone: true }),
    lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
    lastFiredResult: text("last_fired_result"),
    lastDeclinedAt: timestamp("last_declined_at", { withTimezone: true }),
    declinedCount: integer("declined_count").notNull().default(0),
    lastPrecheckError: text("last_precheck_error"),
    precheckFailedCount: integer("precheck_failed_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("schedules_agent_owner_idx").on(table.agentId, table.owner),
    index("schedules_enabled_idx")
      .on(table.id)
      .where(sql`${table.enabled} = true`),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    ownerSub: text("owner_sub").notNull(),
    name: text("name").notNull(),
    hash: text("hash").notNull(),
    scopes: text("scopes").array().notNull(),
    agentId: text("agent_id"),
    subAgentScopes: text("sub_agent_scopes").array(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
    /* UNIT_BOUNDARY_DESCRIPTION: the key the platform issues to an Agent, which holds everything its `agent` and `parentAgent` roles give, read from the role table on every call, and stores no list of its own. Only the platform's issuer sets it; a key on no Agent, or one that stores a list, never has it. */
    holdsRoles: boolean("holds_roles").notNull().default(false),
  },
  (table) => [
    check(
      "api_keys_holds_roles_stores_no_list",
      sql`NOT ${table.holdsRoles} OR (${table.agentId} IS NOT NULL AND cardinality(${table.scopes}) = 0 AND coalesce(cardinality(${table.subAgentScopes}), 0) = 0)`,
    ),
    uniqueIndex("api_keys_hash_idx").on(table.hash),
    index("api_keys_owner_idx")
      .on(table.ownerSub)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: a key the platform must revoke but could not — the directory was unreachable while its Connection was deleted, or while a failed create was being rolled back. The row outlives the request that gave up on it, so a sweep revokes the key later instead of leaving one live that nothing names. */
export const apiKeyRevocations = pgTable(
  "api_key_revocations",
  {
    keyId: text("key_id").primaryKey(),
    ownerSub: text("owner_sub").notNull(),
    connectionId: text("connection_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("api_key_revocations_owner_idx").on(table.ownerSub),
    index("api_key_revocations_connection_idx").on(table.connectionId),
  ],
);

export const userFeatures = pgTable(
  "user_features",
  {
    owner: text("owner").notNull(),
    feature: text("feature").notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.feature] })],
);

export const gettingStartedChecklists = pgTable("getting_started_checklists", {
  owner: text("owner").primaryKey(),
  dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const avatarUnlocks = pgTable(
  "avatar_unlocks",
  {
    owner: text("owner")
      .notNull()
      .references(() => gettingStartedChecklists.owner, {
        onDelete: "cascade",
      }),
    task: text("task").notNull(),
    character: text("character").notNull(),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    pickedAt: timestamp("picked_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.task] }),
    uniqueIndex("avatar_unlocks_owner_character_idx").on(
      table.owner,
      table.character,
    ),
  ],
);

export const dambledoreProvisioned = pgTable(
  "dambledore_provisioned",
  {
    owner: text("owner").primaryKey(),
    agentId: text("agent_id").notNull(),
    state: text("state").notNull().default("creating"),
    // UNIT_BOUNDARY_DESCRIPTION: nothing reads or writes it any more: #6461 wrote an account's cohort here for the CurveBender notice's audience, and that rule is gone. The column stays because v0.3.0 ships it and reads it, so dropping it would break a rollback to that release.
    legacy: boolean("legacy").notNull().default(false),
    usedAt: timestamp("used_at", { withTimezone: true }),
    resetAt: timestamp("reset_at", { withTimezone: true }),
    firstResultKind: text("first_result_kind"),
    firstResultRef: text("first_result_ref"),
    firstResultAt: timestamp("first_result_at", { withTimezone: true }),
    firstResultCompletedAt: timestamp("first_result_completed_at", {
      withTimezone: true,
    }),
    onboardingEpoch: integer("onboarding_epoch").notNull().default(0),
    welcomedAt: timestamp("welcomed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("dambledore_provisioned_agent_idx").on(table.agentId)],
);

export const sidebarAgentOrder = pgTable(
  "sidebar_agent_order",
  {
    owner: text("owner").notNull(),
    agentId: text("agent_id").notNull(),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.agentId] }),
    index("sidebar_agent_order_agent_idx").on(table.agentId),
  ],
);

export const sessionPins = pgTable(
  "session_pins",
  {
    owner: text("owner").notNull(),
    agentId: text("agent_id").notNull(),
    sessionId: text("session_id").notNull(),
    pinnedAt: timestamp("pinned_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    position: integer("position"),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.agentId, table.sessionId] }),
    index("session_pins_agent_idx").on(table.agentId, table.sessionId),
  ],
);

export const artifactFolders = pgTable(
  "artifact_folders",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("artifact_folders_owner_idx").on(table.owner),
    uniqueIndex("artifact_folders_slug_unique_idx").on(table.slug),
    uniqueIndex("artifact_folders_owner_name_unique_idx").on(
      table.owner,
      table.name,
    ),
  ],
);

export const libraryArtifacts = pgTable(
  "library_artifacts",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    agentId: text("agent_id"),
    folderId: text("folder_id").references(() => artifactFolders.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    icon: text("icon"),
    slug: text("slug").notNull(),
    sourcePath: text("source_path"),
    kind: text("kind").notNull(),
    contentType: text("content_type").notNull(),
    fileName: text("file_name").notNull(),
    storageRef: text("storage_ref").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    version: integer("version").notNull().default(1),
    visibility: text("visibility").notNull().default("private"),
    interactive: boolean("interactive").notNull().default(false),
    /* UNIT_BOUNDARY_DESCRIPTION: what a Session that a prompt from this interactive page opens runs on, in the two slots a channel binding keeps; all four null follows the agent's channel pair. */
    promptProfileId: text("prompt_profile_id").references(() => profiles.id, {
      onDelete: "restrict",
    }),
    promptSessionPair: jsonb("prompt_session_pair"),
    promptSubagentProfile: text("prompt_subagent_profile").references(
      () => profiles.id,
      { onDelete: "restrict" },
    ),
    promptSubagentSettings: jsonb("prompt_subagent_settings"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("library_artifacts_owner_idx").on(table.owner),
    uniqueIndex("library_artifacts_slug_unique_idx").on(table.slug),
    index("library_artifacts_folder_idx").on(table.folderId),
    index("library_artifacts_agent_idx").on(table.agentId),
    index("library_artifacts_expires_idx")
      .on(table.expiresAt)
      .where(sql`${table.expiresAt} is not null`),
    check(
      "library_artifacts_prompt_pair_xor_profile",
      sql`${table.promptProfileId} is null or ${table.promptSessionPair} is null`,
    ),
    check(
      "library_artifacts_prompt_subagent_xor_profile",
      sql`${table.promptSubagentProfile} is null or ${table.promptSubagentSettings} is null`,
    ),
  ],
);

export const libraryArtifactVersions = pgTable(
  "library_artifact_versions",
  {
    artifactId: text("artifact_id")
      .notNull()
      .references(() => libraryArtifacts.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    sessionId: text("session_id"),
    author: text("author"),
    storageRef: text("storage_ref").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.version] }),
    index("library_artifact_versions_session_idx")
      .on(table.sessionId, table.createdAt)
      .where(sql`${table.sessionId} is not null`),
  ],
);

export const agentCaseStudies = pgTable(
  "agent_case_studies",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    editionWeekStart: date("edition_week_start").notNull(),
    windowStart: text("window_start").notNull(),
    windowEnd: text("window_end").notNull(),
    content: text("content").notNull(),
    contentSource: text("content_source").notNull().default("submitted"),
    harnessImage: text("harness_image"),
    artifactId: text("artifact_id"),
    status: text("status").notNull().default("pending"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("agent_case_studies_agent_week_start_idx").on(
      table.agentId,
      table.editionWeekStart,
    ),
    index("agent_case_studies_status_week_idx").on(
      table.status,
      table.editionWeekStart,
    ),
    index("agent_case_studies_deleted_idx")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
  ],
);

export const libraryArtifactViewers = pgTable(
  "library_artifact_viewers",
  {
    artifactId: text("artifact_id")
      .notNull()
      .references(() => libraryArtifacts.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.artifactId, table.email] })],
);

export const libraryArtifactPieces = pgTable(
  "library_artifact_pieces",
  {
    artifactId: text("artifact_id")
      .notNull()
      .references(() => libraryArtifacts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    storageRef: text("storage_ref").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.artifactId, table.name] })],
);

export const libraryArtifactSnapshots = pgTable("library_artifact_snapshots", {
  artifactId: text("artifact_id")
    .primaryKey()
    .references(() => libraryArtifacts.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  storageRef: text("storage_ref").notNull(),
  pieces: jsonb("pieces").notNull(),
  takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
});

export const libraryArtifactSnapshotsDue = pgTable(
  "library_artifact_snapshots_due",
  {
    artifactId: text("artifact_id")
      .primaryKey()
      .references(() => libraryArtifacts.id, { onDelete: "cascade" }),
    firstChangeAt: timestamp("first_change_at", {
      withTimezone: true,
    }).notNull(),
    lastChangeAt: timestamp("last_change_at", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    index("library_artifact_snapshots_due_first_idx").on(table.firstChangeAt),
    index("library_artifact_snapshots_due_last_idx").on(table.lastChangeAt),
  ],
);

export const invocations = pgTable(
  "invocations",
  {
    id: text("id").primaryKey(),
    driverAgentId: text("driver_agent_id").notNull(),
    rootDriverId: text("root_driver_id").notNull(),
    owner: text("owner").notNull(),
    label: text("label"),
    templateId: text("template_id"),
    image: text("image"),
    connections: jsonb("connections").$type<string[]>().notNull().default([]),
    ttlMs: integer("ttl_ms"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    reapedAt: timestamp("reaped_at", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: until when a clean slate spawned without keep waits for its first run before it is removed; for any other target, the deadline of its spawn's run. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /* UNIT_BOUNDARY_DESCRIPTION: until when a kept target outlives its result, asleep with its disk; null for a target reaped after its result, as every target was before keep. Wall-clock, set at spawn and moved only by its driver. */
    keepUntil: timestamp("keep_until", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: how the owner answered the network rules the driver set on this target that had to wait for them, one entry per answered rule. Kept on the target so its driver can read the answers with a result after a one-off target, and its requests with it, is removed; null when no rule waited. */
    egressAnswers: jsonb("egress_answers").$type<
      {
        host: string;
        port?: number;
        method: string;
        path: string;
        verdict: "allow" | "deny";
      }[]
    >(),
    transcriptCaptured: boolean("transcript_captured").notNull().default(false),
    transcriptTruncated: boolean("transcript_truncated")
      .notNull()
      .default(false),
    harnessConfig: jsonb("harness_config"),
    driverSessionId: text("driver_session_id"),
  },
  (table) => [
    index("invocations_driver_idx").on(table.driverAgentId),
    index("invocations_root_driver_idx").on(table.rootDriverId),
    index("invocations_unreaped_idx")
      .on(table.createdAt)
      .where(sql`${table.reapedAt} IS NULL`),
  ],
);

/* UNIT_BOUNDARY_DESCRIPTION: one run in a target: the spawn's task or script, or a later one its driver started in a kept or clean slate target, several of which may run at once. Its id is the id of the task event that carries it, which a start, a result or a script report must name to count; a run from before runs had their own rows has the target's id. */
export const invocationRuns = pgTable(
  "invocation_runs",
  {
    id: text("id").primaryKey(),
    invocationId: text("invocation_id").notNull(),
    prompt: text("prompt").notNull().default(""),
    script: text("script"),
    resultSchema: jsonb("result_schema"),
    ttlMs: integer("ttl_ms"),
    status: text("status").notNull().default("running"),
    result: jsonb("result"),
    errorReason: text("error_reason"),
    exitCode: integer("exit_code"),
    output: jsonb("output"),
    outputExpiresAt: timestamp("output_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    origin: text("origin").notNull().default("script"),
    driverSessionId: text("driver_session_id"),
    /* UNIT_BOUNDARY_DESCRIPTION: the target's session the run's turn ran in, which a later run may continue: known at its start when it continues a session, else once the run reports or fails from it; null for a script, and for a run whose session never said. */
    sessionId: text("session_id"),
    /* UNIT_BOUNDARY_DESCRIPTION: a run of a kept target that ended while its turn or script may still run (stopped, timed out, failed to set up) until the target confirms it ended that work, or its machine stopped; set in the same write that fails the run, so no run continues its session in between. */
    cancelPending: boolean("cancel_pending").notNull().default(false),
    awaitedUntil: timestamp("awaited_until", { withTimezone: true }),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: the outcome went to its driver whole in a sub-agent-outcome turn, not as an await_subagents answer, so a later wait points to that turn instead of repeating the result; a turn that carried it trimmed leaves it false, so a wait still returns it in full. */
    deliveredInTurn: boolean("delivered_in_turn").notNull().default(false),
    wokeAt: timestamp("woke_at", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: what a run that ended by asking its owner asked: the question, the options it offers, the one it takes when nobody answers in time, and how much of its time limit was left, which the run that continues from the answer gets. Null for a run that asked nothing. */
    question: jsonb("question").$type<{
      text: string;
      options: string[];
      defaultOption: string;
      remainingMs: number;
    }>(),
    answerBy: timestamp("answer_by", { withTimezone: true }),
    /* UNIT_BOUNDARY_DESCRIPTION: the run that continues this one's work from the answer to its question, in the same session; a driver that waits on this run by its id reads that one. */
    continuedBy: text("continued_by"),
    /* UNIT_BOUNDARY_DESCRIPTION: the answer this run continues from, on the run an answer started: the question, what was answered, who answered (the owner, or nobody, so the default was taken) and the time the question had to be answered by. */
    answer: jsonb("answer").$type<{
      question: string;
      text: string;
      by: "owner" | "default";
      at: string;
      answerBy: string;
    }>(),
  },
  (table) => [
    index("invocation_runs_invocation_idx").on(
      table.invocationId,
      table.createdAt,
    ),
    index("invocation_runs_undelivered_idx")
      .on(table.completedAt)
      .where(
        sql`${table.origin} = 'tool' AND ${table.status} <> 'running' AND (${table.deliveredAt} IS NULL OR ${table.wokeAt} IS NULL)`,
      ),
    index("invocation_runs_status_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} = 'running'`),
    index("invocation_runs_output_expiry_idx")
      .on(table.outputExpiresAt)
      .where(sql`${table.outputExpiresAt} IS NOT NULL`),
    index("invocation_runs_cancel_idx")
      .on(table.invocationId)
      .where(sql`${table.cancelPending}`),
    index("invocation_runs_asking_idx")
      .on(table.answerBy)
      .where(sql`${table.status} = 'asking'`),
  ],
);

export const kbShares = pgTable(
  "kb_shares",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    owner: text("owner").notNull(),
    secret: text("secret").notNull(),
    publicName: text("public_name"),
    roots: jsonb("roots").notNull(),
    status: text("status").notNull().default("active"),
    snapshotId: text("snapshot_id"),
    snapshotManifestKey: text("snapshot_manifest_key"),
    snapshotCreatedAt: timestamp("snapshot_created_at", { withTimezone: true }),
    documentCount: integer("document_count"),
    totalSizeBytes: bigint("total_size_bytes", { mode: "number" }),
    publishState: text("publish_state").notNull().default("idle"),
    publishError: text("publish_error"),
    publishToken: text("publish_token"),
    staleSnapshots: jsonb("stale_snapshots")
      .notNull()
      .default(sql`'[]'::jsonb`),
    queryCount: integer("query_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    dirtyAt: timestamp("dirty_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("kb_shares_active_agent_idx")
      .on(table.agentId)
      .where(sql`${table.status} = 'active'`),
    index("kb_shares_owner_idx").on(table.owner),
  ],
);

export const attentionRecords = pgTable(
  "attention_records",
  {
    agentId: text("agent_id").notNull(),
    sessionId: text("session_id").notNull(),
    ownerSub: text("owner_sub").notNull(),
    mode: text("mode").notNull(),
    type: text("type").notNull(),
    title: text("title"),
    scheduleId: text("schedule_id"),
    threadTs: text("thread_ts"),
    harness: text("harness"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    activityAt: timestamp("activity_at", { withTimezone: true }),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    working: boolean("working").notNull().default(false),
    failed: boolean("failed").notNull().default(false),
    promptedAt: timestamp("prompted_at", { withTimezone: true }),
    startedBySub: text("started_by_sub"),
    startedByEmail: text("started_by_email"),
    capturedAt: timestamp("captured_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.sessionId] }),
    index("attention_records_owner_activity_idx").on(
      table.ownerSub,
      table.activityAt,
    ),
    // UNIT_BOUNDARY_DESCRIPTION: "All sessions" pages by (activity time, session id) with keyset paging, so the record is indexed in exactly that order for one owner, the coalesce included.
    index("attention_records_owner_feed_idx").on(
      table.ownerSub,
      sql`coalesce(${table.activityAt}, ${table.createdAt})`,
      table.sessionId,
    ),
    index("attention_records_activity_idx").on(table.activityAt),
    index("attention_records_owner_agent_prompted_idx").on(
      table.ownerSub,
      table.agentId,
      table.promptedAt,
    ),
  ],
);

export const attentionState = pgTable(
  "attention_state",
  {
    userSub: text("user_sub").notNull(),
    itemKind: text("item_kind").notNull(),
    itemId: text("item_id").notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userSub, table.itemKind, table.itemId] }),
    index("attention_state_user_idx").on(table.userSub),
  ],
);

export const resourceAlerts = pgTable(
  "resource_alerts",
  {
    ownerSub: text("owner_sub").notNull(),
    kind: text("kind").notNull(),
    level: text("level").notNull(),
    notifiedLevel: text("notified_level"),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    version: integer("version").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.ownerSub, table.kind] })],
);

export const outageAlerts = pgTable(
  "outage_alerts",
  {
    ownerSub: text("owner_sub").notNull(),
    templateId: text("template_id").notNull(),
    state: text("state").notNull(),
    reason: text("reason").notNull(),
    since: timestamp("since", { withTimezone: true }).notNull(),
    toldAt: timestamp("told_at", { withTimezone: true }).notNull(),
    recoveredAt: timestamp("recovered_at", { withTimezone: true }),
    agents: jsonb("agents").notNull(),
    statusPageUrl: text("status_page_url"),
    version: integer("version").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.ownerSub, table.templateId] })],
);

/* UNIT_BOUNDARY_DESCRIPTION: the photos the login page's testimonials show,
 * one PNG per row under the SHA-256 of its bytes, so a photo is stored once
 * however many testimonials show it. The table was `avatar_images` and is
 * renamed, not copied: every `login_testimonials.photo_id` keeps naming the same
 * row, and a replica of the previous release reads and writes the same rows
 * through the view of that name. `owner_sub` is what that replica writes there;
 * nothing reads it, and it goes with the view. */
export const loginTestimonialPhotos = pgTable("login_testimonial_photos", {
  id: text("id").primaryKey(),
  png: bytea("png").notNull(),
  ownerSub: text("owner_sub"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const loginTestimonials = pgTable(
  "login_testimonials",
  {
    id: text("id").primaryKey(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    role: text("role").notNull().default(""),
    quote: text("quote").notNull(),
    photoId: text("photo_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  (t) => [uniqueIndex("login_testimonials_position_idx").on(t.position)],
);

export const spendDaily = pgTable(
  "spend_daily",
  {
    day: date("day").notNull(),
    payerAgentId: text("payer_agent_id").notNull(),
    connectionId: text("connection_id").notNull(),
    model: text("model").notNull(),
    sessionId: text("session_id").notNull().default(""),
    callingAgentId: text("calling_agent_id").notNull().default(""),
    ownerSub: text("owner_sub").notNull(),
    providerTemplate: text("provider_template").notNull(),
    unit: text("unit").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    uncachedInputTokens: bigint("uncached_input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheWrite5mTokens: bigint("cache_write_5m_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheWrite1hTokens: bigint("cache_write_1h_tokens", { mode: "number" })
      .notNull()
      .default(0),
    webSearches: integer("web_searches").notNull().default(0),
    calls: integer("calls").notNull().default(0),
    estimatedCalls: integer("estimated_calls").notNull().default(0),
    awaitingCalls: integer("awaiting_calls").notNull().default(0),
    refusedCalls: integer("refused_calls").notNull().default(0),
    durationMs: bigint("duration_ms", { mode: "number" }).notNull().default(0),
    maxCallCostMicros: bigint("max_call_cost_micros", { mode: "number" })
      .notNull()
      .default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "spend_daily_pk",
      columns: [
        table.day,
        table.payerAgentId,
        table.connectionId,
        table.model,
        table.sessionId,
        table.callingAgentId,
      ],
    }),
    index("spend_daily_owner_day_idx").on(table.ownerSub, table.day),
    index("spend_daily_calling_agent_day_idx").on(
      table.callingAgentId,
      table.day,
    ),
  ],
);

export const spendCalls = pgTable(
  "spend_calls",
  {
    callingAgentId: text("calling_agent_id").notNull(),
    callId: text("call_id").notNull(),
    ownerSub: text("owner_sub").notNull(),
    payerAgentId: text("payer_agent_id").notNull(),
    sessionId: text("session_id").notNull().default(""),
    stampedSessionId: text("stamped_session_id").notNull().default(""),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    unit: text("unit").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    routerCallId: text("router_call_id").notNull().default(""),
    connectionId: text("connection_id").notNull().default(""),
    providerTemplate: text("provider_template").notNull().default(""),
    model: text("model").notNull().default(""),
    uncachedInputTokens: bigint("uncached_input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheWrite5mTokens: bigint("cache_write_5m_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheWrite1hTokens: bigint("cache_write_1h_tokens", { mode: "number" })
      .notNull()
      .default(0),
    webSearches: integer("web_searches").notNull().default(0),
    durationMs: bigint("duration_ms", { mode: "number" }).notNull().default(0),
    estimated: boolean("estimated").notNull().default(false),
    priceSource: text("price_source").notNull().default(""),
    priceModel: text("price_model").notNull().default(""),
    estimateReasons: text("estimate_reasons")
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (table) => [
    primaryKey({
      name: "spend_calls_pk",
      columns: [table.callingAgentId, table.callId],
    }),
    index("spend_calls_session_started_idx").on(
      table.callingAgentId,
      table.sessionId,
      table.startedAt,
    ),
    index("spend_calls_started_idx").on(table.startedAt),
    index("spend_calls_router_call_idx").on(table.ownerSub, table.routerCallId),
    index("spend_calls_unbooked_idx")
      .on(table.startedAt)
      .where(sql`${table.sessionId} = '' AND ${table.stampedSessionId} <> ''`),
    index("spend_calls_awaiting_price_idx")
      .on(table.priceSource, table.priceModel)
      .where(sql`${table.priceSource} = 'awaiting'`),
  ],
);

export const spendAgentNames = pgTable("spend_agent_names", {
  agentId: text("agent_id").primaryKey(),
  ownerSub: text("owner_sub").notNull(),
  name: text("name").notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true }).notNull(),
});

export const providerModelPrices = pgTable(
  "provider_model_prices",
  {
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    row: jsonb("row").notNull(),
    freeSearchQuota: boolean("free_search_quota").notNull().default(false),
    incomplete: text("incomplete")
      .array()
      .notNull()
      .default(sql`'{}'`),
    runId: text("run_id").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "provider_model_prices_pk",
      columns: [table.provider, table.model],
    }),
  ],
);

export const providerPriceReads = pgTable("provider_price_reads", {
  connectionId: text("connection_id").primaryKey(),
  provider: text("provider").notNull(),
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
  lastRefusedAt: timestamp("last_refused_at", { withTimezone: true }),
  lastStatus: integer("last_status"),
  modelCount: integer("model_count").notNull().default(0),
});

export const spendMetering = pgTable(
  "spend_metering",
  {
    id: smallint("id").primaryKey().default(1),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  },
  (table) => [check("spend_metering_single_row", sql`${table.id} = 1`)],
);

export const spendLimits = pgTable(
  "spend_limits",
  {
    id: text("id").primaryKey(),
    ownerSub: text("owner_sub").notNull(),
    scope: text("scope").notNull(),
    agentId: text("agent_id"),
    connectionId: text("connection_id"),
    unit: text("unit").notNull(),
    amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("spend_limits_scope_key")
      .on(table.ownerSub, table.scope, table.agentId, table.connectionId)
      .nullsNotDistinct(),
    index("spend_limits_agent_idx").on(table.agentId),
  ],
);

export const spendLimitExtensions = pgTable(
  "spend_limit_extensions",
  {
    limitId: text("limit_id")
      .notNull()
      .references(() => spendLimits.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    extensions: integer("extensions").notNull(),
  },
  (table) => [primaryKey({ columns: [table.limitId, table.day] })],
);

export const spendCeilings = pgTable("spend_ceilings", {
  ownerSub: text("owner_sub").primaryKey(),
  amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
  setBySub: text("set_by_sub").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export * from "./control-schema.js";
