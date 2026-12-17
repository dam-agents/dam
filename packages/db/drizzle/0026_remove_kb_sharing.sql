-- Knowledge base sharing is removed: nothing publishes, serves or consumes a
-- share any more, and no existing share keeps working.
--
-- Every Connection to a shared knowledge base goes, with its grants and any
-- network rule it brought, so no Agent keeps a Connection that reaches
-- nothing. The secret each one held lives outside Postgres, in a Kubernetes
-- Secret labelled with its purpose, and the operator deletes those with the
-- published snapshots in the object store. The two permission names go from
-- stored keys, the shares go with their secrets and snapshot records, and so
-- do the share roots a kit stamped on an Agent.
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
DROP TABLE "kb_shares" CASCADE;--> statement-breakpoint
ALTER TABLE "control"."agents" DROP COLUMN "kb_share_roots";
