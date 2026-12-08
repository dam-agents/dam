-- An Agent's own policy: the plain-language text its owner writes in the
-- Agent's General settings (one row per Agent, its version counted up by every
-- save), and the rules Sentry splits from one version of it, scoped to that
-- Agent: grant or restrict, the clause, the operations and the realm roles.
-- Both start empty, so no call is decided differently on upgrade.
CREATE TYPE "public"."policy_rule_kind" AS ENUM('grant', 'restrict');--> statement-breakpoint
CREATE TABLE "agent_policies" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_by_email" text,
	"rules_version" integer
);
--> statement-breakpoint
CREATE TABLE "agent_policy_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" text NOT NULL,
	"policy_version" integer NOT NULL,
	"position" integer NOT NULL,
	"kind" "policy_rule_kind" NOT NULL,
	"text" text NOT NULL,
	"operations" jsonb NOT NULL,
	"roles" text[] NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_policy_rules" ADD CONSTRAINT "agent_policy_rules_agent_id_agent_policies_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent_policies"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_policy_rules_position_idx" ON "agent_policy_rules" USING btree ("agent_id","position");