-- Squashed v0.3.5 non-schema baseline: reporting views, passthrough views,
-- usage analytics views, control-schema functions/triggers/projection,
-- compatibility views, and initial seed rows that Drizzle's schema DSL does
-- not express.
--
-- Existing deployments at v0.3.5+ DO NOT run this file: its journal `when`
-- (1796055008053) matches the v0.3.5 watermark (0171_graduate_mcp_tool_approval),
-- so the migrator treats it as already-applied. Only fresh installs execute it,
-- right after 0000_squashed_baseline.sql. Views are in dependency order.

-- ----------------------------------------------------------------------------
-- Usage reporting helper views — referenced by core-team filters below
-- ----------------------------------------------------------------------------

CREATE VIEW "usage_core_actor_subs" AS
  SELECT actor_sub
  FROM actor_roles
  WHERE is_core = true;
--> statement-breakpoint

CREATE VIEW "usage_core_agents" AS
  SELECT DISTINCT a.id AS agent_id
  FROM agents a
  JOIN usage_core_actor_subs cs ON cs.actor_sub = a.owner_sub;
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Auth views (from activity_events, type='auth')
-- ----------------------------------------------------------------------------

CREATE VIEW "usage_auth_users_7d" AS
  SELECT
    actor_sub,
    MIN(occurred_at) AS first_seen,
    MAX(occurred_at) AS last_seen,
    COUNT(DISTINCT date_trunc('day', occurred_at AT TIME ZONE 'UTC')) AS active_days
  FROM activity_events
  WHERE type = 'auth'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '7 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY actor_sub;
--> statement-breakpoint

CREATE VIEW "usage_auth_surface_by_user" AS
  SELECT
    actor_sub,
    surface,
    COUNT(*) AS active_days,
    MAX(occurred_at) AS last_seen
  FROM activity_events
  WHERE type = 'auth'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY actor_sub, surface;
--> statement-breakpoint

CREATE VIEW "usage_auth_by_source_7d" AS
  SELECT
    surface,
    COUNT(*) AS user_days,
    COUNT(DISTINCT actor_sub) AS distinct_users
  FROM activity_events
  WHERE type = 'auth'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '7 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY surface
  ORDER BY user_days DESC;
--> statement-breakpoint

CREATE VIEW "usage_auth_by_source_day_7d" AS
  SELECT
    date_trunc('day', occurred_at AT TIME ZONE 'UTC')::date AS day,
    surface,
    COUNT(DISTINCT actor_sub) AS distinct_users
  FROM activity_events
  WHERE type = 'auth'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '7 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY day, surface
  ORDER BY day DESC, surface;
--> statement-breakpoint

CREATE VIEW "usage_multi_surface_users" AS
  SELECT
    actor_sub,
    array_agg(DISTINCT surface ORDER BY surface) AS surfaces,
    COUNT(DISTINCT surface) AS surface_count,
    COUNT(DISTINCT date_trunc('day', occurred_at AT TIME ZONE 'UTC')) AS active_days_total,
    MAX(occurred_at) AS last_seen
  FROM activity_events
  WHERE type = 'auth'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY actor_sub
  HAVING COUNT(DISTINCT surface) > 1
  ORDER BY surface_count DESC, active_days_total DESC;
--> statement-breakpoint

CREATE VIEW "usage_distinct_users_per_day_7d" AS
  SELECT
    date_trunc('day', occurred_at AT TIME ZONE 'UTC')::date AS day,
    COUNT(DISTINCT actor_sub) AS distinct_users
  FROM activity_events
  WHERE type = 'auth'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '7 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY day
  ORDER BY day DESC;
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Channel & schedule views
-- ----------------------------------------------------------------------------

CREATE VIEW "usage_channel_turns_by_agent" AS
  SELECT
    agent_id,
    surface AS channel,
    COUNT(*) AS turn_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS success_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS failure_count,
    MAX(occurred_at) AS last_turn
  FROM activity_events
  WHERE type = 'channel_turn'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY agent_id, surface;
--> statement-breakpoint

CREATE VIEW "usage_channel_turns_by_day_7d" AS
  SELECT
    date_trunc('day', occurred_at AT TIME ZONE 'UTC')::date AS day,
    surface AS channel,
    COUNT(*) AS turn_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS success_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS failure_count
  FROM activity_events
  WHERE type = 'channel_turn'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '7 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY day, surface
  ORDER BY day DESC, channel;
