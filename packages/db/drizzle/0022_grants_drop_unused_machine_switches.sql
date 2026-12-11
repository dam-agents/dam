-- The migration before this one gave every grant of the platform's Connection
-- that existed then every switch, making sub-agents and Apps included, while a
-- new grant gets neither (#7425). An Agent that never made a sub-agent or an
-- App so kept a key that makes them. Existing grants now follow the new
-- default where no work stands on the switch (#7581): "Create and delete
-- sub-agents" comes off every grant whose Agent has no sub-agent other than an
-- App, and "Manage its Apps" off every grant whose Agent has no App. An Agent
-- with a sub-agent or an App keeps its switch, so they keep working; its owner
-- switches it off in the dialog as usual. The sub-agent switches stay listed,
-- as on a new grant, so turning sub-agents on later gives the usual set. Each
-- Agent's own key loses the permission of the switch its grant loses, in the
-- same step, so key and grant agree.
UPDATE connection_grants g
SET scope = jsonb_set(g.scope, '{switches}', (g.scope->'switches') - 'create-sub-agents')
WHERE g.scope->>'kind' = 'platform'
  AND g.scope->'switches' ? 'create-sub-agents'
  AND NOT EXISTS (
    SELECT 1 FROM agent_parents p
    WHERE p.parent_agent_id = g.agent_id
      AND NOT EXISTS (SELECT 1 FROM environments e WHERE e.agent_id = p.agent_id)
  );--> statement-breakpoint
UPDATE connection_grants g
SET scope = jsonb_set(g.scope, '{switches}', (g.scope->'switches') - 'apps')
WHERE g.scope->>'kind' = 'platform'
  AND g.scope->'switches' ? 'apps'
  AND NOT EXISTS (SELECT 1 FROM environments e WHERE e.owning_agent_id = g.agent_id);--> statement-breakpoint
UPDATE api_keys k
SET scopes = array_remove(k.scopes, 'agents:manage')
WHERE k.holds_roles
  AND 'agents:manage' = ANY(k.scopes)
  AND NOT EXISTS (
    SELECT 1 FROM agent_parents p
    WHERE p.parent_agent_id = k.agent_id
      AND NOT EXISTS (SELECT 1 FROM environments e WHERE e.agent_id = p.agent_id)
  );--> statement-breakpoint
UPDATE api_keys k
SET scopes = array_remove(k.scopes, 'apps:manage')
WHERE k.holds_roles
  AND 'apps:manage' = ANY(k.scopes)
  AND NOT EXISTS (SELECT 1 FROM environments e WHERE e.owning_agent_id = k.agent_id);
