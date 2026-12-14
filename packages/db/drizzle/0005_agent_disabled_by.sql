-- Who disabled an Agent: "owner" when its owner did, otherwise the Agent
-- Editor's email, so the UI can say who stopped it. Written with the disabled
-- mark and cleared with it on enable. No backfill: an Agent disabled before
-- this column existed shows no name. The controller does not read it.
ALTER TABLE "control"."agent_signals" ADD COLUMN "disabled_by" text;