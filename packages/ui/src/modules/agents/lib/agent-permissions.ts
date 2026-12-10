import type { AgentAccess, Permission } from "api-server-api";

import type { SandboxSection } from "../../platform/lib/routes.js";

const SECTION_PERMISSIONS: Record<SandboxSection, readonly Permission[]> = {
  setup: [
    "agents:manage",
    "availability:manage",
    "harnessConfig:manage",
    "lifecycle:manage",
  ],
  people: ["editors:manage"],
  providers: [
    "connections:manage",
    "spendLimits:manage",
    "harnessConfig:manage",
  ],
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

/* UNIT_BOUNDARY_DESCRIPTION: whether the server allows the viewer a permission on this Agent: the list it sends is what the one access decision allows, so a control is shown exactly when its call would be answered. */
export function holds(access: AgentAccess, permission: Permission): boolean {
  return access.permissions.includes(permission);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a section of an Agent's settings is locked
 * for the viewer: they hold none of the permissions it changes. A section
 * where they hold some of them is not locked; it disables only the controls
 * they lack.
 */
export function isLockedSection(
  access: AgentAccess,
  section: SandboxSection,
): boolean {
  return !SECTION_PERMISSIONS[section].some((p) => holds(access, p));
}

export function ownerName(access: AgentAccess): string {
  return access.role === "editor"
    ? (access.ownerEmail ?? "a former user")
    : "you";
}
