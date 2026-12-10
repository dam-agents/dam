-- Disabling and enabling an Agent move out of `lifecycle:manage` into a
-- permission of their own, `availability:manage`, which no role of an Agent
-- includes: a parent that may wake its sub-agent never undoes a person's
-- disable. A user's key that may stop and start Agents could also disable
-- and enable them, so it is given the new permission once and keeps exactly
-- the calls it had. An Agent's key never held `lifecycle:manage` and gets
-- nothing; a key marked to hold its roles reads them from the role table.
UPDATE api_keys
SET scopes = array_append(scopes, 'availability:manage')
WHERE agent_id IS NULL
  AND 'lifecycle:manage' = ANY(scopes)
  AND NOT 'availability:manage' = ANY(scopes);
