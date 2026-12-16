-- The company security policy: the plain-language text an Operator writes once
-- for every Agent (one row, its version counted up by every save), and the rules
-- Sentry splits from one version of it: the sentence, the operations or Agents it
-- covers, and the realm roles a person must hold. Both start empty, so no call is
-- decided differently on upgrade.
CREATE TABLE "company_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"policy_version" integer NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"operations" jsonb NOT NULL,
	"agents" text[] NOT NULL,
	"roles" text[] NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_security_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_by_email" text,
	"rules_version" integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX "company_rules_position_idx" ON "company_rules" USING btree ("position");