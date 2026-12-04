/**
 * UNIT_BOUNDARY_DESCRIPTION: Everything a caller can be allowed to do on the
 * platform, in one list. A scope names a thing and what is done with it:
 * `read`, `manage`, or one verb of its own such as `agent:delete`. Managing a
 * thing includes reading that same thing, and no other scope includes another.
 *
 * Every caller holds scopes from this list and from nothing else. The owner,
 * signed in, holds every scope that `heldBy` does not keep for an operator.
 * An owner key holds the ones it was made with, on all of the owner's Agents
 * and the account. An Agent key holds a list on its one Agent and a list on
 * that Agent's sub-agents, and reaches nothing else: the Agent's own key, which
 * the platform issues, and one a person makes for an Agent are the same kind.
 * An Agent Editor holds a list on one Agent.
 *
 * Where a scope applies is said by the procedure that asks for it: on one
 * Agent, across the caller's Agents, or on the owner's account. A list held on
 * one Agent never reaches the account.
 *
 * `heldBy` says who may ever hold the scope: `anyone` the owner may give it to;
 * `person`, the signed-in owner alone, never a key; `operator`, a platform
 * operator alone.
 */
export const SCOPES = {
  "agent:create": { heldBy: "anyone", about: "make an Agent" },
  "agent:delete": { heldBy: "anyone", about: "delete an Agent" },
  "agent:read": {
    heldBy: "anyone",
    about: "an Agent's name, state and runtime",
  },
  "apiKeys:manage": {
    heldBy: "person",
    about: "make, list and revoke the owner's API keys",
  },
  "approvals:manage": {
    heldBy: "anyone",
    about: "see and answer what an Agent asks to be approved",
  },
  "artifacts:manage": {
    heldBy: "anyone",
    about: "make, change, share and delete artifacts and their folders",
  },
  "artifacts:read": { heldBy: "anyone", about: "artifacts and their folders" },
  "assistant:manage": {
    heldBy: "person",
    about:
      "the owner's assistant: its state, and starting its onboarding again",
  },
  "backgroundWork:read": {
    heldBy: "anyone",
    about: "what an Agent runs in the background",
  },
  "caseStudies:manage": { heldBy: "anyone", about: "release a case study" },
  "caseStudies:read": { heldBy: "anyone", about: "case studies" },
  "channelLinks:manage": {
    heldBy: "anyone",
    about: "the flows that link the owner's Slack or Telegram identity",
  },
  "channelLinks:read": {
    heldBy: "anyone",
    about: "the owner's Slack channels and direct messages",
  },
  "channels:manage": {
    heldBy: "anyone",
    about: "which channels an Agent answers in, and who may talk to it",
  },
  "chatForms:manage": {
    heldBy: "anyone",
    about: "how an Agent asks with forms in a chat",
  },
  "chatForms:read": {
    heldBy: "anyone",
    about: "how an Agent asks with forms in a chat",
  },
  "connections:manage": {
    heldBy: "anyone",
    about: "which of the owner's Connections an Agent holds",
  },
  "connections:read": {
    heldBy: "anyone",
    about: "which Connections an Agent holds",
  },
  "costReviews:manage": {
    heldBy: "anyone",
    about: "start or dismiss a review of what an Agent costs",
  },
  "credentialInjection:manage": {
    heldBy: "anyone",
    about: "whether an Agent's gateway puts credentials into its requests",
  },
  "credentials:manage": {
    heldBy: "anyone",
    about: "make, change and delete the owner's Connections",
  },
  "credentials:read": { heldBy: "anyone", about: "the owner's Connections" },
  "editors:manage": {
    heldBy: "person",
    about: "who the Agent Editors of an Agent are",
  },
  "editorship:manage": {
    heldBy: "person",
    about: "stop being an Agent Editor of an Agent",
  },
  "egressRules:manage": {
    heldBy: "anyone",
    about: "the hosts an Agent may reach",
  },
  "egressRules:read": {
    heldBy: "anyone",
    about: "the hosts an Agent may reach",
  },
  "envVars:manage": {
    heldBy: "anyone",
    about: "an Agent's environment variables",
  },
  "environments:manage": {
    heldBy: "anyone",
    about: "make, change and delete an Agent's Environments",
  },
  "environments:read": { heldBy: "anyone", about: "Environments" },
  "feed:manage": {
    heldBy: "anyone",
    about: "dismiss what the owner's home feed asks attention for",
  },
  "feed:read": { heldBy: "anyone", about: "the owner's home feed and events" },
  "files:manage": { heldBy: "anyone", about: "the files in an Agent's home" },
  "firstResult:manage": {
    heldBy: "anyone",
    about: "record the first result the owner's assistant delivered",
  },
  "grantScopes:manage": {
    heldBy: "person",
    about: "how an Agent calls a Connection it holds, such as as itself",
  },
  "install:manage": {
    heldBy: "operator",
    about: "the install's budgets, spend ceilings and login page",
  },
  "invocations:manage": {
    heldBy: "anyone",
    about: "start and stop the sub-agents an Agent invokes",
  },
  "invocations:read": {
    heldBy: "anyone",
    about: "the sub-agents an Agent invokes",
  },
  "kbShares:manage": {
    heldBy: "person",
    about: "make, change and revoke shared knowledge bases",
  },
  "kbShares:read": { heldBy: "anyone", about: "shared knowledge bases" },
  "kits:manage": {
    heldBy: "anyone",
    about: "make Starter Kits, apply them and update Agents made from them",
  },
  "kits:read": { heldBy: "anyone", about: "Starter Kits and their updates" },
  "knowledge:read": { heldBy: "anyone", about: "an Agent's knowledge bases" },
  "lifecycle:manage": {
    heldBy: "anyone",
    about: "start, stop and restart an Agent",
  },
  "metrics:read": { heldBy: "anyone", about: "an Agent's metrics" },
  "platform:read": {
    heldBy: "anyone",
    about: "what the install offers: templates, harnesses, providers, features",
  },
  "preferences:manage": {
    heldBy: "person",
    about: "the owner's own settings of the web app",
  },
  "preferences:read": {
    heldBy: "anyone",
    about: "the owner's own settings of the web app",
  },
  "profiles:manage": {
    heldBy: "anyone",
    about: "make, change and delete the owner's profiles",
  },
  "profiles:read": { heldBy: "anyone", about: "profiles" },
  "satellites:manage": {
    heldBy: "anyone",
    about: "give Satellites to Agents, cancel their jobs, remove them",
  },
  "satellites:read": { heldBy: "anyone", about: "Satellites and their jobs" },
  "satellites:serve": {
    heldBy: "anyone",
    about: "run a Satellite: connect, take jobs and report them",
  },
  "schedules:manage": {
    heldBy: "anyone",
    about: "make, change, run and delete an Agent's schedules",
  },
  "schedules:read": { heldBy: "anyone", about: "schedules" },
  "secretRef:manage": {
    heldBy: "anyone",
    about: "which Secret an Agent's settings name",
  },
  "securityChecks:manage": {
    heldBy: "anyone",
    about: "report the result of a security check",
  },
  "sessions:manage": {
    heldBy: "anyone",
    about: "talk to an Agent: send prompts and use its sessions",
  },
  "sessions:read": { heldBy: "anyone", about: "an Agent's sessions" },
  "settings:manage": { heldBy: "anyone", about: "an Agent's settings" },
  "settings:read": { heldBy: "anyone", about: "an Agent's settings" },
  "skillPublish:manage": {
    heldBy: "anyone",
    about: "publish a skill an Agent made",
  },
  "skills:manage": {
    heldBy: "anyone",
    about: "skills, skill sets and skill sources",
  },
  "skills:read": { heldBy: "anyone", about: "skills" },
  "spend:read": { heldBy: "anyone", about: "spend and its limits" },
  "spendLimits:manage": {
    heldBy: "anyone",
    about: "how much an Agent may spend",
  },
  "telegramChats:read": {
    heldBy: "anyone",
    about: "the Telegram chats an Agent is in",
  },
  "telemetry:read": { heldBy: "anyone", about: "an Agent's logs and turns" },
  "terminal:manage": {
    heldBy: "anyone",
    about: "open a terminal or SSH session on an Agent",
  },
} as const satisfies Record<
  string,
  { heldBy: "anyone" | "person" | "operator"; about: string }
