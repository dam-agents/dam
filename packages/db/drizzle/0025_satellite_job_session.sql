-- A finished satellite Job's outcome goes back to the Session whose tool call
-- started it (#7611). Nullable: Jobs already in flight carry no Session and
-- keep opening a new one.
ALTER TABLE "satellite_jobs" ADD COLUMN "session_id" text;