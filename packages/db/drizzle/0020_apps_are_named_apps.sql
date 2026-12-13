-- An Environment is called an App, and so are the names keys and owners
-- store: the four permissions that read, manage, share and open Apps, and the
-- feature each owner turns on. A key keeps exactly the calls it made before,
-- and an owner who had the feature on keeps it on. The old names are gone
-- with no alias, so nothing reads both.
UPDATE api_keys
SET scopes = ARRAY(
  SELECT CASE p
    WHEN 'environments:read' THEN 'apps:read'
    WHEN 'environments:manage' THEN 'apps:manage'
    WHEN 'environmentMembers:manage' THEN 'appMembers:manage'
    WHEN 'environmentAddresses:read' THEN 'appAddresses:read'
    ELSE p
  END
  FROM unnest(scopes) WITH ORDINALITY AS held(p, n)
  ORDER BY n
)
WHERE scopes && ARRAY['environments:read', 'environments:manage', 'environmentMembers:manage', 'environmentAddresses:read']::text[];--> statement-breakpoint
UPDATE api_keys
SET sub_agent_scopes = ARRAY(
  SELECT CASE p
    WHEN 'environments:read' THEN 'apps:read'
    WHEN 'environments:manage' THEN 'apps:manage'
    WHEN 'environmentMembers:manage' THEN 'appMembers:manage'
    WHEN 'environmentAddresses:read' THEN 'appAddresses:read'
    ELSE p
  END
  FROM unnest(sub_agent_scopes) WITH ORDINALITY AS held(p, n)
  ORDER BY n
)
WHERE sub_agent_scopes && ARRAY['environments:read', 'environments:manage', 'environmentMembers:manage', 'environmentAddresses:read']::text[];--> statement-breakpoint
UPDATE user_features
SET feature = 'apps'
WHERE feature = 'environments';
