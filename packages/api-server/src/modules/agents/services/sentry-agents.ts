/* UNIT_BOUNDARY_DESCRIPTION: the stored Agents the Sentry switch is read from: each Agent's own switch, and the stored parent of every sub-agent and App. */
export interface SentryAgentsDeps {
  /* UNIT_BOUNDARY_DESCRIPTION: whether the install turned Sentry on (Helm `apiServer.sentry.enabled`); with it off no Agent has Sentry on, whatever its stored switch says. */
  readonly enabled: boolean;
  readonly agents: {
    get(agentId: string): Promise<{ spec: { sentry?: boolean } } | null>;
    list(): Promise<readonly { id: string; spec: { sentry?: boolean } }[]>;
  };
  readonly parents: {
    parentsOf(agentIds: readonly string[]): Promise<Map<string, string>>;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: which Agents have Sentry on, the one read every decision takes the switch from: the tool-access gate, the company and agent policies, and the policy's data. An Agent or parent that is not stored has its switch off; a read that fails is never taken as off: `has` and `now` reject, and the caller refuses or retries. */
export interface SentryAgents {
  has(agentId: string): Promise<boolean>;
  now(): Promise<string[]>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the longest chain of parents read. The table of parents keeps sub-agents one level deep; the bound only ends a chain that names itself. */
const MAX_DEPTH = 8;

/* UNIT_BOUNDARY_DESCRIPTION: an Agent has Sentry on when the install has Sentry on and the Agent's own switch is on, or the switch of its parent or any parent above. A sub-agent or App thus has Sentry on whenever the Agent that launched it has, whichever switch was turned. It takes the switch only, not that Agent's rules: an agent policy's rule, or a company rule that names the launcher, does not decide the sub-agent's calls. */
async function sentryOn(
  agentId: string,
  read: {
    switchOf(agentId: string): Promise<boolean>;
    parentOf(agentId: string): Promise<string | null>;
  },
): Promise<boolean> {
  let id: string | null = agentId;
  for (let depth = 0; id !== null && depth <= MAX_DEPTH; depth++) {
    if (await read.switchOf(id)) return true;
    id = await read.parentOf(id);
  }
  return false;
}

export function createSentryAgents(deps: SentryAgentsDeps): SentryAgents {
  return {
    async has(agentId) {
      if (!deps.enabled) return false;
      return sentryOn(agentId, {
        switchOf: async (id) =>
          (await deps.agents.get(id))?.spec.sentry === true,
        parentOf: async (id) =>
          (await deps.parents.parentsOf([id])).get(id) ?? null,
      });
    },
    async now() {
      if (!deps.enabled) return [];
      const agents = await deps.agents.list();
      const parents = await deps.parents.parentsOf(agents.map((a) => a.id));
      const switched = new Set(
        agents.filter((a) => a.spec.sentry === true).map((a) => a.id),
      );
      const on = await Promise.all(
        agents.map((agent) =>
          sentryOn(agent.id, {
            switchOf: async (id) => switched.has(id),
            parentOf: async (id) => parents.get(id) ?? null,
          }),
        ),
      );
      return agents.filter((_, i) => on[i]).map((agent) => agent.id);
    },
  };
}
