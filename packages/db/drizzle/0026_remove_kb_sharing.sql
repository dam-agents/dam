-- Knowledge base sharing is removed: nothing publishes, serves or consumes a
-- share any more, and no existing share keeps working.
--
-- Every Connection to a shared knowledge base goes, with its grants and any
-- network rule it brought, so no Agent keeps a Connection that reaches
-- nothing. The secret each one held lives outside Postgres, in a Kubernetes
-- Secret labelled with its purpose, and the operator deletes those with the
-- published snapshots in the object store. The two permission names go from
-- stored keys, and every share goes with its secret and snapshot record.
--
-- The emptied kb_shares table and control.agents.kb_share_roots stay,
-- unread and unwritten, because the released api-server still selects them: a
-- drop would break it while the new one rolls out, and after an image
-- rollback. A later release drops them.
DELETE FROM egress_rules r
USING connections c
WHERE c.template_id = 'shared-knowledge-base'
  AND r.source = 'connection:' || c.id;
--> statement-breakpoint
DELETE FROM connections WHERE template_id = 'shared-knowledge-base';
--> statement-breakpoint
UPDATE api_keys
SET scopes = array_remove(array_remove(scopes, 'kbShares:read'), 'kbShares:manage')
WHERE scopes && ARRAY['kbShares:read', 'kbShares:manage']::text[];
--> statement-breakpoint
UPDATE api_keys
SET sub_agent_scopes = array_remove(array_remove(sub_agent_scopes, 'kbShares:read'), 'kbShares:manage')
WHERE sub_agent_scopes && ARRAY['kbShares:read', 'kbShares:manage']::text[];
--> statement-breakpoint
DELETE FROM kb_shares;
