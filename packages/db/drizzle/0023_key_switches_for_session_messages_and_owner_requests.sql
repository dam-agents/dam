-- Two platform tools an Agent called on itself move to the dam CLI (#6883):
-- renaming and messaging its sessions takes `sessionMessages:manage`, and
-- asking its owner for a secret or a network rule takes `ownerRequests:manage`.
-- The tools gave every Agent both, so no running Agent may lose them on the
-- update. Every grant of the platform's Connection gets the two new switches
-- on the Agent itself, and every key the platform issued their permissions
-- there; a key that holds `sessions:manage` on its sub-agents, through the
-- sub-agent sessions switch that now turns both on too, gets them there as
-- well. Every other stored key that holds `sessions:manage`, on one side or
-- the other, gets both on that side: whoever holds it could already have the
-- Agent rename, message or ask. A permission a key already names is not named
-- twice.
UPDATE api_keys
SET scopes = scopes || ARRAY(
  SELECT p FROM unnest(ARRAY['sessionMessages:manage', 'ownerRequests:manage']::text[]) AS p
  WHERE NOT p = ANY(scopes)
)
WHERE holds_roles OR 'sessions:manage' = ANY(scopes);--> statement-breakpoint
UPDATE api_keys
SET sub_agent_scopes = sub_agent_scopes || ARRAY(
  SELECT p FROM unnest(ARRAY['sessionMessages:manage', 'ownerRequests:manage']::text[]) AS p
  WHERE NOT p = ANY(sub_agent_scopes)
)
WHERE 'sessions:manage' = ANY(sub_agent_scopes);--> statement-breakpoint
UPDATE connection_grants
SET scope = jsonb_set(
  scope,
  '{switches}',
  (scope->'switches') || (
    SELECT coalesce(jsonb_agg(id), '[]'::jsonb)
    FROM jsonb_array_elements_text('["session-messages", "owner-requests"]'::jsonb) AS id
    WHERE NOT (scope->'switches') ? id
  )
)
WHERE scope->>'kind' = 'platform' AND jsonb_typeof(scope->'switches') = 'array';
