DROP TABLE "agent_case_studies" CASCADE;--> statement-breakpoint
UPDATE api_keys
SET scopes = array_remove(array_remove(scopes, 'caseStudies:read'), 'caseStudies:manage')
WHERE scopes && ARRAY['caseStudies:read', 'caseStudies:manage']::text[];--> statement-breakpoint
UPDATE api_keys
SET sub_agent_scopes = array_remove(array_remove(sub_agent_scopes, 'caseStudies:read'), 'caseStudies:manage')
WHERE sub_agent_scopes && ARRAY['caseStudies:read', 'caseStudies:manage']::text[];
