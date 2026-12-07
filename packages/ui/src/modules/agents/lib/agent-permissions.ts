import {
  type AgentAccess,
  holds as scopesHold,
  type Scope,
} from "api-server-api";

import type { SandboxSection } from "../../platform/lib/routes.js";

const SECTION_SCOPES: Record<SandboxSection, readonly Scope[]> = {
  setup: ["settings:manage", "lifecycle:manage", "agent:delete"],
  people: ["editors:manage"],
  providers: ["connections:manage", "spendLimits:manage", "settings:manage"],
  connections: ["connections:manage", "credentialInjection:manage"],
  network: ["egressRules:manage"],
  browser: ["sessions:manage"],
  environment: ["envVars:manage"],
  channels: ["channels:manage"],
  "chat-forms": ["chatForms:manage"],
  skills: ["skills:manage", "skillPublish:manage"],
  schedules: ["schedules:manage"],
  environments: ["environments:manage"],
  usage: ["spendLimits:manage"],
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one scope a viewer needs to see each section
 * of an Agent's settings: the scope the server asks for the section's own
 * read. General and People show what comes with the Agent itself. Browser is
 * the runtime's browser, which is reached with `sessions:manage`. Channels
 * reads the Agent's Telegram chats; its Slack channels come with the Agent.
 * The environment variables come with the Agent too and no read scope names
 * them, so that section asks for the scope that changes them.
 */
export const SECTION_READ_SCOPE: Record<SandboxSection, Scope> = {
  setup: "agent:read",
  people: "agent:read",
  providers: "connections:read",
  connections: "connections:read",
  network: "egressRules:read",
  browser: "sessions:manage",
  environment: "envVars:manage",
  channels: "telegramChats:read",
  "chat-forms": "chatForms:read",
  skills: "skills:read",
  schedules: "schedules:read",
  environments: "environments:read",
  usage: "spend:read",
};

export function holds(access: AgentAccess, scope: Scope): boolean {
  return access.role === "owner" || scopesHold(access.scopes, scope);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether the viewer may open a section of an
 * Agent's settings: they hold the scope its read needs. Every place that lists
 * or opens sections asks here, so a section the server would refuse to read is
 * never offered and never queried.
 */
export function maySeeSection(
  access: AgentAccess,
  section: SandboxSection,
): boolean {
  return holds(access, SECTION_READ_SCOPE[section]);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a section of an Agent's settings is locked
 * for the viewer: they hold none of the scopes that change something in it. A
 * section where they hold some of them is not locked; it disables only the
 * controls they lack.
 */
export function isLockedSection(
  access: AgentAccess,
  section: SandboxSection,
): boolean {
  return !SECTION_SCOPES[section].some((s) => holds(access, s));
}

export function ownerName(access: AgentAccess): string {
  return access.role === "editor"
    ? (access.ownerEmail ?? "a former user")
    : "you";
}
