-- On a tool rule a person set, the rule the Agent's description gives the same
-- scope, so the owner can reset the rule to the description's. Null everywhere
-- on upgrade: the description's rules are written again on its next onboarding.
-- Whether a person chose a rule: null on every row written before, which says
-- neither, so such a row behaves as before.
ALTER TABLE "tool_rules" ADD COLUMN "described_mode" "tool_rule_mode";--> statement-breakpoint
ALTER TABLE "tool_rules" ADD COLUMN "described_reason" text;--> statement-breakpoint
ALTER TABLE "tool_rules" ADD COLUMN "chosen" boolean;