-- The left nav tree reads an Agent's Sessions from the attention record so it
-- never wakes a sleeping Agent. It needs two facts the record did not hold:
-- whether the last turn failed, and when the owner last sent a prompt. The
-- index serves the tree's read of one owner's rows; the tree groups them by
-- Agent in code.
ALTER TABLE "attention_records" ADD COLUMN "failed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attention_records" ADD COLUMN "prompted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "attention_records_owner_agent_prompted_idx" ON "attention_records" USING btree ("owner_sub","agent_id","prompted_at");