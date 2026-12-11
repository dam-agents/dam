-- An owner narrows what an Agent's own platform key may do. The key the
-- platform issues holds its roles; a narrowed one also stores the copy of
-- the switches its owner turned on, so the check that such a key stores no
-- list lets a narrowed one store them, and only a key that holds its roles
-- is ever narrowed. Every key stays as it is: none is narrowed yet.
ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_holds_roles_stores_no_list";--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "narrowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_narrowed_holds_roles" CHECK (NOT "api_keys"."narrowed" OR "api_keys"."holds_roles");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_holds_roles_stores_no_list" CHECK (NOT "api_keys"."holds_roles" OR ("api_keys"."agent_id" IS NOT NULL AND ("api_keys"."narrowed" OR (cardinality("api_keys"."scopes") = 0 AND coalesce(cardinality("api_keys"."sub_agent_scopes"), 0) = 0))));