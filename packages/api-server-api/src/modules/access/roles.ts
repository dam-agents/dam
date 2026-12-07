import type { Permission } from "./permissions.js";
import { ALL_PERMISSIONS } from "./permissions.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The roles and the permissions each includes, in
 * one table. A role comes only from a relationship the platform already
 * stores: `owner`, the user an account belongs to, on that account; `editor`,
 * a user on an Agent's Editor List, on that Agent; `agent`, an Agent on
 * itself; `parentAgent`, an Agent on each of its sub-agents; `admin`, a
 * platform operator, on the install. A role held on an account reaches
 * everything in it; a role held on an Agent covers that Agent alone. A
 * permission no role includes is denied to everyone.
 *
 * `agent` and `parentAgent` are the most an Agent's key may ever be allowed,
 * on itself and on its sub-agents. Whatever can make an Agent act can use its
 * key, so neither includes a permission that gives any Agent more to reach: a
 * host, a secret, a Connection, a machine, money, a person who can make it
 * act, a looser rule, or speaking as the owner. Each `manage` in them changes
 * the Agent's own work only.
 */
export type Role = "owner" | "editor" | "agent" | "parentAgent" | "admin";

export const ROLES: Readonly<Record<Role, readonly Permission[]>> = {
  owner: ALL_PERMISSIONS.filter((p) => p !== "install:manage"),
  editor: ["agents:read", "editorship:manage", "schedules:manage"],
  agent: [
    "agents:read",
    "artifacts:manage",
    "backgroundWork:read",
    "caseStudies:read",
    "chatForms:read",
    "connections:read",
    "egressRules:read",
    "environments:manage",
    "harnessConfig:read",
    "knowledge:read",
    "metrics:read",
    "platform:read",
    "profiles:read",
    "satellites:read",
    "schedules:manage",
    "sessions:read",
    "skills:manage",
    "spend:read",
    "telegramChats:read",
    "telemetry:read",
  ],
  parentAgent: [
    "agents:read",
    "artifacts:read",
    "backgroundWork:read",
    "caseStudies:read",
    "chatForms:read",
    "connections:read",
    "egressRules:read",
    "environments:read",
    "harnessConfig:read",
    "knowledge:read",
    "metrics:read",
    "profiles:read",
    "satellites:read",
    "schedules:manage",
    "sessions:read",
    "skills:read",
    "spend:read",
    "telegramChats:read",
    "telemetry:read",
  ],
  admin: ["install:manage"],
};

/* UNIT_BOUNDARY_DESCRIPTION: what the key the platform issues to every Agent allows: on itself, reading it and managing its schedules; nothing on its sub-agents. An Agent Editor holds the same on a Shared Agent, and may leave it, so a person the owner lets help never holds less than the Agent does. */
export const PLATFORM_AGENT_KEY_SCOPES = {
  itself: ["agents:read", "schedules:manage"],
  subAgents: [],
} as const satisfies {
  itself: readonly Permission[];
  subAgents: readonly Permission[];
};
