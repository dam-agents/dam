-- An Agent that acts as its owner on the platform is never shared. It holds a
-- grant of the platform Connection (template `dam`) with no scope of its own
-- or no key of its own, so its gateway sends the Connection's own key, the
-- owner's, and every Agent Editor could make it act as the owner on
-- everything the owner holds. From this release the api-server refuses both
-- writes that would make an Agent both, and the access decision makes nobody
-- an editor of such an Agent.
--
-- Agents that are both today lose their Agent Editors here. Each removal is
-- recorded in removed_agent_editors, with when and why, so the owner reads on
-- the Agent's People page who lost access and why the Agent cannot be shared.
-- An Agent that is only shared, or only acts as its owner, keeps everything.
CREATE TEMPORARY TABLE agents_acting_as_owner ON COMMIT DROP AS
  SELECT DISTINCT g.agent_id
  FROM connection_grants g
  JOIN connections c ON c.id = g.connection_id
  WHERE c.template_id = 'dam'
    AND (g.scope IS NULL OR g.scope = 'null'::jsonb OR g.derived_key IS NULL);
--> statement-breakpoint
CREATE TABLE "removed_agent_editors" (
	"agent_id" text NOT NULL,
	"email" text NOT NULL,
	"removed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "removed_agent_editors_agent_id_email_pk" PRIMARY KEY("agent_id","email")
);
--> statement-breakpoint
INSERT INTO "removed_agent_editors" ("agent_id", "email", "reason")
  SELECT e.agent_id, e.email, 'acts-as-owner'
  FROM agent_editors e
  WHERE e.agent_id IN (SELECT agent_id FROM agents_acting_as_owner)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
DELETE FROM agent_editors
  WHERE agent_id IN (SELECT agent_id FROM agents_acting_as_owner);
