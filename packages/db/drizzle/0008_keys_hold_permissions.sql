-- Every key holds permission names from the one table, and is one of two
-- kinds: a user's key, with one list over all its user's roles reach, or an
-- Agent's key, which names its Agent (agent_id) and holds a list on that Agent
-- (scopes) and a list on its sub-agents (sub_agent_scopes). A key a person
-- made for one Agent becomes that Agent's key, as the platform's own is.
--
-- Each key is rewritten to exactly what the server answered for it before, so
-- no live key gains or loses a call, but for the platform's own: on main only
-- the platform made a key that names an Agent, and each now holds everything
-- its two roles give, marked so and storing no list, so a role that grows
-- grows it with no later migration. A live key bound to several Agents,
-- or to none, is neither kind: it is revoked, with the reason its owner reads
-- on the API keys page. Every other key's scopes become, by one table, the
-- permissions each scope was enough for, without any a key may never hold. A
-- key bound to one Agent keeps only what the agent role grants, names that
-- Agent, and holds nothing on its sub-agents, since it reached none. Every
-- binding now lives in agent_id, so the list of Agents, agent_ids, goes last.
ALTER TABLE "api_keys" ADD COLUMN "sub_agent_scopes" text[];--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "revoked_reason" text;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "holds_roles" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE api_keys
SET holds_roles = true,
    scopes = ARRAY[]::text[],
    sub_agent_scopes = ARRAY[]::text[]
WHERE agent_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_holds_roles_stores_no_list" CHECK (NOT "api_keys"."holds_roles" OR ("api_keys"."agent_id" IS NOT NULL AND cardinality("api_keys"."scopes") = 0 AND coalesce(cardinality("api_keys"."sub_agent_scopes"), 0) = 0));--> statement-breakpoint
UPDATE api_keys
SET revoked_at = now(), revoked_reason = 'boundToSeveralAgents'
WHERE agent_id IS NULL
  AND revoked_at IS NULL
  AND agent_ids IS NOT NULL
  AND (cardinality(agent_ids) <> 1 OR agent_ids[1] IS NULL);--> statement-breakpoint
