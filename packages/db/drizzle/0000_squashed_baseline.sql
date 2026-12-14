-- Squashed v0.3.5 baseline — generated table, index, enum, schema, and
-- constraint DDL from schema.ts at v0.3.5, collapsing migrations 0000-0171.
-- Non-schema SQL objects (views, functions, triggers, and seed rows) live in
-- 0001_baseline_views_and_triggers.sql.
--
-- Existing deployments at v0.3.5+ DO NOT run this file: the migrator gates
-- each migration on its journal `when`, and this entry's `when` (1796055008052)
-- predates the v0.3.5 watermark (1796055008053), so it is skipped. Only fresh
-- installs (empty __drizzle_migrations) execute it.

CREATE SCHEMA "control";
--> statement-breakpoint
CREATE TYPE "public"."activity_outcome" AS ENUM('success', 'failure');--> statement-breakpoint
CREATE TYPE "public"."slack_credential_state" AS ENUM('active', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."slack_dm_bridge_state" AS ENUM('active', 'revoking', 'revoked');--> statement-breakpoint
CREATE TABLE "activity_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"actor_sub" text,
	"agent_id" text,
	"surface" text,
	"outcome" "activity_outcome" NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "actor_roles" (
	"actor_sub" text PRIMARY KEY NOT NULL,
	"is_core" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_case_studies" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"edition_week_start" date NOT NULL,
	"window_start" text NOT NULL,
	"window_end" text NOT NULL,
	"content" text NOT NULL,
	"content_source" text DEFAULT 'submitted' NOT NULL,
	"harness_image" text,
	"artifact_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_chat_form_preferences" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"preferences" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_child_egress_grants" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_cost_reviews" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_editors" (
	"agent_id" text NOT NULL,
	"email" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_editors_agent_id_email_pk" PRIMARY KEY("agent_id","email")
);
--> statement-breakpoint
CREATE TABLE "agent_env" (
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "agent_env_agent_id_name_pk" PRIMARY KEY("agent_id","name")
);
--> statement-breakpoint
CREATE TABLE "agent_environment_agent_members" (
	"owning_agent_id" text NOT NULL,
	"member_agent_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_environment_agent_members_owning_agent_id_member_agent_id_pk" PRIMARY KEY("owning_agent_id","member_agent_id")
);
--> statement-breakpoint
CREATE TABLE "agent_environment_members" (
	"owning_agent_id" text NOT NULL,
	"email" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_environment_members_owning_agent_id_email_pk" PRIMARY KEY("owning_agent_id","email")
);
--> statement-breakpoint
CREATE TABLE "agent_hidden_skill_sources" (
	"agent_id" text NOT NULL,
	"git_url" text NOT NULL,
	"path" text DEFAULT '' NOT NULL,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_hidden_skill_sources_agent_id_git_url_path_pk" PRIMARY KEY("agent_id","git_url","path")
);
--> statement-breakpoint
CREATE TABLE "agent_inheritance" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"parent_agent_id" text NOT NULL,
	"connections_from" text NOT NULL,
	"egress_from" text DEFAULT 'parent' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_keys" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_public_profiles" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"owner_sub" text NOT NULL,
	"deleted_at" timestamp with time zone,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_sessions" (
	"agent_id" text NOT NULL,
	"session_id" text NOT NULL,
	"mode" text NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_sessions_agent_id_session_id_pk" PRIMARY KEY("agent_id","session_id")
);
--> statement-breakpoint
CREATE TABLE "agent_skill_publishes" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"skill_name" text NOT NULL,
	"source_id" text NOT NULL,
	"source_name" text NOT NULL,
	"source_git_url" text NOT NULL,
	"pr_url" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pr_state" text,
	"pr_state_checked_at" timestamp with time zone,
	"pr_etag" text,
	"pr_state_check_failures" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_skills" (
	"agent_id" text NOT NULL,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"content_hash" text,
	"path" text,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_skills_agent_id_source_name_pk" PRIMARY KEY("agent_id","source","name")
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"runtime_protocol_version" text,
	"runtime_capabilities" jsonb,
	"runtime_last_hello_at" timestamp with time zone,
	"runtime_agent_version" text,
	"harness_config_snapshot" jsonb,
	"session_pair" jsonb,
	"channel_session_pair" jsonb,
	"scheduled_session_pair" jsonb,
	"tool_approval" text,
	"session_profile" text,
	"platform_subagent_profile" text,
	"platform_subagent_settings" jsonb,
	"default_model_note" jsonb,
	"skills_snapshot" jsonb,
	"onboarding_checklist" jsonb,
	"starter_kit" text,
	"onboarded_at" timestamp with time zone,
	"spawned_by_agent_id" text,
	CONSTRAINT "agents_session_pair_xor_profile" CHECK ("agents"."session_profile" is null or "agents"."session_pair" is null),
	CONSTRAINT "agents_platform_subagent_xor_profile" CHECK ("agents"."platform_subagent_profile" is null or "agents"."platform_subagent_settings" is null)
);
--> statement-breakpoint
CREATE TABLE "api_key_revocations" (
	"key_id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"connection_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"agent_ids" text[],
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "artifact_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_schedules" (
	"owner" text NOT NULL,
	"kind" text NOT NULL,
	"agent_id" text NOT NULL,
	"schedule_id" text,
	"level" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_schedules_owner_kind_pk" PRIMARY KEY("owner","kind")
);
--> statement-breakpoint
CREATE TABLE "attention_records" (
	"agent_id" text NOT NULL,
	"session_id" text NOT NULL,
	"owner_sub" text NOT NULL,
	"mode" text NOT NULL,
	"type" text NOT NULL,
	"title" text,
	"schedule_id" text,
	"thread_ts" text,
	"harness" text,
	"created_at" timestamp with time zone NOT NULL,
	"activity_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"working" boolean DEFAULT false NOT NULL,
	"started_by_sub" text,
	"started_by_email" text,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attention_records_agent_id_session_id_pk" PRIMARY KEY("agent_id","session_id")
);
--> statement-breakpoint
CREATE TABLE "attention_state" (
	"user_sub" text NOT NULL,
	"item_kind" text NOT NULL,
	"item_id" text NOT NULL,
	"dismissed_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attention_state_user_sub_item_kind_item_id_pk" PRIMARY KEY("user_sub","item_kind","item_id")
);
--> statement-breakpoint
CREATE TABLE "avatar_unlocks" (
	"owner" text NOT NULL,
	"task" text NOT NULL,
	"character" text NOT NULL,
	"unlocked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	"picked_at" timestamp with time zone,
	CONSTRAINT "avatar_unlocks_owner_task_pk" PRIMARY KEY("owner","task")
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"agent_id" text NOT NULL,
	"owner" text NOT NULL,
	"type" text NOT NULL,
	"config" jsonb NOT NULL,
	"profile_id" text,
	"session_pair" jsonb,
	"platform_subagent_profile" text,
	"platform_subagent_settings" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channels_session_pair_xor_profile" CHECK ("channels"."profile_id" is null or "channels"."session_pair" is null),
	CONSTRAINT "channels_platform_subagent_xor_profile" CHECK ("channels"."platform_subagent_profile" is null or "channels"."platform_subagent_settings" is null)
);
--> statement-breakpoint
CREATE TABLE "connection_grants" (
	"connection_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"preferred" boolean DEFAULT false NOT NULL,
	"tool_access" jsonb,
	CONSTRAINT "connection_grants_connection_id_agent_id_pk" PRIMARY KEY("connection_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"template_id" text NOT NULL,
	"name" text NOT NULL,
	"inputs" jsonb NOT NULL,
	"auth" jsonb NOT NULL,
	"contributions" jsonb NOT NULL,
	"tool_access" jsonb,
	"parent_id" text,
	"is_parent" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connections_parent_has_no_parent" CHECK (NOT ("connections"."is_parent" AND "connections"."parent_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "dambledore_provisioned" (
	"owner" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"state" text DEFAULT 'creating' NOT NULL,
	"legacy" boolean DEFAULT false NOT NULL,
	"used_at" timestamp with time zone,
	"reset_at" timestamp with time zone,
	"first_result_kind" text,
	"first_result_ref" text,
	"first_result_at" timestamp with time zone,
	"first_result_completed_at" timestamp with time zone,
	"onboarding_epoch" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "egress_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"host" text NOT NULL,
	"port" integer,
	"method" text NOT NULL,
	"path_pattern" text NOT NULL,
	"verdict" text NOT NULL,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"preset_source" text
);
--> statement-breakpoint
CREATE TABLE "environment_access_lists" (
	"owning_agent_id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"emails" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "environment_agent_members" (
	"environment_id" text NOT NULL,
	"member_agent_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_agent_members_environment_id_member_agent_id_pk" PRIMARY KEY("environment_id","member_agent_id")
);
--> statement-breakpoint
CREATE TABLE "environment_agent_visits" (
	"environment_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"last_opened_at" timestamp with time zone NOT NULL,
	CONSTRAINT "environment_agent_visits_environment_id_agent_id_pk" PRIMARY KEY("environment_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "environment_members" (
	"environment_id" text NOT NULL,
	"email" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_members_environment_id_email_pk" PRIMARY KEY("environment_id","email")
);
--> statement-breakpoint
CREATE TABLE "environments" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"owning_agent_id" text NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"host" text NOT NULL,
	"endpoints" jsonb NOT NULL,
	"access" jsonb,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "external_actor_links" (
	"provider" text NOT NULL,
	"external_actor_hash" text NOT NULL,
	"actor_sub" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_actor_links_provider_external_actor_hash_pk" PRIMARY KEY("provider","external_actor_hash")
);
--> statement-breakpoint
CREATE TABLE "getting_started_checklists" (
	"owner" text PRIMARY KEY NOT NULL,
	"dismissed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "harness_config_resets" (
	"reset" text NOT NULL,
	"agent_id" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "harness_config_resets_reset_agent_id_pk" PRIMARY KEY("reset","agent_id")
);
--> statement-breakpoint
CREATE TABLE "identity_links" (
	"provider" text NOT NULL,
	"external_user_id" text NOT NULL,
	"keycloak_sub" text NOT NULL,
	"team_id" text,
	"source" text DEFAULT 'oauth' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_links_provider_external_user_id_pk" PRIMARY KEY("provider","external_user_id")
);
--> statement-breakpoint
CREATE TABLE "invocation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"invocation_id" text NOT NULL,
	"prompt" text DEFAULT '' NOT NULL,
	"script" text,
	"result_schema" jsonb,
	"ttl_ms" integer,
	"status" text DEFAULT 'running' NOT NULL,
	"result" jsonb,
	"error_reason" text,
	"exit_code" integer,
	"output" jsonb,
	"output_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"origin" text DEFAULT 'script' NOT NULL,
	"driver_session_id" text,
	"session_id" text,
	"cancel_pending" boolean DEFAULT false NOT NULL,
	"awaited_until" timestamp with time zone,
	"claimed_until" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"delivered_in_turn" boolean DEFAULT false NOT NULL,
	"woke_at" timestamp with time zone,
	"question" jsonb,
	"answer_by" timestamp with time zone,
	"continued_by" text,
	"answer" jsonb
);
--> statement-breakpoint
CREATE TABLE "invocations" (
	"id" text PRIMARY KEY NOT NULL,
	"driver_agent_id" text NOT NULL,
	"root_driver_id" text NOT NULL,
	"owner" text NOT NULL,
	"label" text,
	"template_id" text,
	"image" text,
	"connections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ttl_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reaped_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"keep_until" timestamp with time zone,
	"egress_answers" jsonb,
	"transcript_captured" boolean DEFAULT false NOT NULL,
	"transcript_truncated" boolean DEFAULT false NOT NULL,
	"harness_config" jsonb,
	"driver_session_id" text
);
--> statement-breakpoint
CREATE TABLE "kb_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"owner" text NOT NULL,
	"secret" text NOT NULL,
	"public_name" text,
	"roots" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"snapshot_id" text,
	"snapshot_manifest_key" text,
	"snapshot_created_at" timestamp with time zone,
	"document_count" integer,
	"total_size_bytes" bigint,
	"publish_state" text DEFAULT 'idle' NOT NULL,
	"publish_error" text,
	"publish_token" text,
	"stale_snapshots" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"query_count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"dirty_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_artifact_versions" (
	"artifact_id" text NOT NULL,
	"version" integer NOT NULL,
	"session_id" text,
	"author" text,
	"storage_ref" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_artifact_versions_artifact_id_version_pk" PRIMARY KEY("artifact_id","version")
);
--> statement-breakpoint
CREATE TABLE "library_artifact_viewers" (
	"artifact_id" text NOT NULL,
	"email" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_artifact_viewers_artifact_id_email_pk" PRIMARY KEY("artifact_id","email")
);
--> statement-breakpoint
CREATE TABLE "library_artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"agent_id" text,
	"folder_id" text,
	"title" text NOT NULL,
	"icon" text,
	"slug" text NOT NULL,
	"source_path" text,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"file_name" text NOT NULL,
	"storage_ref" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"interactive" boolean DEFAULT false NOT NULL,
	"prompt_profile_id" text,
	"prompt_session_pair" jsonb,
	"prompt_subagent_profile" text,
	"prompt_subagent_settings" jsonb,
	"expires_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_artifacts_prompt_pair_xor_profile" CHECK ("library_artifacts"."prompt_profile_id" is null or "library_artifacts"."prompt_session_pair" is null),
	CONSTRAINT "library_artifacts_prompt_subagent_xor_profile" CHECK ("library_artifacts"."prompt_subagent_profile" is null or "library_artifacts"."prompt_subagent_settings" is null)
);
--> statement-breakpoint
CREATE TABLE "login_testimonial_photos" (
	"id" text PRIMARY KEY NOT NULL,
	"png" "bytea" NOT NULL,
	"owner_sub" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_testimonials" (
	"id" text PRIMARY KEY NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT '' NOT NULL,
	"quote" text NOT NULL,
	"photo_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile_defaults" (
	"owner" text PRIMARY KEY NOT NULL,
	"profile_id" text,
	"session_pair" jsonb,
	CONSTRAINT "profile_defaults_profile_xor_pair" CHECK (("profile_defaults"."profile_id" is null) <> ("profile_defaults"."session_pair" is null))
);
--> statement-breakpoint
CREATE TABLE "outage_alerts" (
	"owner_sub" text NOT NULL,
	"template_id" text NOT NULL,
	"state" text NOT NULL,
	"reason" text NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"told_at" timestamp with time zone NOT NULL,
	"recovered_at" timestamp with time zone,
	"agents" jsonb NOT NULL,
	"status_page_url" text,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outage_alerts_owner_sub_template_id_pk" PRIMARY KEY("owner_sub","template_id")
);
--> statement-breakpoint
CREATE TABLE "owner_request_card_items" (
	"card_id" text NOT NULL,
	"request_kind" text NOT NULL,
	"request_id" text NOT NULL,
	"host" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owner_request_card_items_card_id_request_id_pk" PRIMARY KEY("card_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "owner_request_cards" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"agent_id" text NOT NULL,
	"team_id" text NOT NULL,
	"kind" text NOT NULL,
	"dm_channel" text,
	"message_ts" text,
	"posted_at" timestamp with time zone,
	"threads" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"buttons" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"agent_name" text,
	"last_change" timestamp with time zone DEFAULT now() NOT NULL,
	"sealed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "owner_request_dismissals" (
	"owner_sub" text NOT NULL,
	"agent_id" text NOT NULL,
	"host" text NOT NULL,
	"until" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_request_dismissals_owner_sub_agent_id_host_pk" PRIMARY KEY("owner_sub","agent_id","host")
);
--> statement-breakpoint
CREATE TABLE "owner_request_list_buttons" (
	"owner_sub" text NOT NULL,
	"key" text NOT NULL,
	"request_ids" jsonb NOT NULL,
	"drawn_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owner_request_list_buttons_owner_sub_key_pk" PRIMARY KEY("owner_sub","key")
);
--> statement-breakpoint
CREATE TABLE "pending_approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"agent_id" text NOT NULL,
	"owner_sub" text NOT NULL,
	"session_id" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"verdict" text,
	"decided_by" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"delivered_at" timestamp with time zone,
	"owner_route" text
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"harness" text NOT NULL,
	"provider_template" text NOT NULL,
	"model" text NOT NULL,
	"subagent_provider_template" text,
	"subagent_model" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_subagent_xor_template" CHECK (("profiles"."subagent_provider_template" is null) = ("profiles"."subagent_model" is null))
);
--> statement-breakpoint
CREATE TABLE "provider_model_prices" (
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"row" jsonb NOT NULL,
	"free_search_quota" boolean DEFAULT false NOT NULL,
	"incomplete" text[] DEFAULT '{}' NOT NULL,
	"run_id" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "provider_model_prices_pk" PRIMARY KEY("provider","model")
);
--> statement-breakpoint
CREATE TABLE "provider_price_reads" (
	"connection_id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_refused_at" timestamp with time zone,
	"last_status" integer,
	"model_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "public_image_urls" (
	"sha256" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resource_alerts" (
	"owner_sub" text NOT NULL,
	"kind" text NOT NULL,
	"level" text NOT NULL,
	"notified_level" text,
	"notified_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_alerts_owner_sub_kind_pk" PRIMARY KEY("owner_sub","kind")
);
--> statement-breakpoint
CREATE TABLE "runtime_events" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"version" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"dispatched_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"reported_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "runtime_state_outbox" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"last_enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_settled_version" bigint DEFAULT 0 NOT NULL,
	"last_applied_version" bigint DEFAULT 0 NOT NULL,
	"last_applied_hash" text,
	"last_applied_at" timestamp with time zone,
	"apply_failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"apply_attempts" integer DEFAULT 0 NOT NULL,
	"dropped_contribution_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "satellite_grants" (
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"agent_id" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "satellite_grants_owner_name_agent_id_pk" PRIMARY KEY("owner","name","agent_id")
);
--> statement-breakpoint
CREATE TABLE "satellite_jobs" (
	"owner" text NOT NULL,
	"satellite" text NOT NULL,
	"sequence" integer NOT NULL,
	"agent_id" text NOT NULL,
	"tool" text NOT NULL,
	"args" jsonb NOT NULL,
	"status" text NOT NULL,
	"is_error" boolean DEFAULT false NOT NULL,
	"exit_code" integer,
	"output" text,
	"images" jsonb,
	"truncated" boolean DEFAULT false NOT NULL,
	"reason" text,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"cancel_sent_at" timestamp with time zone,
	"transfer_token_hash" text,
	"transfer_direction" text,
	"delivered_at" timestamp with time zone,
	"woke_at" timestamp with time zone,
	"awaited_until" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "satellite_jobs_owner_satellite_sequence_pk" PRIMARY KEY("owner","satellite","sequence")
);
--> statement-breakpoint
CREATE TABLE "satellites" (
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'tools' NOT NULL,
	"files_writable" boolean DEFAULT false NOT NULL,
	"description" text,
	"host" text,
	"max_concurrent" integer NOT NULL,
	"tools" jsonb NOT NULL,
	"next_sequence" integer DEFAULT 1 NOT NULL,
	"incarnation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"draining" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "satellites_owner_name_pk" PRIMARY KEY("owner","name")
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"spec" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run" timestamp with time zone,
	"last_fired_at" timestamp with time zone,
	"last_fired_result" text,
	"last_declined_at" timestamp with time zone,
	"declined_count" integer DEFAULT 0 NOT NULL,
	"last_precheck_error" text,
	"precheck_failed_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_pins" (
	"owner" text NOT NULL,
	"agent_id" text NOT NULL,
	"session_id" text NOT NULL,
	"pinned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_pins_owner_agent_id_session_id_pk" PRIMARY KEY("owner","agent_id","session_id")
);
--> statement-breakpoint
CREATE TABLE "sidebar_agent_order" (
	"owner" text NOT NULL,
	"agent_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "sidebar_agent_order_owner_agent_id_pk" PRIMARY KEY("owner","agent_id")
);
--> statement-breakpoint
CREATE TABLE "skill_sets" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"skills" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"git_url" text NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slack_dm_bridges" (
	"agent_id" text NOT NULL,
	"team_id" text NOT NULL,
	"dm_channel_id" text NOT NULL,
	"owner_sub" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"state" "slack_dm_bridge_state" DEFAULT 'active' NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"hello_claimed_at" timestamp with time zone,
	"hello_claim_token" text,
	"hello_posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_dm_bridges_agent_id_team_id_dm_channel_id_pk" PRIMARY KEY("agent_id","team_id","dm_channel_id")
);
--> statement-breakpoint
CREATE TABLE "slack_ignored_apps" (
	"channel_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"name" text NOT NULL,
	"ignored_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_ignored_apps_channel_id_bot_id_pk" PRIMARY KEY("channel_id","bot_id")
);
--> statement-breakpoint
CREATE TABLE "slack_installs" (
	"team_id" text PRIMARY KEY NOT NULL,
	"team_name" text,
	"enterprise_id" text,
	"secret_path" text NOT NULL,
	"secret_field" text NOT NULL,
	"installed_by" text,
	"credential_state" "slack_credential_state" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slack_loop_guard_drops" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"dropped" integer NOT NULL,
	"last_dropped_at" timestamp with time zone NOT NULL,
	"recent" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slack_owned_threads" (
	"channel_id" text NOT NULL,
	"thread_ts" text NOT NULL,
	"team_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"session_id" text NOT NULL,
	"first_line" text NOT NULL,
	"delivered_up_to" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_owned_threads_channel_id_thread_ts_pk" PRIMARY KEY("channel_id","thread_ts")
);
--> statement-breakpoint
CREATE TABLE "slack_untagged_reply_notes" (
	"actor_hash" text PRIMARY KEY NOT NULL,
	"first_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_noted_at" timestamp with time zone,
	"graduated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "spend_agent_names" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"name" text NOT NULL,
	"removed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend_calls" (
	"calling_agent_id" text NOT NULL,
	"call_id" text NOT NULL,
	"owner_sub" text NOT NULL,
	"payer_agent_id" text NOT NULL,
	"session_id" text DEFAULT '' NOT NULL,
	"stamped_session_id" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"unit" text NOT NULL,
	"cost_micros" bigint NOT NULL,
	"router_call_id" text DEFAULT '' NOT NULL,
	"connection_id" text DEFAULT '' NOT NULL,
	"provider_template" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"uncached_input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_read_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_5m_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_1h_tokens" bigint DEFAULT 0 NOT NULL,
	"web_searches" integer DEFAULT 0 NOT NULL,
	"duration_ms" bigint DEFAULT 0 NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	"price_source" text DEFAULT '' NOT NULL,
	"price_model" text DEFAULT '' NOT NULL,
	"estimate_reasons" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "spend_calls_pk" PRIMARY KEY("calling_agent_id","call_id")
);
--> statement-breakpoint
CREATE TABLE "spend_ceilings" (
	"owner_sub" text PRIMARY KEY NOT NULL,
	"amount_micros" bigint NOT NULL,
	"set_by_sub" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend_daily" (
	"day" date NOT NULL,
	"payer_agent_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"model" text NOT NULL,
	"session_id" text DEFAULT '' NOT NULL,
	"calling_agent_id" text DEFAULT '' NOT NULL,
	"owner_sub" text NOT NULL,
	"provider_template" text NOT NULL,
	"unit" text NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"uncached_input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_read_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_5m_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_1h_tokens" bigint DEFAULT 0 NOT NULL,
	"web_searches" integer DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"estimated_calls" integer DEFAULT 0 NOT NULL,
	"awaiting_calls" integer DEFAULT 0 NOT NULL,
	"refused_calls" integer DEFAULT 0 NOT NULL,
	"duration_ms" bigint DEFAULT 0 NOT NULL,
	"max_call_cost_micros" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spend_daily_pk" PRIMARY KEY("day","payer_agent_id","connection_id","model","session_id","calling_agent_id")
);
--> statement-breakpoint
CREATE TABLE "spend_limit_extensions" (
	"limit_id" text NOT NULL,
	"day" date NOT NULL,
	"extensions" integer NOT NULL,
	CONSTRAINT "spend_limit_extensions_limit_id_day_pk" PRIMARY KEY("limit_id","day")
);
--> statement-breakpoint
CREATE TABLE "spend_limits" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_sub" text NOT NULL,
	"scope" text NOT NULL,
	"agent_id" text,
	"connection_id" text,
	"unit" text NOT NULL,
	"amount_micros" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spend_limits_scope_key" UNIQUE NULLS NOT DISTINCT("owner_sub","scope","agent_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "spend_metering" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "spend_metering_single_row" CHECK ("spend_metering"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "starter_kit_catalog_entries" (
	"catalog" text NOT NULL,
	"kit_id" text NOT NULL,
	"version" text NOT NULL,
	"source" text NOT NULL,
	"kit" jsonb NOT NULL,
	"bundled_skills" jsonb,
	"publisher" jsonb,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "starter_kit_catalog_entries_catalog_kit_id_pk" PRIMARY KEY("catalog","kit_id")
);
--> statement-breakpoint
CREATE TABLE "telegram_conversations" (
	"conversation_id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"authorized_by" text NOT NULL,
	"ambient" boolean DEFAULT false NOT NULL,
	"profile_id" text,
	"session_pair" jsonb,
	"platform_subagent_profile" text,
	"platform_subagent_settings" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_conversations_session_pair_xor_profile" CHECK ("telegram_conversations"."profile_id" is null or "telegram_conversations"."session_pair" is null),
	CONSTRAINT "telegram_conversations_platform_subagent_xor_profile" CHECK ("telegram_conversations"."platform_subagent_profile" is null or "telegram_conversations"."platform_subagent_settings" is null)
);
--> statement-breakpoint
CREATE TABLE "terms_acceptances" (
	"sub" text NOT NULL,
	"version" text NOT NULL,
	"hash" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terms_acceptances_sub_version_pk" PRIMARY KEY("sub","version")
);
--> statement-breakpoint
CREATE TABLE "user_features" (
	"owner" text NOT NULL,
	"feature" text NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_features_owner_feature_pk" PRIMARY KEY("owner","feature")
);
--> statement-breakpoint
CREATE TABLE "web_search_rules" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"verdict" text NOT NULL,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_search_rules_verdict" CHECK ("web_search_rules"."verdict" IN ('allow', 'deny'))
);
--> statement-breakpoint
CREATE TABLE "control"."agent_conditions" (
	"agent_id" text NOT NULL,
	"type" text NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"observed_generation" bigint NOT NULL,
	"last_transition_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_conditions_agent_id_type_pk" PRIMARY KEY("agent_id","type"),
	CONSTRAINT "control_agent_conditions_status" CHECK ("control"."agent_conditions"."status" IN ('True', 'False', 'Unknown')),
	CONSTRAINT "control_agent_conditions_reason" CHECK ("control"."agent_conditions"."reason" ~ '^[A-Za-z]([A-Za-z0-9_,:]*[A-Za-z0-9_])?$' AND length("control"."agent_conditions"."reason") <= 1024),
	CONSTRAINT "control_agent_conditions_message" CHECK (length("control"."agent_conditions"."message") <= 32768)
);
--> statement-breakpoint
CREATE TABLE "control"."agent_kit_state" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"starter_kit" text,
	"onboarded_at" timestamp with time zone,
	"seed_url" text,
	"seed_branch" text,
	"seed_commit" text,
	"default_model" text,
	"pending_commit" text,
	"pending_started_at" timestamp with time zone,
	"pending_nudged_at" timestamp with time zone,
	"skipped_commit" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_agent_kit_state_seed_commit" CHECK ("control"."agent_kit_state"."seed_commit" IS NULL OR "control"."agent_kit_state"."seed_commit" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "control_agent_kit_state_pending_commit" CHECK ("control"."agent_kit_state"."pending_commit" IS NULL OR "control"."agent_kit_state"."pending_commit" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "control_agent_kit_state_skipped_commit" CHECK ("control"."agent_kit_state"."skipped_commit" IS NULL OR "control"."agent_kit_state"."skipped_commit" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "control_agent_kit_state_seed_pair" CHECK (("control"."agent_kit_state"."seed_url" IS NULL) = ("control"."agent_kit_state"."seed_commit" IS NULL)),
	CONSTRAINT "control_agent_kit_state_pending_pair" CHECK (("control"."agent_kit_state"."pending_commit" IS NULL) = ("control"."agent_kit_state"."pending_started_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "control"."agent_l7_hosts" (
	"agent_id" text NOT NULL,
	"host" text NOT NULL,
	CONSTRAINT "agent_l7_hosts_agent_id_host_pk" PRIMARY KEY("agent_id","host"),
	CONSTRAINT "control_agent_l7_hosts_host" CHECK ("control"."agent_l7_hosts"."host" ~ '^(\*\.)?([a-zA-Z0-9]([-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)*$' AND length("control"."agent_l7_hosts"."host") <= 253)
);
--> statement-breakpoint
CREATE TABLE "control"."agent_signals" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone,
	"last_activity_token" uuid,
	"session_pinned" boolean DEFAULT false NOT NULL,
	"invocation_pinned" boolean DEFAULT false NOT NULL,
	"invocation_pin_version" bigint DEFAULT 0 NOT NULL,
	"stop_request_token" text,
	"stop_requested_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"roll_rev" text DEFAULT '' NOT NULL,
	"reclaimed_at" timestamp with time zone,
	"reclaimed_activity_token" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "control"."agent_status" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"observed_generation" bigint DEFAULT 0 NOT NULL,
	"observed_signal_version" bigint DEFAULT 0 NOT NULL,
	"machine_restarts" integer DEFAULT 0 NOT NULL,
	"machine_restart_reason" text,
	"machine_up_at" timestamp with time zone,
	"machine_down_at" timestamp with time zone,
	"memory_wait_until" timestamp with time zone,
	"runner_oom_kill_id" text,
	"runner_oom_recovered_id" text,
	"version" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "control"."agent_store" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"schema_generation" integer DEFAULT 1 NOT NULL,
	"absorbed_at" timestamp with time zone,
	"anchors_ensured_at" timestamp with time zone,
	"switch_completed_at" timestamp with time zone,
	"controller_holder" text,
	"backup_ref" text,
	"absorb_report" jsonb,
	CONSTRAINT "control_agent_store_single_row" CHECK ("control"."agent_store"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "control"."agent_store_exports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "control"."agent_store_exports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"exported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recipient" text NOT NULL,
	"plaintext_sha256" text NOT NULL,
	"ciphertext_sha256" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "control"."agents" (
	"id" text PRIMARY KEY NOT NULL,
	"incarnation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"owner_sub" text NOT NULL,
	"template_id" text,
	"environment_of" text,
	"link_from" text,
	"name" text DEFAULT '' NOT NULL,
	"description" text,
	"avatar" text,
	"whispers_off" boolean DEFAULT false NOT NULL,
	"image" text NOT NULL,
	"harness" text,
	"image_pull_secret_ref" text,
	"secret_ref" text,
	"hibernation_timeout_ns" bigint,
	"nested_virtualization" boolean DEFAULT false NOT NULL,
	"require_connection_address" boolean DEFAULT false NOT NULL,
	"web_search_control" boolean DEFAULT false NOT NULL,
	"telemetry_attribution_id" text,
	"cpu_limit" text NOT NULL,
	"memory_limit" text NOT NULL,
	"disk_size" text,
	"memory_fallback_bytes" bigint,
	"disk_floor_bytes" bigint,
	"unsupported_persistent_paths" text[] DEFAULT '{}' NOT NULL,
	"sweepable" boolean DEFAULT false NOT NULL,
	"lifetime_ms" bigint,
	"kind" text,
	"kb_template_id" text,
	"kb_share_roots" text[],
	"image_update_from" text,
	"image_update_refused" text,
	"generation" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_agents_id_dns_label" CHECK ("control"."agents"."id" ~ '^[a-z0-9]([-a-z0-9]*[a-z0-9])?$' AND length("control"."agents"."id") <= 63),
	CONSTRAINT "control_agents_owner_sub_present" CHECK (length("control"."agents"."owner_sub") > 0),
	CONSTRAINT "control_agents_image_present" CHECK (length("control"."agents"."image") > 0),
	CONSTRAINT "control_agents_cpu_limit_quantity" CHECK ("control"."agents"."cpu_limit" ~ '^(\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))(([KMGTPE]i)|[numkMGTPE]|([eE](\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))))?$'),
	CONSTRAINT "control_agents_memory_limit_quantity" CHECK ("control"."agents"."memory_limit" ~ '^(\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))(([KMGTPE]i)|[numkMGTPE]|([eE](\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))))?$'),
	CONSTRAINT "control_agents_disk_size_quantity" CHECK ("control"."agents"."disk_size" IS NULL OR "control"."agents"."disk_size" ~ '^(\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))(([KMGTPE]i)|[numkMGTPE]|([eE](\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))))?$'),
	CONSTRAINT "control_agents_hibernation_timeout_ns" CHECK ("control"."agents"."hibernation_timeout_ns" IS NULL OR "control"."agents"."hibernation_timeout_ns" >= 0),
	CONSTRAINT "control_agents_lifetime_ms" CHECK ("control"."agents"."lifetime_ms" IS NULL OR "control"."agents"."lifetime_ms" >= 0),
	CONSTRAINT "control_agents_memory_fallback_bytes" CHECK ("control"."agents"."memory_fallback_bytes" IS NULL OR "control"."agents"."memory_fallback_bytes" > 0),
	CONSTRAINT "control_agents_disk_floor_bytes" CHECK ("control"."agents"."disk_floor_bytes" IS NULL OR "control"."agents"."disk_floor_bytes" > 0),
	CONSTRAINT "control_agents_generation_positive" CHECK ("control"."agents"."generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "control"."crd_snapshots" (
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"uid" uuid,
	"sha256" text NOT NULL,
	"yaml" text NOT NULL,
	CONSTRAINT "crd_snapshots_captured_at_kind_name_pk" PRIMARY KEY("captured_at","kind","name")
);
--> statement-breakpoint
CREATE TABLE "control"."user_budgets" (
	"owner_sub" text PRIMARY KEY NOT NULL,
	"cpu" text,
	"memory" text,
	"storage" text,
	"set_by_sub" text,
	"operator_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_user_budgets_owner_sub" CHECK (length("control"."user_budgets"."owner_sub") BETWEEN 1 AND 246),
	CONSTRAINT "control_user_budgets_cpu_quantity" CHECK ("control"."user_budgets"."cpu" IS NULL OR "control"."user_budgets"."cpu" ~ '^(\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))(([KMGTPE]i)|[numkMGTPE]|([eE](\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))))?$'),
	CONSTRAINT "control_user_budgets_memory_quantity" CHECK ("control"."user_budgets"."memory" IS NULL OR "control"."user_budgets"."memory" ~ '^(\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))(([KMGTPE]i)|[numkMGTPE]|([eE](\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))))?$'),
	CONSTRAINT "control_user_budgets_storage_quantity" CHECK ("control"."user_budgets"."storage" IS NULL OR "control"."user_budgets"."storage" ~ '^(\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))(([KMGTPE]i)|[numkMGTPE]|([eE](\+|-)?(([0-9]+(\.[0-9]*)?)|(\.[0-9]+))))?$'),
	CONSTRAINT "control_user_budgets_has_override" CHECK (num_nonnulls("control"."user_budgets"."cpu", "control"."user_budgets"."memory", "control"."user_budgets"."storage") >= 1)
);
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_session_profile_profiles_id_fk" FOREIGN KEY ("session_profile") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_platform_subagent_profile_profiles_id_fk" FOREIGN KEY ("platform_subagent_profile") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avatar_unlocks" ADD CONSTRAINT "avatar_unlocks_owner_getting_started_checklists_owner_fk" FOREIGN KEY ("owner") REFERENCES "public"."getting_started_checklists"("owner") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_platform_subagent_profile_profiles_id_fk" FOREIGN KEY ("platform_subagent_profile") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_grants" ADD CONSTRAINT "connection_grants_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_parent_id_connections_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_agent_members" ADD CONSTRAINT "environment_agent_members_environment_id_environments_agent_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_agent_visits" ADD CONSTRAINT "environment_agent_visits_environment_id_environments_agent_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_members" ADD CONSTRAINT "environment_members_environment_id_environments_agent_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifact_versions" ADD CONSTRAINT "library_artifact_versions_artifact_id_library_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."library_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifact_viewers" ADD CONSTRAINT "library_artifact_viewers_artifact_id_library_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."library_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifacts" ADD CONSTRAINT "library_artifacts_folder_id_artifact_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."artifact_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifacts" ADD CONSTRAINT "library_artifacts_prompt_profile_id_profiles_id_fk" FOREIGN KEY ("prompt_profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifacts" ADD CONSTRAINT "library_artifacts_prompt_subagent_profile_profiles_id_fk" FOREIGN KEY ("prompt_subagent_profile") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_defaults" ADD CONSTRAINT "profile_defaults_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_request_card_items" ADD CONSTRAINT "owner_request_card_items_card_id_owner_request_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."owner_request_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_limit_extensions" ADD CONSTRAINT "spend_limit_extensions_limit_id_spend_limits_id_fk" FOREIGN KEY ("limit_id") REFERENCES "public"."spend_limits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_conversations" ADD CONSTRAINT "telegram_conversations_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_conversations" ADD CONSTRAINT "telegram_conversations_platform_subagent_profile_profiles_id_fk" FOREIGN KEY ("platform_subagent_profile") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control"."agent_conditions" ADD CONSTRAINT "agent_conditions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "control"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control"."agent_kit_state" ADD CONSTRAINT "agent_kit_state_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "control"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control"."agent_l7_hosts" ADD CONSTRAINT "agent_l7_hosts_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "control"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control"."agent_signals" ADD CONSTRAINT "agent_signals_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "control"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control"."agent_status" ADD CONSTRAINT "agent_status_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "control"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_events_type_occurred_idx" ON "activity_events" USING btree ("type","occurred_at");--> statement-breakpoint
CREATE INDEX "activity_events_actor_occurred_idx" ON "activity_events" USING btree ("actor_sub","occurred_at") WHERE "activity_events"."actor_sub" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "activity_events_surface_occurred_idx" ON "activity_events" USING btree ("surface","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_events_auth_dedup_idx" ON "activity_events" USING btree ("actor_sub","surface",date_trunc('day', "occurred_at" AT TIME ZONE 'UTC')) WHERE "activity_events"."type" = 'auth';--> statement-breakpoint
CREATE UNIQUE INDEX "activity_events_relay_dedup_idx" ON "activity_events" USING btree ("actor_sub","agent_id",("payload" ->> 'relay'),date_trunc('day', "occurred_at" AT TIME ZONE 'UTC')) WHERE "activity_events"."type" = 'relay_attached';--> statement-breakpoint
CREATE UNIQUE INDEX "activity_events_entry_point_dedup_idx" ON "activity_events" USING btree ("actor_sub","type") WHERE "activity_events"."type" = 'entry_point_chosen';--> statement-breakpoint
CREATE UNIQUE INDEX "activity_events_agent_oom_dedup_idx" ON "activity_events" USING btree ("agent_id",("payload" ->> 'restarts'),date_trunc('day', "occurred_at" AT TIME ZONE 'UTC')) WHERE "activity_events"."type" = 'agent_oom';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_case_studies_agent_week_start_idx" ON "agent_case_studies" USING btree ("agent_id","edition_week_start");--> statement-breakpoint
CREATE INDEX "agent_case_studies_status_week_idx" ON "agent_case_studies" USING btree ("status","edition_week_start");--> statement-breakpoint
CREATE INDEX "agent_case_studies_deleted_idx" ON "agent_case_studies" USING btree ("deleted_at") WHERE "agent_case_studies"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_editors_email_idx" ON "agent_editors" USING btree ("email");--> statement-breakpoint
CREATE INDEX "agent_env_agent_idx" ON "agent_env" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "agent_environment_agent_members_member_idx" ON "agent_environment_agent_members" USING btree ("member_agent_id");--> statement-breakpoint
CREATE INDEX "agent_environment_members_email_idx" ON "agent_environment_members" USING btree ("email");--> statement-breakpoint
CREATE INDEX "agent_inheritance_parent_idx" ON "agent_inheritance" USING btree ("parent_agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_keys_hash_idx" ON "agent_keys" USING btree ("hash");--> statement-breakpoint
CREATE INDEX "agent_sessions_created_idx" ON "agent_sessions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "agent_skill_publishes_agent_idx" ON "agent_skill_publishes" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "agent_skills_agent_idx" ON "agent_skills" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "agents_owner_idx" ON "agents" USING btree ("owner_sub");--> statement-breakpoint
CREATE INDEX "api_key_revocations_owner_idx" ON "api_key_revocations" USING btree ("owner_sub");--> statement-breakpoint
CREATE INDEX "api_key_revocations_connection_idx" ON "api_key_revocations" USING btree ("connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_hash_idx" ON "api_keys" USING btree ("hash");--> statement-breakpoint
CREATE INDEX "api_keys_owner_idx" ON "api_keys" USING btree ("owner_sub") WHERE "api_keys"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "artifact_folders_owner_idx" ON "artifact_folders" USING btree ("owner");--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_folders_slug_unique_idx" ON "artifact_folders" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_folders_owner_name_unique_idx" ON "artifact_folders" USING btree ("owner","name");--> statement-breakpoint
CREATE INDEX "assistant_schedules_agent_idx" ON "assistant_schedules" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "attention_records_owner_activity_idx" ON "attention_records" USING btree ("owner_sub","activity_at");--> statement-breakpoint
CREATE INDEX "attention_records_owner_feed_idx" ON "attention_records" USING btree ("owner_sub",coalesce("activity_at", "created_at"),"session_id");--> statement-breakpoint
CREATE INDEX "attention_records_activity_idx" ON "attention_records" USING btree ("activity_at");--> statement-breakpoint
CREATE INDEX "attention_state_user_idx" ON "attention_state" USING btree ("user_sub");--> statement-breakpoint
CREATE UNIQUE INDEX "avatar_unlocks_owner_character_idx" ON "avatar_unlocks" USING btree ("owner","character");--> statement-breakpoint
CREATE INDEX "channels_agent_type_idx" ON "channels" USING btree ("agent_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_slack_agent_channel_idx" ON "channels" USING btree ("agent_id",coalesce("config"->>'teamId', ''),("config"->>'slackChannelId')) WHERE "channels"."type" = 'slack';--> statement-breakpoint
CREATE UNIQUE INDEX "channels_slack_default_agent_idx" ON "channels" USING btree (coalesce("config"->>'teamId', ''),("config"->>'slackChannelId')) WHERE "channels"."type" = 'slack' AND "channels"."config"->>'default' = 'true';--> statement-breakpoint
CREATE INDEX "connection_grants_agent_idx" ON "connection_grants" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "connections_owner_idx" ON "connections" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "connections_parent_idx" ON "connections" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connections_owner_name_unique_idx" ON "connections" USING btree ("owner","name","is_parent");--> statement-breakpoint
CREATE INDEX "dambledore_provisioned_agent_idx" ON "dambledore_provisioned" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "egress_rules_lookup_idx" ON "egress_rules" USING btree ("agent_id","host",coalesce("port", 0),"method","path_pattern") WHERE "egress_rules"."status" = 'active';--> statement-breakpoint
CREATE INDEX "egress_rules_source_idx" ON "egress_rules" USING btree ("source") WHERE "egress_rules"."status" = 'active' AND "egress_rules"."source" != 'manual';--> statement-breakpoint
CREATE INDEX "environment_agent_members_member_idx" ON "environment_agent_members" USING btree ("member_agent_id");--> statement-breakpoint
CREATE INDEX "environment_agent_visits_agent_idx" ON "environment_agent_visits" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "environment_members_email_idx" ON "environment_members" USING btree ("email");--> statement-breakpoint
CREATE INDEX "environments_owning_agent_idx" ON "environments" USING btree ("owning_agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "environments_host_idx" ON "environments" USING btree ("host");--> statement-breakpoint
CREATE UNIQUE INDEX "environments_owning_agent_name_idx" ON "environments" USING btree ("owning_agent_id","name");--> statement-breakpoint
CREATE INDEX "environments_expires_at_idx" ON "environments" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "invocation_runs_invocation_idx" ON "invocation_runs" USING btree ("invocation_id","created_at");--> statement-breakpoint
CREATE INDEX "invocation_runs_undelivered_idx" ON "invocation_runs" USING btree ("completed_at") WHERE "invocation_runs"."origin" = 'tool' AND "invocation_runs"."status" <> 'running' AND ("invocation_runs"."delivered_at" IS NULL OR "invocation_runs"."woke_at" IS NULL);--> statement-breakpoint
CREATE INDEX "invocation_runs_status_expiry_idx" ON "invocation_runs" USING btree ("expires_at") WHERE "invocation_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "invocation_runs_output_expiry_idx" ON "invocation_runs" USING btree ("output_expires_at") WHERE "invocation_runs"."output_expires_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "invocation_runs_cancel_idx" ON "invocation_runs" USING btree ("invocation_id") WHERE "invocation_runs"."cancel_pending";--> statement-breakpoint
CREATE INDEX "invocation_runs_asking_idx" ON "invocation_runs" USING btree ("answer_by") WHERE "invocation_runs"."status" = 'asking';--> statement-breakpoint
CREATE INDEX "invocations_driver_idx" ON "invocations" USING btree ("driver_agent_id");--> statement-breakpoint
CREATE INDEX "invocations_root_driver_idx" ON "invocations" USING btree ("root_driver_id");--> statement-breakpoint
CREATE INDEX "invocations_unreaped_idx" ON "invocations" USING btree ("created_at") WHERE "invocations"."reaped_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "kb_shares_active_agent_idx" ON "kb_shares" USING btree ("agent_id") WHERE "kb_shares"."status" = 'active';--> statement-breakpoint
CREATE INDEX "kb_shares_owner_idx" ON "kb_shares" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "library_artifact_versions_session_idx" ON "library_artifact_versions" USING btree ("session_id","created_at") WHERE "library_artifact_versions"."session_id" is not null;--> statement-breakpoint
CREATE INDEX "library_artifacts_owner_idx" ON "library_artifacts" USING btree ("owner");--> statement-breakpoint
CREATE UNIQUE INDEX "library_artifacts_slug_unique_idx" ON "library_artifacts" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "library_artifacts_folder_idx" ON "library_artifacts" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX "library_artifacts_agent_idx" ON "library_artifacts" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "library_artifacts_expires_idx" ON "library_artifacts" USING btree ("expires_at") WHERE "library_artifacts"."expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "login_testimonials_position_idx" ON "login_testimonials" USING btree ("position");--> statement-breakpoint
CREATE INDEX "owner_request_card_items_request_idx" ON "owner_request_card_items" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "owner_request_cards_open_idx" ON "owner_request_cards" USING btree ("owner_sub","agent_id","team_id","kind") WHERE closed_at IS NULL AND sealed_at IS NULL AND kind IN ('turn', 'background');--> statement-breakpoint
CREATE INDEX "owner_request_cards_owner_idx" ON "owner_request_cards" USING btree ("owner_sub","closed_at");--> statement-breakpoint
CREATE INDEX "pending_approvals_owner_status_idx" ON "pending_approvals" USING btree ("owner_sub","status");--> statement-breakpoint
CREATE INDEX "pending_approvals_agent_status_idx" ON "pending_approvals" USING btree ("agent_id","status");--> statement-breakpoint
CREATE INDEX "pending_approvals_undelivered_idx" ON "pending_approvals" USING btree ("resolved_at") WHERE status = 'resolved' AND delivered_at IS NULL;--> statement-breakpoint
CREATE INDEX "pending_approvals_route_status_idx" ON "pending_approvals" USING btree ("owner_route","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_owner_name_idx" ON "profiles" USING btree ("owner","name");--> statement-breakpoint
CREATE INDEX "profiles_owner_idx" ON "profiles" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "runtime_events_agent_pending_idx" ON "runtime_events" USING btree ("agent_id","version") WHERE "runtime_events"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX "runtime_events_expiry_idx" ON "runtime_events" USING btree ("expires_at") WHERE "runtime_events"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX "runtime_events_harness_config_idx" ON "runtime_events" USING btree ("agent_id") WHERE "runtime_events"."kind" = 'harness-config';--> statement-breakpoint
CREATE INDEX "runtime_state_outbox_retry_idx" ON "runtime_state_outbox" USING btree ("apply_attempts") WHERE "runtime_state_outbox"."apply_failures" <> '[]'::jsonb OR "runtime_state_outbox"."last_settled_version" < "runtime_state_outbox"."version";--> statement-breakpoint
CREATE INDEX "satellite_grants_agent_idx" ON "satellite_grants" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "satellite_jobs_dispatch_idx" ON "satellite_jobs" USING btree ("owner","satellite","status");--> statement-breakpoint
CREATE INDEX "satellite_jobs_agent_idx" ON "satellite_jobs" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "satellite_jobs_lease_idx" ON "satellite_jobs" USING btree ("lease_until");--> statement-breakpoint
CREATE INDEX "schedules_agent_owner_idx" ON "schedules" USING btree ("agent_id","owner");--> statement-breakpoint
CREATE INDEX "schedules_enabled_idx" ON "schedules" USING btree ("id") WHERE "schedules"."enabled" = true;--> statement-breakpoint
CREATE INDEX "session_pins_agent_idx" ON "session_pins" USING btree ("agent_id","session_id");--> statement-breakpoint
CREATE INDEX "sidebar_agent_order_agent_idx" ON "sidebar_agent_order" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_sets_owner_name_idx" ON "skill_sets" USING btree ("owner","name");--> statement-breakpoint
CREATE INDEX "skill_sets_owner_idx" ON "skill_sets" USING btree ("owner");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_sources_owner_git_url_path_idx" ON "skill_sources" USING btree ("owner","git_url",coalesce("path", ''));--> statement-breakpoint
CREATE INDEX "skill_sources_owner_idx" ON "skill_sources" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "slack_dm_bridges_owner_idx" ON "slack_dm_bridges" USING btree ("owner_sub");--> statement-breakpoint
CREATE INDEX "slack_dm_bridges_dm_idx" ON "slack_dm_bridges" USING btree ("team_id","dm_channel_id");--> statement-breakpoint
CREATE INDEX "slack_owned_threads_session_idx" ON "slack_owned_threads" USING btree ("agent_id","session_id");--> statement-breakpoint
CREATE INDEX "spend_calls_session_started_idx" ON "spend_calls" USING btree ("calling_agent_id","session_id","started_at");--> statement-breakpoint
CREATE INDEX "spend_calls_started_idx" ON "spend_calls" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "spend_calls_router_call_idx" ON "spend_calls" USING btree ("owner_sub","router_call_id");--> statement-breakpoint
CREATE INDEX "spend_calls_unbooked_idx" ON "spend_calls" USING btree ("started_at") WHERE "spend_calls"."session_id" = '' AND "spend_calls"."stamped_session_id" <> '';--> statement-breakpoint
CREATE INDEX "spend_calls_awaiting_price_idx" ON "spend_calls" USING btree ("price_source","price_model") WHERE "spend_calls"."price_source" = 'awaiting';--> statement-breakpoint
CREATE INDEX "spend_daily_owner_day_idx" ON "spend_daily" USING btree ("owner_sub","day");--> statement-breakpoint
CREATE INDEX "spend_daily_calling_agent_day_idx" ON "spend_daily" USING btree ("calling_agent_id","day");--> statement-breakpoint
CREATE INDEX "spend_limits_agent_idx" ON "spend_limits" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "telegram_conversations_agent_idx" ON "telegram_conversations" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "control_agent_signals_session_pinned_idx" ON "control"."agent_signals" USING btree ("agent_id") WHERE "control"."agent_signals"."session_pinned";--> statement-breakpoint
CREATE INDEX "control_agent_signals_invocation_pinned_idx" ON "control"."agent_signals" USING btree ("agent_id") WHERE "control"."agent_signals"."invocation_pinned";--> statement-breakpoint
CREATE INDEX "control_agent_signals_disabled_idx" ON "control"."agent_signals" USING btree ("agent_id") WHERE "control"."agent_signals"."disabled_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "control_agents_incarnation_idx" ON "control"."agents" USING btree ("incarnation");--> statement-breakpoint
CREATE INDEX "control_agents_owner_idx" ON "control"."agents" USING btree ("owner_sub","created_at","id");--> statement-breakpoint
CREATE INDEX "control_agents_environment_of_idx" ON "control"."agents" USING btree ("environment_of") WHERE "control"."agents"."environment_of" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "control_agents_updated_at_idx" ON "control"."agents" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "control_user_budgets_updated_at_idx" ON "control"."user_budgets" USING btree ("updated_at","owner_sub");