--> statement-breakpoint

CREATE VIEW "usage_channel_top_agents_30d" AS
  SELECT
    agent_id,
    surface AS channel,
    COUNT(*) AS turn_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS success_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS failure_count,
    MAX(occurred_at) AS last_turn
  FROM activity_events
  WHERE type = 'channel_turn'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '30 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND agent_id IS NOT NULL
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY agent_id, surface
  ORDER BY turn_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_schedule_fires_by_schedule" AS
  SELECT
    (payload->>'scheduleId') AS schedule_id,
    agent_id,
    COUNT(*) AS fire_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS delivered_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS delivery_failed_count,
    MIN(occurred_at) AS first_fire,
    MAX(occurred_at) AS last_fire
  FROM activity_events
  WHERE type = 'schedule_fire'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY schedule_id, agent_id
  ORDER BY fire_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_schedule_fires_by_agent" AS
  SELECT
    agent_id,
    COUNT(*) AS fire_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS delivered_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS delivery_failed_count,
    COUNT(DISTINCT (payload->>'scheduleId')) AS schedule_count,
    MIN(occurred_at) AS first_fire,
    MAX(occurred_at) AS last_fire
  FROM activity_events
  WHERE type = 'schedule_fire'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY agent_id
  ORDER BY fire_count DESC;
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Approvals, skills, egress, connections, file imports, and entry points
-- ----------------------------------------------------------------------------

CREATE VIEW "usage_approvals_summary_30d" AS
  SELECT
    type,
    status,
    COALESCE(verdict, '-') AS verdict,
    COUNT(*) AS approval_count
  FROM pending_approvals
  WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '30 days') AT TIME ZONE 'UTC'
    AND created_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY type, status, verdict
  ORDER BY approval_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_skill_installs_by_skill" AS
  SELECT
    source,
    name,
    COUNT(DISTINCT agent_id) AS agent_count,
    MIN(installed_at) AS first_install,
    MAX(installed_at) AS last_install
  FROM agent_skills
  WHERE agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY source, name
  ORDER BY agent_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_skill_installs_by_user" AS
  SELECT
    a.owner_sub AS actor_sub,
    COUNT(*) AS install_count,
    COUNT(DISTINCT s.name) AS distinct_skills,
    COUNT(DISTINCT s.source) AS distinct_sources
  FROM agent_skills s
  JOIN agents a ON a.id = s.agent_id
  WHERE s.agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY a.owner_sub
  ORDER BY install_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_egress_hosts_by_agent" AS
  SELECT
    agent_id,
    COUNT(DISTINCT host) AS distinct_hosts,
    COUNT(*) FILTER (WHERE status = 'active') AS active_rules,
    COUNT(*) FILTER (WHERE verdict = 'allow') AS allow_rules,
    COUNT(*) FILTER (WHERE verdict = 'deny') AS deny_rules
  FROM egress_rules
  WHERE agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY agent_id
  ORDER BY distinct_hosts DESC;
--> statement-breakpoint

CREATE VIEW "usage_connections_by_provider" AS
  SELECT
    COALESCE(payload->>'templateId', 'unknown') AS template_id,
    surface AS kind,
    COUNT(DISTINCT actor_sub) AS distinct_users,
    COUNT(*) AS connect_count,
    MAX(occurred_at) AS last_connected
  FROM activity_events
  WHERE type = 'connection_added'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY template_id, kind
  ORDER BY distinct_users DESC;
--> statement-breakpoint

