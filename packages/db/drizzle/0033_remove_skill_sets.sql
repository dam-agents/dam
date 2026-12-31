-- Skill sets are removed: nothing saves, lists or applies one any more.
-- A set only named skills to install, and applying it wrote ordinary rows to
-- agent_skills, so dropping the table changes no Agent's installed skills.
DROP TABLE "skill_sets" CASCADE;
