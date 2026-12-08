-- A company rule now grants or restricts. Every rule stored so far restricts,
-- which is all a company rule could do until now, so no call is decided
-- differently on upgrade; Sentry gives each new rule its kind.
ALTER TABLE "company_rules" ADD COLUMN "kind" "policy_rule_kind" DEFAULT 'restrict' NOT NULL;