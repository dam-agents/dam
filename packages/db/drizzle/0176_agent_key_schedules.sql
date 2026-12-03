-- An Agent's own key now manages its Agent's schedules, as well as reading the
-- Agent. The platform writes those entries when it issues a key, so a key
-- issued before this change would keep only reading its Agent until it was
-- issued again. Every key that belongs to an Agent gets the entries here, in
-- the form the issuer writes: the reach `self`, which names the key's own
-- Agent, no scopes and an empty binding.
UPDATE "api_keys"
SET "access" = '[{"area":"agents","action":"read","reach":"self"},{"area":"agents","action":"manage","reach":"self","permissions":["schedules"]}]'::jsonb,
    "scopes" = '{}',
    "agent_ids" = '{}'
WHERE "agent_id" IS NOT NULL;
