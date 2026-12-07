import {
  grants,
  PERMISSIONS,
  ROLES,
  type Permission,
  type Scope,
} from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The bridge from the scopes keys are stored with
 * today (five scopes and a list of Agents) to permission names, until the
 * keys are rewritten to hold permissions themselves. It is read once, when a
 * key is authenticated, and nowhere else. Each stored scope becomes exactly
 * the permissions of the API calls that scope was enough for before, so a
 * key is never allowed a call it was refused. A permission only a person
 * signed in may use is never part of it.
 */
const STORED_SCOPE_PERMISSIONS: Readonly<Record<Scope, readonly Permission[]>> =
  {
    "agents:read": [
      "agents:read",
      "artifacts:read",
      "backgroundWork:read",
      "caseStudies:read",
      "channelLinks:read",
      "chatForms:read",
      "connections:read",
      "egressRules:read",
      "environments:read",
      "feed:read",
      "harnessConfig:read",
      "invocations:read",
      "kbShares:read",
      "kits:read",
      "knowledge:read",
      "metrics:read",
      "platform:read",
      "preferences:read",
      "profiles:read",
      "satellites:read",
      "schedules:read",
      "sessions:read",
      "skills:read",
      "spend:read",
      "telemetry:read",
    ],
    "agents:operate": [
      "agents:read",
      "approvals:manage",
      "artifacts:read",
      "backgroundWork:read",
      "caseStudies:manage",
      "channelLinks:read",
      "chatForms:read",
      "connections:read",
      "costReviews:manage",
      "egressRules:read",
      "environments:read",
      "feed:manage",
      "files:manage",
      "firstResult:manage",
      "harnessConfig:read",
      "invocations:manage",
      "kbShares:read",
      "kits:read",
      "knowledge:read",
      "metrics:read",
      "platform:read",
      "preferences:read",
      "profiles:read",
      "satellites:manage",
      "schedules:read",
      "securityChecks:manage",
      "sessions:manage",
      "skills:read",
      "spend:read",
      "telemetry:read",
      "terminal:manage",
    ],
    "agents:manage": [
      "agents:manage",
      "artifacts:manage",
      "backgroundWork:read",
      "caseStudies:read",
      "channelLinks:manage",
      "channels:manage",
      "chatForms:manage",
      "connections:manage",
      "credentialInjection:manage",
      "egressRules:manage",
      "envVars:manage",
      "environmentMembers:manage",
      "environments:manage",
      "feed:read",
      "harnessConfig:manage",
      "invocations:read",
      "kbShares:read",
      "kits:manage",
      "knowledge:read",
      "lifecycle:manage",
      "metrics:read",
      "platform:read",
      "preferences:read",
      "profiles:manage",
      "satellites:read",
      "schedules:manage",
      "sessions:read",
      "skillPublish:manage",
      "skills:manage",
      "spend:read",
      "spendLimits:manage",
      "telegramChats:read",
      "telemetry:read",
    ],
    "credentials:read": ["credentials:read"],
    "credentials:manage": ["credentials:manage"],
    "satellites:serve": ["satelliteJobs:manage"],
  };

/* UNIT_BOUNDARY_DESCRIPTION: the permissions a key stored with these scopes holds, each once. */
export function permissionsOfStoredScopes(
  scopes: readonly Scope[],
): Permission[] {
  const held = new Set(scopes.flatMap((s) => STORED_SCOPE_PERMISSIONS[s]));
  return [...held].filter((p) => PERMISSIONS[p].signedInOnly !== true).sort();
}

/* UNIT_BOUNDARY_DESCRIPTION: what a key a person made for one Agent holds as that Agent's key: of what its scopes translate to, only what an Agent may ever hold on itself, and nothing on sub-agents, since it reached none. */
export function agentKeyScopesOfStoredScopes(scopes: readonly Scope[]): {
  itself: Permission[];
  subAgents: Permission[];
} {
  return {
    itself: permissionsOfStoredScopes(scopes).filter((p) =>
      grants(ROLES.agent, p),
    ),
    subAgents: [],
  };
}
