-- A sub-agent that another Agent created with its own API key, as
-- `dam agent create` does, belongs to that Agent: its creator reads and
-- deletes it, and it is deleted with its creator. A sub-agent that the
-- sub-agent tools launched, or an Environment, is removed by what launched it,
-- so it is not one of these: every row from before this change is one of
-- those, so false.
ALTER TABLE "agent_inheritance" ADD COLUMN "created_with_key" boolean DEFAULT false NOT NULL;
