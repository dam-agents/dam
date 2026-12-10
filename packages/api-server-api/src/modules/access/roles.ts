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
 * host, a secret, a Connection, money, a person who can make it act, a looser
 * rule, or speaking as the owner. Each `manage` in them changes the Agent's
 * own work only, but one: `agents:manage`, held by an Agent on itself, makes,
 * renames and deletes its sub-agents. A sub-agent is a machine, so
 * the service that makes one bounds them: a limit per Agent, one level, and
 * a new sub-agent holding nothing its parent does not. An Agent holds
 * `agents:manage` on nothing that holds it, so it never renames or deletes
 * itself, its parent or a sibling.
 *
 * `editor` works with the Agent as its owner does: it reads everything an
 * Agent may read of itself, talks to it, changes its files, starts and stops
 * it, makes and deletes its sub-agents, and manages its work. It includes
 * nothing that changes what the Agent holds or who reaches it, which stays
 * with the owner: its name, Connections, network rules and approvals,
 * channels, editors, Environment members, settings, environment variables,
 * full control of its machine, spend limits and published skills. An editor who talks to the
 * Agent makes it act with what the owner gave it, so naming an editor
 * trusts them with that.
 */
export type Role = "owner" | "editor" | "agent" | "parentAgent" | "admin";

export const ROLES: Readonly<Record<Role, readonly Permission[]>> = {
  owner: ALL_PERMISSIONS.filter((p) => p !== "install:manage"),
  editor: [
    "agents:manage",
    "artifacts:manage",
    "backgroundWork:read",
    "caseStudies:read",
    "chatForms:manage",
    "connections:read",
    "editorship:manage",
    "egressRules:read",
    "environments:manage",
    "files:manage",
    "harnessConfig:read",
    "invocations:manage",
    "knowledge:read",
    "lifecycle:manage",
    "metrics:read",
    "platform:read",
    "profiles:read",
    "satellites:read",
    "schedules:manage",
    "sessions:manage",
    "skills:manage",
    "spend:read",
    "telegramChats:read",
    "telemetry:read",
  ],
  agent: [
    "agents:manage",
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

/**
 * UNIT_BOUNDARY_DESCRIPTION: What the key the platform issues to every Agent
 * holds until its owner narrows the Agent's grant of the platform's
 * Connection: everything its roles give, `agent` on itself and `parentAgent`
 * on its sub-agents. These are the roles' own lists, not a copy, so a
 * permission added to a role reaches every such key at once. An Agent Editor
 * holds all of `agent` and more, so a person the owner lets help never holds
 * less than the Agent does.
 */
export const PLATFORM_AGENT_KEY_SCOPES = {
  itself: ROLES.agent,
  subAgents: ROLES.parentAgent,
} as const satisfies {
  itself: readonly Permission[];
  subAgents: readonly Permission[];
};