CREATE VIEW "usage_connections_by_user" AS
  SELECT
    actor_sub,
    array_agg(
      DISTINCT COALESCE(payload->>'templateId', 'unknown')
      ORDER BY COALESCE(payload->>'templateId', 'unknown')
    ) AS providers,
    COUNT(DISTINCT COALESCE(payload->>'templateId', 'unknown')) AS distinct_provider_count,
    COUNT(DISTINCT payload->>'connectionKey') AS connection_count,
    MIN(occurred_at) AS first_connected,
    MAX(occurred_at) AS last_connected
  FROM activity_events
  WHERE type = 'connection_added'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY actor_sub
  ORDER BY distinct_provider_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_connection_churn_by_user" AS
  SELECT
    actor_sub,
    COUNT(*) FILTER (WHERE type = 'connection_added') AS adds,
    COUNT(*) FILTER (WHERE type = 'connection_removed') AS removes,
    COUNT(DISTINCT payload->>'templateId')
      FILTER (WHERE type = 'connection_added') AS providers_added,
    COUNT(DISTINCT payload->>'templateId')
      FILTER (WHERE type = 'connection_removed') AS providers_removed,
    COUNT(*) FILTER (WHERE payload->>'templateId' IS NULL)
      AS rows_without_provider
  FROM activity_events
  WHERE type IN ('connection_added', 'connection_removed')
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY actor_sub
  ORDER BY adds DESC;
--> statement-breakpoint

CREATE VIEW "usage_imports_by_agent" AS
  SELECT
    agent_id,
    COUNT(*) AS import_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS success_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS failure_count,
    SUM((payload->>'bytes')::bigint) FILTER (WHERE outcome = 'success') AS bytes_total,
    MAX(occurred_at) AS last_import
  FROM activity_events
  WHERE type = 'files_imported'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY agent_id
  ORDER BY import_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_imports_by_user" AS
  SELECT
    actor_sub,
    COUNT(*) AS import_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS success_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS failure_count,
    MIN(occurred_at) AS first_import,
    MAX(occurred_at) AS last_import
  FROM activity_events
  WHERE type = 'files_imported'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY actor_sub
  ORDER BY import_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_imports_by_day_7d" AS
  SELECT
    date_trunc('day', occurred_at AT TIME ZONE 'UTC')::date AS day,
    COUNT(*) AS import_count,
    COUNT(*) FILTER (WHERE outcome = 'success') AS success_count,
    COUNT(*) FILTER (WHERE outcome = 'failure') AS failure_count
  FROM activity_events
  WHERE type = 'files_imported'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '7 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND agent_id NOT IN (SELECT agent_id FROM usage_core_agents)
  GROUP BY day
  ORDER BY day DESC;
--> statement-breakpoint

CREATE VIEW "usage_entry_point_choices_30d" AS
  SELECT
    payload ->> 'choice' AS choice,
    COUNT(*) AS choice_count,
    COUNT(DISTINCT actor_sub) AS user_count
  FROM activity_events
  WHERE type = 'entry_point_chosen'
    AND occurred_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - INTERVAL '30 days') AT TIME ZONE 'UTC'
    AND occurred_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  GROUP BY payload ->> 'choice'
  ORDER BY choice_count DESC;
--> statement-breakpoint

CREATE VIEW "usage_first_entry_point_by_user" AS
  SELECT DISTINCT ON (actor_sub)
    actor_sub,
    payload ->> 'choice' AS first_choice,
    occurred_at AS chosen_at
  FROM activity_events
  WHERE type = 'entry_point_chosen'
    AND actor_sub IS NOT NULL
    AND actor_sub NOT IN (SELECT actor_sub FROM usage_core_actor_subs)
  ORDER BY actor_sub, occurred_at;
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Usage source passthrough views
-- ----------------------------------------------------------------------------

CREATE VIEW "usage_src_activity_events" AS
  SELECT id, type, actor_sub, agent_id, surface, outcome,
         payload - 'message' AS payload, occurred_at
  FROM activity_events;
--> statement-breakpoint

CREATE VIEW "usage_src_actor_roles" AS
  SELECT actor_sub, is_core, updated_at
  FROM actor_roles;
--> statement-breakpoint

CREATE VIEW "usage_src_agents" AS
  SELECT id, owner_sub, created_at, deleted_at, runtime_protocol_version,
         runtime_agent_version, runtime_capabilities, runtime_last_hello_at
  FROM agents;
--> statement-breakpoint

CREATE VIEW "usage_src_pending_approvals" AS
  SELECT id, type, agent_id, created_at, expires_at, resolved_at, verdict,
         status, delivered_at
  FROM pending_approvals;
--> statement-breakpoint

CREATE VIEW "usage_src_agent_skills" AS
  SELECT agent_id, source, name, version, content_hash, path, installed_at
  FROM agent_skills;
--> statement-breakpoint

CREATE VIEW "usage_src_skill_sources" AS
  SELECT id, name, git_url, path, created_at
  FROM skill_sources;
