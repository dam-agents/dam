-- Every key holds scopes from the one table, and is one of two kinds: an
-- owner key, which reaches all of its owner's Agents and the account, or an
-- Agent key, which reaches one Agent (agent_id) and holds a second list on
-- that Agent's sub-agents (sub_agent_scopes). The Agent's own key, which the
-- platform issues, and a key a person made for one Agent become the same kind.
--
-- In order: the Agent's own keys get the two lists they held in code. A live
-- key bound to several Agents, or to none, is neither kind: it is revoked,
-- with the reason its owner reads on the API keys page. Every other key has
-- its scopes rewritten by one rule: each old scope becomes every new scope
-- that it was enough for, and agents:operate also opens a terminal, as the
-- relay asked of it, and a key bound to one Agent keeps only the scopes an
-- Agent key may hold on its own Agent: the rows of the scope table whose word
-- for its own Agent is not never. That key becomes the Agent key of its
-- Agent, and holds nothing on its sub-agents, because it reached none. Every binding now lives in agent_id, so
-- the list of Agents a key was bound to, agent_ids, goes last.
ALTER TABLE "api_keys" ADD COLUMN "sub_agent_scopes" text[];--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "revoked_reason" text;--> statement-breakpoint
UPDATE api_keys
SET scopes = ARRAY['agent:read', 'schedules:manage'],
    sub_agent_scopes = ARRAY[]::text[]
WHERE agent_id IS NOT NULL;--> statement-breakpoint
UPDATE api_keys
SET revoked_at = now(), revoked_reason = 'not-one-agent'
WHERE agent_id IS NULL
  AND revoked_at IS NULL
  AND agent_ids IS NOT NULL
  AND (cardinality(agent_ids) <> 1 OR agent_ids[1] IS NULL);--> statement-breakpoint
UPDATE api_keys AS k
SET scopes = ARRAY(
  SELECT DISTINCT m.scope
  FROM unnest(k.scopes) AS held(old)
  JOIN (VALUES
    ('agents:read', 'agent:read'),
    ('agents:read', 'artifacts:read'),
    ('agents:read', 'backgroundWork:read'),
    ('agents:read', 'caseStudies:read'),
    ('agents:read', 'channelLinks:read'),
    ('agents:read', 'chatForms:read'),
    ('agents:read', 'connections:read'),
    ('agents:read', 'egressRules:read'),
    ('agents:read', 'environments:read'),
    ('agents:read', 'feed:read'),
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
    ('agents:read', 'settings:read'),
    ('agents:read', 'skills:read'),
    ('agents:read', 'spend:read'),
    ('agents:read', 'telemetry:read'),
    ('agents:operate', 'terminal:manage'),
    ('agents:operate', 'agent:read'),
    ('agents:operate', 'approvals:manage'),
    ('agents:operate', 'artifacts:read'),
    ('agents:operate', 'backgroundWork:read'),
    ('agents:operate', 'caseStudies:manage'),
    ('agents:operate', 'caseStudies:read'),
    ('agents:operate', 'channelLinks:read'),
    ('agents:operate', 'chatForms:read'),
    ('agents:operate', 'connections:read'),
    ('agents:operate', 'costReviews:manage'),
    ('agents:operate', 'egressRules:read'),
    ('agents:operate', 'environments:read'),
    ('agents:operate', 'feed:manage'),
    ('agents:operate', 'feed:read'),
    ('agents:operate', 'files:manage'),
    ('agents:operate', 'firstResult:manage'),
    ('agents:operate', 'invocations:manage'),
    ('agents:operate', 'invocations:read'),
    ('agents:operate', 'kbShares:read'),
    ('agents:operate', 'kits:read'),
    ('agents:operate', 'knowledge:read'),
    ('agents:operate', 'metrics:read'),
    ('agents:operate', 'platform:read'),
    ('agents:operate', 'preferences:read'),
    ('agents:operate', 'profiles:read'),
    ('agents:operate', 'satellites:manage'),
    ('agents:operate', 'satellites:read'),
    ('agents:operate', 'schedules:read'),
    ('agents:operate', 'securityChecks:manage'),
    ('agents:operate', 'sessions:manage'),
    ('agents:operate', 'sessions:read'),
    ('agents:operate', 'settings:read'),
    ('agents:operate', 'skills:read'),
    ('agents:operate', 'spend:read'),
    ('agents:operate', 'telemetry:read'),
    ('agents:manage', 'agent:create'),
    ('agents:manage', 'agent:delete'),
    ('agents:manage', 'agent:read'),
    ('agents:manage', 'artifacts:manage'),
    ('agents:manage', 'artifacts:read'),
    ('agents:manage', 'backgroundWork:read'),
    ('agents:manage', 'caseStudies:read'),
    ('agents:manage', 'channelLinks:manage'),
    ('agents:manage', 'channelLinks:read'),
    ('agents:manage', 'channels:manage'),
    ('agents:manage', 'chatForms:manage'),
    ('agents:manage', 'chatForms:read'),
    ('agents:manage', 'connections:manage'),
    ('agents:manage', 'connections:read'),
    ('agents:manage', 'credentialInjection:manage'),
    ('agents:manage', 'egressRules:manage'),
    ('agents:manage', 'egressRules:read'),
    ('agents:manage', 'envVars:manage'),
    ('agents:manage', 'environmentMembers:manage'),
    ('agents:manage', 'environments:manage'),
    ('agents:manage', 'environments:read'),
    ('agents:manage', 'feed:read'),
    ('agents:manage', 'invocations:read'),
    ('agents:manage', 'kbShares:read'),
    ('agents:manage', 'kits:manage'),
    ('agents:manage', 'kits:read'),
    ('agents:manage', 'knowledge:read'),
    ('agents:manage', 'lifecycle:manage'),
    ('agents:manage', 'metrics:read'),
    ('agents:manage', 'platform:read'),
    ('agents:manage', 'preferences:read'),
    ('agents:manage', 'profiles:manage'),
    ('agents:manage', 'profiles:read'),
    ('agents:manage', 'satellites:read'),
    ('agents:manage', 'schedules:manage'),
    ('agents:manage', 'schedules:read'),
    ('agents:manage', 'secretRef:manage'),
    ('agents:manage', 'sessions:read'),
    ('agents:manage', 'settings:manage'),
    ('agents:manage', 'settings:read'),
    ('agents:manage', 'skillPublish:manage'),
    ('agents:manage', 'skills:manage'),
    ('agents:manage', 'skills:read'),
    ('agents:manage', 'spend:read'),
    ('agents:manage', 'spendLimits:manage'),
    ('agents:manage', 'telegramChats:read'),
    ('agents:manage', 'telemetry:read'),
    ('credentials:read', 'credentials:read'),
    ('credentials:manage', 'credentials:manage'),
    ('credentials:manage', 'credentials:read'),
    ('satellites:serve', 'satellites:serve')
  ) AS m(old, scope) ON m.old = held.old
  WHERE k.agent_ids IS NULL
     OR m.scope IN ('agent:read', 'artifacts:manage', 'artifacts:read', 'backgroundWork:read', 'caseStudies:read', 'chatForms:read', 'connections:read', 'egressRules:read', 'environments:manage', 'environments:read', 'knowledge:read', 'metrics:read', 'platform:read', 'profiles:read', 'satellites:read', 'schedules:manage', 'schedules:read', 'sessions:read', 'settings:read', 'skills:manage', 'skills:read', 'spend:read', 'telegramChats:read', 'telemetry:read')
  ORDER BY m.scope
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
