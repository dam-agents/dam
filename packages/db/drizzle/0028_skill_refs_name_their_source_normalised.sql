-- A skill ref names its source by the same normalised URL as the Skill Source
-- it came from (#7670). On github.com that URL has its owner and repository in
-- lower case, with no www, no .git and no trailing slash. Refs stored before
-- installs normalised the URL keep the form they were installed with, such as
-- https://github.com/Qiskit/skills, so no source matches them, and an update or
-- uninstall by the source misses them.
--
-- This rewrites each such ref to the normalised URL. When an agent then holds
-- the same skill twice under one URL, the ref installed last is kept. Only the
-- plain https://github.com/<owner>/<repo> form is rewritten; any other ref is
-- left as it is.
WITH refs AS (
  SELECT
    ctid,
    agent_id,
    name,
    installed_at,
    source,
    CASE
      WHEN source ~* '^https://(www\.)?github\.com/[^/?#]+/[^/?#]+/?$'
      THEN 'https://github.com/' || lower(regexp_replace(
        regexp_replace(source, '^https://(www\.)?github\.com/', '', 'i'),
        '(\.git)?/?$', '', 'i'))
      ELSE source
    END AS canonical
  FROM agent_skills
),
ranked AS (
  SELECT
    ctid,
    row_number() OVER (
      PARTITION BY agent_id, canonical, name
      ORDER BY installed_at DESC, (source = canonical) DESC
    ) AS rank
  FROM refs
)
DELETE FROM agent_skills
USING ranked
WHERE agent_skills.ctid = ranked.ctid AND ranked.rank > 1;--> statement-breakpoint
UPDATE agent_skills
SET source = 'https://github.com/' || lower(regexp_replace(
  regexp_replace(source, '^https://(www\.)?github\.com/', '', 'i'),
  '(\.git)?/?$', '', 'i'))
WHERE source ~* '^https://(www\.)?github\.com/[^/?#]+/[^/?#]+/?$'
  AND source <> 'https://github.com/' || lower(regexp_replace(
    regexp_replace(source, '^https://(www\.)?github\.com/', '', 'i'),
    '(\.git)?/?$', '', 'i'));