--> statement-breakpoint

CREATE VIEW "usage_src_egress_rules" AS
  SELECT id, agent_id, host, port, method, path_pattern, verdict, decided_at,
         status, source
  FROM egress_rules;
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Usage analytics base views
-- ----------------------------------------------------------------------------

CREATE VIEW "usage_users" AS
  SELECT actor_sub, first_seen_at
  FROM actor_roles
  WHERE is_core = false;
--> statement-breakpoint

CREATE VIEW "usage_user_messages" AS
  SELECT m.actor_sub, m.agent_id, m.occurred_at
  FROM (
    SELECT actor_sub, agent_id, occurred_at
    FROM activity_events
    WHERE type = 'session_turn'
      AND actor_sub IS NOT NULL
    UNION ALL
    SELECT COALESCE(e.actor_sub, l.actor_sub) AS actor_sub, e.agent_id, e.occurred_at
    FROM activity_events e
    LEFT JOIN external_actor_links l
      ON l.provider = e.surface
     AND l.external_actor_hash = e.payload ->> 'externalActorId'
    WHERE e.type = 'channel_turn'
      AND (e.payload ->> 'ambient') IS NULL
      AND (e.payload ->> 'reason') IS DISTINCT FROM 'recovery-nudge'
  ) m
  JOIN usage_users u ON u.actor_sub = m.actor_sub;
--> statement-breakpoint

CREATE VIEW "usage_active_days" AS
  SELECT DISTINCT a.actor_sub, (a.occurred_at AT TIME ZONE 'UTC')::date AS day
  FROM (
    SELECT actor_sub, occurred_at FROM usage_user_messages
    UNION ALL
    SELECT e.actor_sub, e.occurred_at
    FROM activity_events e
    JOIN usage_users u ON u.actor_sub = e.actor_sub
    WHERE e.type = 'schedule_fire'
  ) a;
--> statement-breakpoint

CREATE VIEW "usage_kit_agents" AS
  SELECT
    a.id AS agent_id,
    a.owner_sub AS actor_sub,
    a.starter_kit AS kit_id,
    a.created_at,
    a.onboarded_at,
    (a.onboarding_checklist IS NOT NULL) AS checklist_started
  FROM agents a
  JOIN usage_users u ON u.actor_sub = a.owner_sub
  WHERE a.starter_kit IS NOT NULL;
--> statement-breakpoint

CREATE VIEW "usage_feature_firsts" AS
  SELECT f.actor_sub, f.feature, MIN(f.occurred_at) AS first_at
  FROM (
    SELECT actor_sub, 'scheduling' AS feature, occurred_at
    FROM activity_events WHERE type = 'schedule_fire'
    UNION ALL
    SELECT actor_sub, 'artifact', occurred_at
    FROM activity_events WHERE type = 'artifact_published'
    UNION ALL
    SELECT actor_sub, 'skills', occurred_at
    FROM activity_events WHERE type = 'skill_source_added'
    UNION ALL
    SELECT actor_sub, 'slack_agent', occurred_at
    FROM activity_events
    WHERE type = 'channel_message_sent' AND surface = 'slack' AND outcome = 'success'
    UNION ALL
    SELECT m.actor_sub, 'starter_kit', m.occurred_at
    FROM usage_user_messages m
    JOIN usage_kit_agents k ON k.agent_id = m.agent_id AND k.actor_sub = m.actor_sub
  ) f
  JOIN usage_users u ON u.actor_sub = f.actor_sub
  GROUP BY f.actor_sub, f.feature;
--> statement-breakpoint

CREATE VIEW "usage_slack_setup_firsts" AS
  SELECT e.actor_sub, MIN(e.occurred_at) AS first_at
  FROM activity_events e
  JOIN usage_users u ON u.actor_sub = e.actor_sub
  WHERE e.type = 'slack_channel_bound'
     OR (e.type = 'connection_added' AND e.payload ->> 'templateId' = 'slack')
  GROUP BY e.actor_sub;
--> statement-breakpoint

CREATE VIEW "usage_agents_created" AS
  SELECT a.id AS agent_id, a.owner_sub, a.created_at, a.starter_kit AS kit_id
  FROM agents a
  JOIN usage_users u ON u.actor_sub = a.owner_sub
  WHERE a.spawned_by_agent_id IS NULL;
