export {
  ALL_PERMISSIONS,
  grants,
  isPermission,
  KEY_PERMISSIONS,
  PERMISSIONS,
  type Permission,
} from "./permissions.js";
export { PLATFORM_AGENT_KEY_SCOPES, ROLES, type Role } from "./roles.js";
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
