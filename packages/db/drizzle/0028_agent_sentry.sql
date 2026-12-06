-- Sentry, per Agent. `control.agents.sentry` is the owner's switch: with it on,
-- Sentry's onboarding fills in the Agent's tool rules from its description, and
-- fills them in again when the description changes. The controller copies it to
-- the Agent's spec, where the onboarding watches for it. Off by default, so no
-- Agent's tool rules change on upgrade.
ALTER TABLE "control"."agents" ADD COLUMN "sentry" boolean DEFAULT false NOT NULL;