--> statement-breakpoint

CREATE VIEW "usage_agent_oom_restarts" AS
  SELECT
    e.agent_id,
    (e.occurred_at AT TIME ZONE 'UTC')::date AS day,
    e.payload ->> 'cpu' AS cpu,
    e.payload ->> 'memory' AS memory
  FROM activity_events e
  JOIN usage_users u ON u.actor_sub = e.actor_sub
  WHERE e.type = 'agent_oom';
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Control schema functions, triggers, and controller grant projection
-- ----------------------------------------------------------------------------

CREATE FUNCTION control.agents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'control.agents.id is immutable (agent %)', OLD.id;
  END IF;
  IF NEW.owner_sub IS DISTINCT FROM OLD.owner_sub THEN
    RAISE EXCEPTION 'control.agents.owner_sub is immutable (agent %)', OLD.id;
  END IF;
  IF NEW.incarnation IS DISTINCT FROM OLD.incarnation THEN
    RAISE EXCEPTION 'control.agents.incarnation is immutable (agent %)', OLD.id;
  END IF;
  IF NEW.environment_of IS DISTINCT FROM OLD.environment_of THEN
    RAISE EXCEPTION 'control.agents.environment_of is immutable (agent %)', OLD.id;
  END IF;
  IF NEW.link_from IS DISTINCT FROM OLD.link_from THEN
    RAISE EXCEPTION 'control.agents.link_from is immutable (agent %)', OLD.id;
  END IF;

  IF (NEW.image, NEW.harness, NEW.image_pull_secret_ref, NEW.secret_ref,
      NEW.hibernation_timeout_ns, NEW.nested_virtualization,
      NEW.require_connection_address, NEW.telemetry_attribution_id,
      NEW.cpu_limit, NEW.memory_limit, NEW.disk_size, NEW.sweepable)
     IS DISTINCT FROM
     (OLD.image, OLD.harness, OLD.image_pull_secret_ref, OLD.secret_ref,
      OLD.hibernation_timeout_ns, OLD.nested_virtualization,
      OLD.require_connection_address, OLD.telemetry_attribution_id,
      OLD.cpu_limit, OLD.memory_limit, OLD.disk_size, OLD.sweepable)
  THEN
    NEW.generation := OLD.generation + 1;
  END IF;

  IF NEW.hibernation_timeout_ns IS DISTINCT FROM OLD.hibernation_timeout_ns
     OR NEW.sweepable IS DISTINCT FROM OLD.sweepable
  THEN
    UPDATE control.agent_signals SET version = version WHERE agent_id = NEW.id;
  END IF;

  RETURN NEW;
END $$;
--> statement-breakpoint

CREATE TRIGGER agents_guard BEFORE UPDATE ON control.agents
  FOR EACH ROW EXECUTE FUNCTION control.agents_guard();
--> statement-breakpoint

CREATE FUNCTION control.bump_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
--> statement-breakpoint

CREATE TRIGGER agent_signals_bump_version BEFORE UPDATE ON control.agent_signals
  FOR EACH ROW EXECUTE FUNCTION control.bump_version();
--> statement-breakpoint

CREATE TRIGGER agent_status_bump_version BEFORE UPDATE ON control.agent_status
  FOR EACH ROW EXECUTE FUNCTION control.bump_version();
--> statement-breakpoint

CREATE TRIGGER agent_kit_state_bump_version BEFORE UPDATE ON control.agent_kit_state
  FOR EACH ROW EXECUTE FUNCTION control.bump_version();
--> statement-breakpoint

CREATE FUNCTION control.bump_agents_generation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE control.agents SET generation = generation + 1 WHERE id = OLD.agent_id;
    RETURN OLD;
  END IF;
  UPDATE control.agents SET generation = generation + 1 WHERE id = NEW.agent_id;
  IF TG_OP = 'UPDATE' AND NEW.agent_id IS DISTINCT FROM OLD.agent_id THEN
    UPDATE control.agents SET generation = generation + 1 WHERE id = OLD.agent_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

CREATE TRIGGER agent_l7_hosts_bump_generation
  AFTER INSERT OR UPDATE OR DELETE ON control.agent_l7_hosts
  FOR EACH ROW EXECUTE FUNCTION control.bump_agents_generation();
--> statement-breakpoint

