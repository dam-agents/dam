export interface AgentIdentity {
  owner: string;
  agentId: string;
  environmentOf?: string;
}

export interface EgressIdentity {
  ownerSub: string;
  agentId: string;
  environment?: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whose rules and approvals an egress request falls
 * under: always the Agent that sent it. A sub-agent's request must pass its
 * parent's rules too, which the wrapper of the egress check decides and not
 * this. An Environment is a sub-agent like any other, so its requests fall
 * under its own rules too; the result names it (by its name, or its id when the row is
 * gone) so an approval says where the request came from. An Environment whose
 * parent is gone or has another owner resolves to nothing, and the gate denies
 * its request.
 */
export function createEgressIdentityResolver(deps: {
  identityOf: (agentId: string) => Promise<AgentIdentity | null>;
  environmentName: (agentId: string) => Promise<string | null>;
}): { resolve(agentId: string): Promise<EgressIdentity | null> } {
  return {
    async resolve(agentId) {
      const self = await deps.identityOf(agentId);
      if (!self) return null;
      if (!self.environmentOf)
        return { ownerSub: self.owner, agentId: self.agentId };
      const parent = await deps.identityOf(self.environmentOf);
      if (!parent || parent.owner !== self.owner) return null;
      return {
        ownerSub: self.owner,
        agentId: self.agentId,
        environment: (await deps.environmentName(self.agentId)) ?? self.agentId,
      };
    },
  };
}
