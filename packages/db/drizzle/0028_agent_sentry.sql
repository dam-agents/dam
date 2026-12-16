-- Sentry, per Agent. `control.agents.sentry` is the owner's switch: with it on,
-- the rules split from the company security policy, and from the Agent's own
-- policy, decide the Agent's tool calls. The controller copies it to the
-- Agent's spec. Off by default, so no Agent's tool calls are decided
-- differently on upgrade.
ALTER TABLE "control"."agents" ADD COLUMN "sentry" boolean DEFAULT false NOT NULL;