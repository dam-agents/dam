export {
  ALL_PERMISSIONS,
  grants,
  isPermission,
  KEY_PERMISSIONS,
  PERMISSIONS,
  type Permission,
} from "./permissions.js";
export { PLATFORM_AGENT_KEY_SCOPES, ROLES, type Role } from "./roles.js";
export {
  accountableUser,
  callerOfSignIn,
  signedInEmailOf,
} from "./principals.js";
export type {
  AgentKeyCredential,
  AgentKeyScopes,
  AgentPrincipal,
  Authenticated,
  Credential,
  Principal,
  SessionCredential,
  UserKeyCredential,
  UserPrincipal,
} from "./principals.js";
export {
  accountOfUser,
  ownerOfAccount,
  nameOf,
  type AccountId,
  type AccountResource,
  type AgentResource,
  type ArtifactResource,
  type EnvironmentResource,
  type InstallResource,
  type Resource,
  type ResourceName,
} from "./resources.js";
export {
  authorize,
  rolesOn,
  type Decision,
  type Denial,
  type DenialReason,
} from "./authorize.js";
export {
  keyScopeRefusalMessage,
  refuseAgentKeyScopes,
  refuseUserKeyScopes,
  type KeyScopeRefusal,
} from "./key-scopes.js";
export {
  actingAgentOf,
  agentRef,
  accountWideAgents,
  reachesAgent,
  type AgentRef,
  type Call,
  type RequestAccess,
  type Target,
  type TargetKind,
} from "./targets.js";
export { denialError, refuseWithheld } from "./denial-error.js";
export {
  ALL_KEY_SWITCH_IDS,
  APPS_SWITCH,
  CREATE_SUB_AGENTS_SWITCH,
  DEFAULT_KEY_SWITCH_IDS,
  grantsEverySwitch,
  KEY_SWITCHES,
  keySwitchesOn,
  keySwitchPermissions,
  platformKeyScopes,
  refuseKeySwitches,
  type KeySwitch,
  type KeySwitchSide,
} from "./key-switches.js";
