-- An owner grants an Agent's own platform key a list of switches, as an
-- OAuth grant lists its scopes (#7425). The key the platform issues stored no
-- list and held everything its roles give; it now stores the permissions of
-- the switches its grant gives, and holds those with every read of its roles.
-- A new grant gets every switch but making sub-agents and Apps. The keys and
-- grants that exist when this ships keep what they hold today: each gets
-- every switch of this release, sub-agents and Apps included, so no running
-- Agent loses a sub-agent or an App it uses. A switch added later reaches no
-- grant until its owner grants it.
ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_holds_roles_stores_no_list";--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_holds_roles_names_agent" CHECK (NOT "api_keys"."holds_roles" OR "api_keys"."agent_id" IS NOT NULL);--> statement-breakpoint
UPDATE api_keys
SET scopes = ARRAY['agents:manage', 'schedules:manage', 'skills:manage', 'skillPublish:manage', 'artifacts:manage', 'apps:manage']::text[],
  sub_agent_scopes = ARRAY['sessions:manage', 'files:manage', 'terminal:manage', 'lifecycle:manage', 'schedules:manage', 'connections:manage', 'egressRules:manage', 'spendLimits:manage']::text[]
WHERE holds_roles;--> statement-breakpoint
UPDATE connection_grants
SET scope = scope || jsonb_build_object('switches', '["create-sub-agents", "schedules", "skills", "artifacts", "apps", "sub-agent-sessions", "sub-agent-files", "sub-agent-terminal", "sub-agent-lifecycle", "sub-agent-schedules", "sub-agent-connections", "sub-agent-network-rules", "sub-agent-spend-limits"]'::jsonb)
WHERE scope->>'kind' = 'platform' AND NOT scope ? 'switches';