>;

export type Scope = keyof typeof SCOPES;

/* UNIT_BOUNDARY_DESCRIPTION: whether a list of scopes gives the one a call needs: the scope itself, or for reading a thing, managing that same thing. This is the one check every caller is answered by. */
export function holds(held: readonly Scope[], needs: Scope): boolean {
  if (held.includes(needs)) return true;
  const [thing, verb] = needs.split(":");
  return verb === "read" && held.includes(`${thing}:manage` as Scope);
}

export const SCOPE_NAMES = Object.keys(SCOPES) as Scope[];

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a key may hold: every scope an owner may give, and none kept for the signed-in owner or for an operator. */
export const KEY_SCOPES: readonly Scope[] = SCOPE_NAMES.filter(
  (s) => SCOPES[s].heldBy === "anyone",
);

export const isScope = (s: string): s is Scope => s in SCOPES;

/* UNIT_BOUNDARY_DESCRIPTION: the scopes that mean something on one Agent: an Agent key holds these and no other. A procedure that applies on one Agent or across Agents asks for one of them, and the sockets of a session and a terminal ask for theirs; a test holds the list to what the procedures ask. */
export const AGENT_KEY_SCOPES: readonly Scope[] = [
  "agent:delete",
  "agent:read",
  "approvals:manage",
  "artifacts:read",
  "backgroundWork:read",
  "caseStudies:manage",
  "caseStudies:read",
  "channels:manage",
  "chatForms:manage",
  "chatForms:read",
  "connections:manage",
  "connections:read",
  "credentialInjection:manage",
  "egressRules:manage",
  "egressRules:read",
  "envVars:manage",
  "environments:manage",
  "environments:read",
  "files:manage",
  "invocations:manage",
  "invocations:read",
  "knowledge:read",
  "lifecycle:manage",
  "metrics:read",
  "platform:read",
  "profiles:read",
  "satellites:manage",
  "satellites:read",
  "schedules:manage",
  "schedules:read",
  "secretRef:manage",
  "sessions:manage",
  "sessions:read",
  "settings:manage",
  "settings:read",
  "skillPublish:manage",
  "skills:manage",
  "skills:read",
  "spend:read",
  "spendLimits:manage",
  "telegramChats:read",
  "telemetry:read",
  "terminal:manage",
];
