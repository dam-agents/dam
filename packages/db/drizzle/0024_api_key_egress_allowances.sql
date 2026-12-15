UPDATE "api_keys"
SET "scopes" = array_append("scopes", 'egressAllowances:manage')
WHERE "agent_id" IS NULL
  AND ("scopes" && ARRAY['egressRules:manage', 'approvals:manage'])
  AND NOT ('egressAllowances:manage' = ANY("scopes"));
