-- A finished satellite Job's outcome goes back to the Session whose tool call
-- started it (#7611). Nullable: Jobs already in flight carry no Session and
-- keep opening a new one.
--
-- The 0.3.7 release carries this column too, as its own
-- 0024_satellite_job_session, stamped before 0024_api_key_egress_allowances so
-- that an upgrade from it still runs that migration. Such an upgrade runs this
-- one as well, on a table that already has the column, so the column is added
-- only when it is missing.
ALTER TABLE "satellite_jobs" ADD COLUMN IF NOT EXISTS "session_id" text;