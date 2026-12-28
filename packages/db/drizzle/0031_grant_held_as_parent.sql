-- A sub-agent holds a Connection as its parent holds it (#7583). Until now its
-- grant was a copy, taken once: it kept what its parent later lost or narrowed,
-- and the owner could give it what its parent never held. A sub-agent's grant
-- now names its parent in `parent_agent_id` and stores nothing of its own: the
-- foreign key refuses it while the parent holds none and deletes it with the
-- parent's, and the check refuses a scope, tool access, channel limit or
-- derived credential on it. Readers take those from the parent's grant.
-- The platform's own Connection is left as it is: each Agent holds it with a
-- key of its own.
ALTER TABLE "connection_grants" ADD COLUMN "parent_agent_id" text;--> statement-breakpoint
ALTER TABLE "connection_grants" ADD CONSTRAINT "connection_grants_parent_grant_fk" FOREIGN KEY ("connection_id","parent_agent_id") REFERENCES "public"."connection_grants"("connection_id","agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_grants_parent_idx" ON "connection_grants" USING btree ("connection_id","parent_agent_id");--> statement-breakpoint
ALTER TABLE "connection_grants" ADD CONSTRAINT "connection_grants_parent_grant_has_no_terms" CHECK ("connection_grants"."parent_agent_id" IS NULL OR ("connection_grants"."scope" IS NULL AND "connection_grants"."derived_key" IS NULL AND "connection_grants"."tool_access" IS NULL AND "connection_grants"."channel_limit" IS NULL));--> statement-breakpoint
-- No grant gives more after this migration than before it. A sub-agent's copy
-- that equals its parent's grant follows it from here on. Any other copy is
-- removed: a narrower one would become as wide as its parent's, and a wider one
-- is what the parent does not hold. Only rows are removed: no parent gets a
-- grant.
DELETE FROM connection_grants g
USING agent_parents p, connections c
WHERE p.agent_id = g.agent_id
  AND c.id = g.connection_id
  AND c.template_id <> 'dam'
  AND NOT EXISTS (
    SELECT 1 FROM connection_grants held
    WHERE held.connection_id = g.connection_id
      AND held.agent_id = p.parent_agent_id
      AND held.scope IS NOT DISTINCT FROM g.scope
      AND held.derived_key IS NOT DISTINCT FROM g.derived_key
      AND held.tool_access IS NOT DISTINCT FROM g.tool_access
      AND held.channel_limit IS NOT DISTINCT FROM g.channel_limit
  );--> statement-breakpoint
UPDATE connection_grants g
SET parent_agent_id = p.parent_agent_id,
    scope = NULL,
    derived_key = NULL,
    tool_access = NULL,
    channel_limit = NULL
FROM agent_parents p, connections c
WHERE p.agent_id = g.agent_id
  AND c.id = g.connection_id
  AND c.template_id <> 'dam';
--> statement-breakpoint
-- The controller reads, for each grant, the derived credential its gateway
-- sends. For a grant held as the parent holds it that is the parent's grant's,
-- and a grant whose parent's is not there is left out, as the api-server reads
-- it. The columns are the same, so the view keeps its privileges.
CREATE OR REPLACE VIEW control.agent_connection_grants AS
  SELECT g.agent_id,
         g.connection_id,
         CASE WHEN g.parent_agent_id IS NULL THEN g.derived_key ELSE p.derived_key END AS derived_key
  FROM public.connection_grants g
  LEFT JOIN public.connection_grants p
    ON p.connection_id = g.connection_id
   AND p.agent_id = g.parent_agent_id
   AND p.parent_agent_id IS NULL
  WHERE g.parent_agent_id IS NULL OR p.agent_id IS NOT NULL;
