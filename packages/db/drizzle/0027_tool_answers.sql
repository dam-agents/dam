-- Ask once remembers the answer someone gave when its rule asked, one row per
-- tool rule, so the policy can follow it on later calls without asking. An
-- answer covers exactly what its rule covers and holds until it is reset; it
-- goes with its rule, so a rule that is deleted or written again drops it, and
-- the trigger below also drops it when a rule's mode is changed in place, so
-- no rule is ever decided by an answer given under another mode.
CREATE TYPE "public"."tool_answer_verdict" AS ENUM('allow', 'deny');--> statement-breakpoint
CREATE TABLE "tool_answers" (
	"rule_id" uuid PRIMARY KEY NOT NULL,
	"verdict" "tool_answer_verdict" NOT NULL,
	"answered_by" text NOT NULL,
	"answered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tool_answers" ADD CONSTRAINT "tool_answers_rule_id_tool_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."tool_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION public.tool_answers_drop_on_mode_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.mode IS DISTINCT FROM OLD.mode THEN
    DELETE FROM public.tool_answers WHERE rule_id = OLD.id;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER tool_rules_drop_answer_on_mode_change
  AFTER UPDATE OF mode ON public.tool_rules
  FOR EACH ROW EXECUTE FUNCTION public.tool_answers_drop_on_mode_change();
