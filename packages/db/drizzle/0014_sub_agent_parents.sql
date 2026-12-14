-- Which Agent is whose sub-agent: one row per sub-agent, naming its parent,
-- written before the sub-agent exists. The role an Agent holds on its
-- sub-agents comes from this row alone, so the table itself holds what must
-- never be false, whichever code writes here:
--   - one parent at most: the sub-agent's id is the key;
--   - never its own parent: the check;
--   - a parent never changes: the guard refuses every update;
--   - one level: the guard refuses a parent that is itself a sub-agent, and a
--     sub-agent that already is a parent.
-- The guard takes one lock for the table, so two writes that would nest
-- together run one after the other, and it reads what the other committed
-- only under READ COMMITTED, so it refuses a write under any other isolation
-- level instead of deciding on an older view.
CREATE TABLE "agent_parents" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"parent_agent_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_parents_not_its_own_parent" CHECK ("agent_parents"."agent_id" <> "agent_parents"."parent_agent_id")
);
--> statement-breakpoint
CREATE INDEX "agent_parents_parent_idx" ON "agent_parents" USING btree ("parent_agent_id");
--> statement-breakpoint
CREATE FUNCTION agent_parents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'agent_parents: the parent of sub-agent % never changes', OLD.agent_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'agent_parents: written only under READ COMMITTED'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('agent_parents'));
  IF EXISTS (SELECT 1 FROM agent_parents WHERE agent_id = NEW.parent_agent_id) THEN
    RAISE EXCEPTION 'agent_parents: % is a sub-agent and has no sub-agents', NEW.parent_agent_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'agent_parents_one_level';
  END IF;
  IF EXISTS (SELECT 1 FROM agent_parents WHERE parent_agent_id = NEW.agent_id) THEN
    RAISE EXCEPTION 'agent_parents: % has sub-agents and is no sub-agent', NEW.agent_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'agent_parents_one_level';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER agent_parents_guard BEFORE INSERT OR UPDATE ON agent_parents
  FOR EACH ROW EXECUTE FUNCTION agent_parents_guard();
