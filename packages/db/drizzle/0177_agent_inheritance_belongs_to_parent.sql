-- A sub-agent that belongs to its parent, made with agents.createSubAgent as
-- `dam agent create --sub-agent-of` does: its parent reads, runs and deletes
-- it, and it is deleted with its parent. A sub-agent the sub-agent tools
-- launched, or an Environment, is removed by what launched it, so it is not
-- one of these: every row from before this change is one of those, so false.
ALTER TABLE "agent_inheritance" ADD COLUMN "belongs_to_parent" boolean DEFAULT false NOT NULL;