-- An Agent's own key now reads its Agent, and creates, runs work in, enters
-- and deletes the sub-agents that Agent created. The platform writes those
-- entries when it issues a key, so a key issued before this change would keep
-- reading only its Agent until it was issued again. Every key that belongs to
-- an Agent gets the entries here, in the form the issuer writes: reaches named
-- by relation (`self`, `created`), no scopes and an empty binding.
UPDATE "api_keys"
SET "access" = '[{"area":"agents","action":"read","reach":"self"},{"area":"agents","action":"operate","reach":"created"},{"area":"agents","action":"manage","reach":"created"}]'::jsonb,
    "scopes" = '{}',
    "agent_ids" = '{}'
WHERE "agent_id" IS NOT NULL;
