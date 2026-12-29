import type { z } from "zod";
import type { Principal } from "../access/principals.js";
import type {
  agentEnvironmentMembersViewSchema,
  agentEnvironmentViewSchema,
  environmentAgentLookupSchema,
  environmentEndpointSchema,
  environmentMemberAgentSchema,
  environmentViewSchema,
  sharedEnvironmentViewSchema,
} from "./schemas.js";

export type EnvironmentEndpoint = z.infer<typeof environmentEndpointSchema>;
export type EnvironmentView = z.infer<typeof environmentViewSchema>;
export type AgentEnvironmentView = z.infer<typeof agentEnvironmentViewSchema>;
export type SharedEnvironmentView = z.infer<typeof sharedEnvironmentViewSchema>;
export type EnvironmentMemberAgent = z.infer<
  typeof environmentMemberAgentSchema
>;
export type AgentEnvironmentMembersView = z.infer<
  typeof agentEnvironmentMembersViewSchema
>;
export type EnvironmentAgentLookup = z.infer<
  typeof environmentAgentLookupSchema
>;

// UNIT_BOUNDARY_DESCRIPTION: a new App as the service takes it: the expiry already a date or "never", and no owning Agent, which the call names apart.
export interface EnvironmentCreateRequest {
  name: string;
  endpoints: EnvironmentEndpoint[];
  start?: string;
  storage?: string;
  expiresAt?: Date | "never";
  idleTimeoutMin?: number | "never";
}

// UNIT_BOUNDARY_DESCRIPTION: a change of an App as the service takes it: any of its expiry, idle timeout and readiness paths, where null removes a path.
export interface EnvironmentUpdateRequest {
  expiresAt?: Date | "never";
  idleTimeoutMin?: number | "never";
  ready?: Record<string, string | null>;
}

// UNIT_BOUNDARY_DESCRIPTION: a replacement list: its people, and its Agents when given; an omitted Agent list keeps the Agents it has, for a client that only knows people.
export interface MembersUpdate {
  emails: string[];
  agentIds?: string[];
}

export interface EnvironmentsService {
  list(owningAgentId: string): Promise<EnvironmentView[]>;
  listAll(): Promise<EnvironmentView[]>;
  agentMembers(owningAgentId: string): Promise<AgentEnvironmentMembersView>;
  setAgentMembers(
    owningAgentId: string,
    update: MembersUpdate,
  ): Promise<AgentEnvironmentMembersView>;
  setMembers(id: string, update: MembersUpdate): Promise<EnvironmentView>;
  lookupAgent(agentId: string): Promise<EnvironmentAgentLookup>;
  panelTarget(
    owningAgentId: string,
    address: string,
  ): Promise<{ url: string | null }>;
  create(
    owningAgentId: string,
    input: EnvironmentCreateRequest,
    by: Principal,
  ): Promise<AgentEnvironmentView>;
  ofAgent(owningAgentId: string): Promise<AgentEnvironmentView[]>;
  sharedWith(agentId: string): Promise<SharedEnvironmentView[]>;
  update(
    id: string,
    input: EnvironmentUpdateRequest,
  ): Promise<AgentEnvironmentView>;
  wake(id: string): Promise<void>;
  setAwake(id: string, awake: boolean): Promise<EnvironmentView>;
  delete(id: string, by: Principal): Promise<void>;
}
