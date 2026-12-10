-- When the person closed or finished the welcome to the product, the modal the
-- UI opens on their first landing in the assistant's chat. Null until then, and
-- cleared by the onboarding reset, which replays the welcome. A person whose
-- assistant was already used before the welcome existed has passed their first
-- landing, so the backfill marks the welcome seen at that first use, and it
-- never opens for them.
ALTER TABLE "dambledore_provisioned" ADD COLUMN "welcomed_at" timestamp with time zone;--> statement-breakpoint
UPDATE "dambledore_provisioned" SET "welcomed_at" = "used_at" WHERE "used_at" IS NOT NULL;