CREATE TRIGGER connection_grants_bump_generation
  AFTER INSERT OR DELETE OR UPDATE OF connection_id, agent_id ON public.connection_grants
  FOR EACH ROW EXECUTE FUNCTION control.bump_agents_generation();
--> statement-breakpoint

CREATE FUNCTION control.agent_l7_hosts_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  total integer;
BEGIN
  SELECT count(*) INTO total FROM control.agent_l7_hosts WHERE agent_id = NEW.agent_id;
  IF total > 256 THEN
    RAISE EXCEPTION 'an Agent may carry at most 256 L7 hosts (agent % has %)', NEW.agent_id, total;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint

CREATE CONSTRAINT TRIGGER agent_l7_hosts_cap
  AFTER INSERT OR UPDATE ON control.agent_l7_hosts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION control.agent_l7_hosts_cap();
--> statement-breakpoint

CREATE FUNCTION control.notify_agent_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_data jsonb;
  agent_id text;
  payload jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_data := to_jsonb(OLD);
  ELSE
    row_data := to_jsonb(NEW);
  END IF;

  IF TG_TABLE_NAME = 'user_budgets' THEN
    payload := jsonb_build_object('t', TG_TABLE_NAME, 'op', left(TG_OP, 1));
  ELSE
    agent_id := COALESCE(row_data->>'agent_id', row_data->>'id');
    payload := jsonb_build_object('t', TG_TABLE_NAME, 'op', left(TG_OP, 1), 'id', agent_id);
  END IF;

  IF TG_TABLE_NAME = 'agent_signals' AND TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'last_activity_at' - 'last_activity_token' - 'version' - 'updated_at')
       IS NOT DISTINCT FROM
       (to_jsonb(OLD) - 'last_activity_at' - 'last_activity_token' - 'version' - 'updated_at')
    THEN
      payload := payload || jsonb_build_object('hot', true);
    END IF;
  END IF;

  PERFORM pg_notify('agent_changes', payload::text);
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

CREATE TRIGGER agents_notify AFTER INSERT OR UPDATE OR DELETE ON control.agents
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE TRIGGER agent_signals_notify AFTER INSERT OR UPDATE OR DELETE ON control.agent_signals
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE TRIGGER agent_status_notify AFTER INSERT OR UPDATE OR DELETE ON control.agent_status
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE TRIGGER agent_conditions_notify AFTER INSERT OR UPDATE OR DELETE ON control.agent_conditions
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE TRIGGER agent_l7_hosts_notify AFTER INSERT OR UPDATE OR DELETE ON control.agent_l7_hosts
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE TRIGGER user_budgets_notify AFTER INSERT OR UPDATE OR DELETE ON control.user_budgets
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE TRIGGER agent_kit_state_notify
  AFTER INSERT OR UPDATE OR DELETE ON control.agent_kit_state
  FOR EACH ROW EXECUTE FUNCTION control.notify_agent_change();
--> statement-breakpoint

CREATE FUNCTION control.bump_status_on_condition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE control.agent_status SET version = version WHERE agent_id = OLD.agent_id;
    RETURN OLD;
  END IF;
  UPDATE control.agent_status SET version = version WHERE agent_id = NEW.agent_id;
  RETURN NEW;
END $$;
--> statement-breakpoint

CREATE TRIGGER agent_conditions_bump_status
  AFTER INSERT OR UPDATE OR DELETE ON control.agent_conditions
  FOR EACH ROW EXECUTE FUNCTION control.bump_status_on_condition();
--> statement-breakpoint

CREATE VIEW control.agent_connection_grants AS
  SELECT agent_id, connection_id FROM public.connection_grants;
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Compatibility view for login testimonial photos (v0.3.5 rename from avatar_images)
-- ----------------------------------------------------------------------------

CREATE VIEW "avatar_images" AS
SELECT "id", "png", "owner_sub", "created_at" FROM "login_testimonial_photos";
--> statement-breakpoint

-- ----------------------------------------------------------------------------
-- Seed rows
-- ----------------------------------------------------------------------------

INSERT INTO "spend_metering" ("id", "started_at")
SELECT 1, coalesce(
  (SELECT min("day")::timestamp AT TIME ZONE 'UTC' FROM "spend_daily"),
  now()
)
ON CONFLICT ("id") DO NOTHING;