UPDATE api_keys AS k
SET scopes = ARRAY(
  SELECT DISTINCT m.permission
  FROM unnest(k.scopes) AS held(old)
  JOIN (VALUES
    ('agents:read', 'agents:read'),
    ('agents:read', 'artifacts:read'),
    ('agents:read', 'backgroundWork:read'),
    ('agents:read', 'caseStudies:read'),
    ('agents:read', 'channelLinks:read'),
    ('agents:read', 'chatForms:read'),
    ('agents:read', 'connections:read'),
    ('agents:read', 'egressRules:read'),
    ('agents:read', 'environments:read'),
    ('agents:read', 'feed:read'),
    ('agents:read', 'harnessConfig:read'),
    ('agents:read', 'invocations:read'),
    ('agents:read', 'kbShares:read'),
    ('agents:read', 'kits:read'),
    ('agents:read', 'knowledge:read'),
    ('agents:read', 'metrics:read'),
    ('agents:read', 'platform:read'),
    ('agents:read', 'preferences:read'),
    ('agents:read', 'profiles:read'),
    ('agents:read', 'satellites:read'),
    ('agents:read', 'schedules:read'),
    ('agents:read', 'sessions:read'),
    ('agents:read', 'skills:read'),
    ('agents:read', 'spend:read'),
    ('agents:read', 'telemetry:read'),
    ('agents:operate', 'agents:read'),
    ('agents:operate', 'approvals:manage'),
    ('agents:operate', 'artifacts:read'),
    ('agents:operate', 'backgroundWork:read'),
    ('agents:operate', 'caseStudies:manage'),
    ('agents:operate', 'channelLinks:read'),
    ('agents:operate', 'chatForms:read'),
    ('agents:operate', 'connections:read'),
    ('agents:operate', 'costReviews:manage'),
    ('agents:operate', 'egressRules:read'),
    ('agents:operate', 'environments:read'),
    ('agents:operate', 'feed:manage'),
    ('agents:operate', 'files:manage'),
    ('agents:operate', 'firstResult:manage'),
    ('agents:operate', 'harnessConfig:read'),
    ('agents:operate', 'invocations:manage'),
    ('agents:operate', 'kbShares:read'),
    ('agents:operate', 'kits:read'),
    ('agents:operate', 'knowledge:read'),
    ('agents:operate', 'metrics:read'),
    ('agents:operate', 'platform:read'),
    ('agents:operate', 'preferences:read'),
    ('agents:operate', 'profiles:read'),
    ('agents:operate', 'satellites:manage'),
    ('agents:operate', 'schedules:read'),
    ('agents:operate', 'securityChecks:manage'),
    ('agents:operate', 'sessions:manage'),
    ('agents:operate', 'skills:read'),
    ('agents:operate', 'spend:read'),
    ('agents:operate', 'telemetry:read'),
    ('agents:operate', 'terminal:manage'),
    ('agents:manage', 'agents:manage'),
    ('agents:manage', 'artifacts:manage'),
    ('agents:manage', 'backgroundWork:read'),
    ('agents:manage', 'caseStudies:read'),
    ('agents:manage', 'channelLinks:manage'),
    ('agents:manage', 'channels:manage'),
    ('agents:manage', 'chatForms:manage'),
    ('agents:manage', 'connections:manage'),
    ('agents:manage', 'credentialInjection:manage'),
    ('agents:manage', 'egressRules:manage'),
    ('agents:manage', 'envVars:manage'),
    ('agents:manage', 'environmentMembers:manage'),
    ('agents:manage', 'environments:manage'),
    ('agents:manage', 'feed:read'),
    ('agents:manage', 'harnessConfig:manage'),
    ('agents:manage', 'invocations:read'),
    ('agents:manage', 'kbShares:read'),
    ('agents:manage', 'kits:manage'),
    ('agents:manage', 'knowledge:read'),
    ('agents:manage', 'lifecycle:manage'),
    ('agents:manage', 'metrics:read'),
    ('agents:manage', 'platform:read'),
    ('agents:manage', 'preferences:read'),
    ('agents:manage', 'profiles:manage'),
    ('agents:manage', 'satellites:read'),
    ('agents:manage', 'schedules:manage'),
    ('agents:manage', 'sessions:read'),
    ('agents:manage', 'skillPublish:manage'),
    ('agents:manage', 'skills:manage'),
    ('agents:manage', 'spend:read'),
    ('agents:manage', 'spendLimits:manage'),
    ('agents:manage', 'telegramChats:read'),
    ('agents:manage', 'telemetry:read'),
    ('credentials:read', 'credentials:read'),
    ('credentials:manage', 'credentials:manage'),
    ('satellites:serve', 'satelliteJobs:manage')
  ) AS m(old, permission) ON m.old = held.old
  WHERE k.agent_ids IS NULL
     OR m.permission IN ('agents:read', 'artifacts:manage', 'artifacts:read', 'backgroundWork:read', 'caseStudies:read', 'chatForms:read', 'connections:read', 'egressRules:read', 'environments:manage', 'environments:read', 'harnessConfig:read', 'knowledge:read', 'metrics:read', 'platform:read', 'profiles:read', 'satellites:read', 'schedules:manage', 'schedules:read', 'sessions:read', 'skills:manage', 'skills:read', 'spend:read', 'telegramChats:read', 'telemetry:read')
  ORDER BY m.permission
)
WHERE k.agent_id IS NULL;--> statement-breakpoint
UPDATE api_keys
SET agent_id = agent_ids[1],
    sub_agent_scopes = ARRAY[]::text[]
WHERE agent_id IS NULL
  AND agent_ids IS NOT NULL
  AND cardinality(agent_ids) = 1
  AND agent_ids[1] IS NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" DROP COLUMN "agent_ids";
