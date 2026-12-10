-- A revoked rule a Connection wrote now means one thing: that host stays out
-- of the Agent's rules until a person adds it. Until now the platform also
-- left such a row behind when it withdrew a rule itself. Those rows go, so
-- none of them keeps out a host nobody removed.
DELETE FROM "egress_rules" WHERE "status" = 'revoked' AND "source" LIKE 'connection:%';
