/**
 * UNIT_BOUNDARY_DESCRIPTION: Every permission of the platform, in one table.
 * A permission names one thing and one of two verbs, `read` or `manage`;
 * managing a thing includes reading that same thing, and no permission
 * includes another. A permission marked `signedInOnly` is used only by a
 * person signed in: no API key ever holds it. A permission marked `opens`
 * gives an Agent more to reach than it is made with, so no role holds it on
 * a Restricted Agent. A permission marked `publishes` lets what an Agent
 * holds leave it, so on a Restricted Agent only a person signed in uses it.
 * Nothing else names a right.
 */
type PermissionRow = {
  about: string;
  signedInOnly?: true;
  opens?: true;
  publishes?: true;
};

type PermissionName = `${string}:${"read" | "manage"}`;

function permissionTable<Name extends PermissionName>(
  rows: Record<Name, PermissionRow>,
): Readonly<Record<Name, PermissionRow>> {
  return rows;
}

export const PERMISSIONS = permissionTable({
  "agents:manage": {
    about:
      "make, rename and delete the Agents something holds: on an account, its Agents; on an Agent, its sub-agents",
  },
  "agents:read": {
    about:
      "an Agent: its state, runtime, configuration, environment variables and channel bindings",
  },
  "apiKeys:manage": {
    about: "make, list and revoke API keys",
    signedInOnly: true,
  },
  "approvals:manage": {
    about: "see and answer what an Agent asks to be approved",
  },
  "artifacts:manage": {
    about: "make, change, share and delete artifacts and their folders",
  },
  "artifacts:read": { about: "artifacts and their folders" },
  "assistant:manage": {
    about:
      "the owner's assistant: its state, and starting its onboarding again",
    signedInOnly: true,
  },
  "availability:manage": {
    about: "disable an Agent, so nothing starts it, and enable it again",
  },
  "backgroundWork:read": { about: "what an Agent runs in the background" },
  "caseStudies:manage": { about: "release a case study", publishes: true },
  "caseStudies:read": { about: "case studies" },
  "channelLinks:manage": {
    about: "the flows that link the owner's Slack or Telegram identity",
  },
  "channelLinks:read": {
    about: "the owner's Slack channels and direct messages",
  },
  "channels:manage": {
    about: "which channels an Agent answers in, and who may talk to it",
  },
  "chatForms:manage": { about: "how an Agent asks with forms in a chat" },
  "chatForms:read": { about: "how an Agent asks with forms in a chat" },
  "connections:manage": {
    about: "which of the owner's Connections an Agent holds",
  },
  "connections:read": { about: "which Connections an Agent holds" },
  "costReviews:manage": {
    about: "start or dismiss a review of what an Agent costs",
  },
  "credentialInjection:manage": {
    about: "whether an Agent's gateway puts credentials into its requests",
  },
  "credentials:manage": {
    about: "make, change and delete the owner's Connections",
  },
  "credentials:read": { about: "the owner's Connections" },
  "editors:manage": {
    about: "who the Agent Editors of an Agent are",
    signedInOnly: true,
  },
  "editorship:manage": {
    about:
      "leave an Agent's Editor List: an editor removes their own place on it",
    signedInOnly: true,
  },
  "egressAllowances:manage": {
    about:
      "what an Agent reaches without asking: an allow rule, a preset, a remembered answer to an approval, and web searches that do not wait",
    opens: true,
  },
  "egressRules:manage": {
    about:
      "the hosts an Agent may not reach, and taking back what it was allowed",
  },
  "egressRules:read": { about: "the hosts an Agent may reach" },
  "envVars:manage": { about: "an Agent's environment variables" },
  "appAddresses:read": {
    about: "open an App at its addresses, through the gate",
  },
  "appMembers:manage": {
    about: "who may open an Agent's Apps: people and other Agents",
    publishes: true,
  },
  "apps:manage": {
    about:
      "make an Agent's Apps, wake them, keep them awake, change when they expire and when they sleep, delete them",
  },
  "apps:read": { about: "Apps" },
  "feed:manage": {
    about: "dismiss what the owner's home feed asks attention for",
  },
  "feed:read": { about: "the owner's home feed and events" },
  "files:manage": { about: "the files in an Agent's home" },
  "firstResult:manage": {
    about: "record the first result the owner's assistant delivered",
  },
  "grantScopes:manage": {
    about: "how an Agent calls a Connection it holds, such as as itself",
    signedInOnly: true,
  },
  "harnessConfig:manage": {
    about:
      "how an Agent runs: its harness, model, session defaults, tool approval and the model of its channel replies",
  },
  "harnessConfig:read": {
    about: "how an Agent runs: its harness, model and session defaults",
  },
  "install:manage": {
    about: "the install's budgets, spend ceilings and login page",
    signedInOnly: true,
  },
  "kbShares:manage": {
    about: "make, change and revoke shared knowledge bases",
    signedInOnly: true,
  },
  "kbShares:read": { about: "shared knowledge bases" },
  "kits:manage": {
    about: "make Starter Kits, apply them and update Agents made from them",
  },
  "kits:read": { about: "Starter Kits and their updates" },
  "knowledge:read": { about: "an Agent's knowledge bases" },
  "lifecycle:manage": {
    about: "start, stop, restart and update an Agent",
  },
  "metrics:read": { about: "an Agent's metrics" },
  "ownerRequests:manage": {
    about:
      "ask an Agent's owner to type a secret for it or to allow a network rule for it",
  },
  "platform:read": {
    about: "what the install offers: templates, harnesses, providers, features",
  },
  "preferences:manage": {
    about: "the owner's own settings of the web app",
    signedInOnly: true,
  },
  "preferences:read": { about: "the owner's own settings of the web app" },
  "profiles:manage": { about: "make, change and delete the owner's profiles" },
  "profiles:read": { about: "profiles" },
  "satelliteJobs:manage": {
    about: "run a Satellite: connect, take its jobs and report them",
  },
  "satellites:manage": {
    about: "give Satellites to Agents, cancel their jobs, remove them",
  },
  "satellites:read": { about: "Satellites and their jobs" },
  "schedules:manage": {
    about: "make, change, run and delete an Agent's schedules",
  },
  "schedules:read": { about: "schedules" },
  "securityChecks:manage": { about: "report the result of a security check" },
  "sessionMessages:manage": {
    about: "rename an Agent's sessions and send a message into one of them",
  },
  "sessions:manage": {
    about: "talk to an Agent: send prompts and use its sessions",
  },
  "sessions:read": { about: "an Agent's sessions" },
  "shareLinks:read": {
    about:
      "open an artifact at its share link as someone it is shared with, signed in on the share host; on a live interactive page, also send its Agent prompts and requests",
    signedInOnly: true,
  },
  "skillPublish:manage": {
    about: "publish a skill an Agent made",
    publishes: true,
  },
  "skills:manage": { about: "skills, skill sets and skill sources" },
  "skills:read": { about: "skills" },
  "spend:read": { about: "spend and its limits" },
  "spendLimits:manage": { about: "how much an Agent may spend" },
  "telegramChats:read": { about: "the Telegram chats an Agent is in" },
  "telemetry:read": { about: "an Agent's logs and turns" },
  "terminal:manage": {
    about: "control an Agent's machine through any runtime call",
  },
});

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const isPermission = (name: string): name is Permission =>
  Object.prototype.hasOwnProperty.call(PERMISSIONS, name);

/* UNIT_BOUNDARY_DESCRIPTION: whether a list of permissions gives the one asked for: the permission itself, or, for reading a thing, managing that same thing. Every role and every key's scopes are read through this one function. */
export function grants(
  held: readonly Permission[],
  asked: Permission,
): boolean {
  if (held.includes(asked)) return true;
  const [thing, verb] = asked.split(":");
  return verb === "read" && held.includes(`${thing}:manage` as Permission);
}

/* UNIT_BOUNDARY_DESCRIPTION: the permissions an API key may ever name in its scopes: every one but those used only by a person signed in. */
export const KEY_PERMISSIONS: readonly Permission[] = ALL_PERMISSIONS.filter(
  (p) => PERMISSIONS[p].signedInOnly !== true,
);
