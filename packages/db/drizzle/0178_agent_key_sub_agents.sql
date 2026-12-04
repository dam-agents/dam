-- An Agent's own key now makes sub-agents of its Agent, reads the sub-agents
-- that belong to it, operates them for their sessions and terminals alone,
-- and deletes them, as well as reading its Agent and managing that Agent's
-- schedules. The platform writes
-- those entries when it issues a key, so a key issued before this change
-- would keep its old entries until it was issued again. Every key that
-- belongs to an Agent gets the entries here, in the form the issuer writes:
-- reaches named by relation (`self`, `subAgents`), no scopes and an empty
-- binding.
UPDATE "api_keys"
SET "access" = '[{"area":"agents","action":"read","reach":"self"},{"area":"agents","action":"manage","reach":"self","permissions":["schedules","subAgents"]},{"area":"agents","action":"read","reach":"subAgents"},{"area":"agents","action":"operate","reach":"subAgents","permissions":["sessions","terminal"]},{"area":"agents","action":"manage","reach":"subAgents","permissions":["delete"]}]'::jsonb,
    "scopes" = '{}',
    "agent_ids" = '{}'
WHERE "agent_id" IS NOT NULL;
