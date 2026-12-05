import type { AgentsService } from "api-server-api";
import type { InfraAgent } from "../infrastructure/agent-mappers.js";
import { resolveEffectiveHibernationTimeoutMs } from "../domain/spec-assembly.js";

export interface AgentSweep {
  tick(): Promise<void>;
}

/** UNIT_BOUNDARY_DESCRIPTION: who the sweep is in the security log. It deletes through the owner's Agents service, which is what scopes the delete to the owner's Agent, but the delete is the platform's, so the row names the sweep and not the owner. */
export const AGENT_SWEEP_ACTOR = {
  actor: "system:agent-sweep",
  actorKind: "system",
} as const;

export interface CreateAgentSweepDeps {
  listAgents: () => Promise<InfraAgent[]>;
  getAgent: (id: string) => Promise<InfraAgent | null>;
  agentsFor: (owner: string, as: typeof AGENT_SWEEP_ACTOR) => AgentsService;
  idleTimeoutMs: number;
}

function runsOnItsOwn(agent: InfraAgent, idleTimeoutMs: number, now: Date) {
  if (agent.stopRequested) return false;
  const idle = resolveEffectiveHibernationTimeoutMs(
    agent.spec.hibernationTimeout,
    idleTimeoutMs,
  );
  if (idle <= 0) return true;
  if (agent.pinned) return true;
  if (!agent.quietSince) return true;
  if (agent.reclaimed) return false;
  return now.getTime() - agent.quietSince.getTime() <= idle;
}

function isSweepDue(
  agent: InfraAgent,
  idleTimeoutMs: number,
  now: Date,
): boolean {
  if (!agent.sweepable || !agent.hibernated) return false;
  if (runsOnItsOwn(agent, idleTimeoutMs, now)) return false;
  if (agent.lifetimeMs <= 0) return true;
  if (!agent.hibernatedSince) return false;
  return now.getTime() - agent.hibernatedSince.getTime() >= agent.lifetimeMs;
}

// UNIT_BOUNDARY_DESCRIPTION: the platform's garbage collection of a Sweepable Agent, a temporary one, once it has hibernated for its lifetime, so a throwaway target no Invocation reaped does not hold a Machine Disk forever. An Agent is due only when the controller would not run its machine, by the controller's own rule for a wake (packages/controller/pkg/reconciler/hibernation.go, shouldRun), in that order: a stop request keeps the machine down, and otherwise an Agent that never hibernates, a Session or Invocation pin, or an unreadable activity time keeps it up, a reclaim mark newer than the activity keeps it down, and the idle window decides the rest — so a hibernated Agent the controller has not caught up with is left alone. That window is read exactly, from the install's duration and the Agent's own override, never the minutes the platform shows. Eligibility is decided again on a live read before each delete, because the listing is a snapshot. The delete carries no precondition of its own — the repository offers none — so a wake or a pin that lands between that read and the delete still loses the Agent; a conditional delete keyed on the read's version would close that gap.
export function createAgentSweep(deps: CreateAgentSweepDeps): AgentSweep {
  let running = false;

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const agents = await deps.listAgents();
      const at = new Date();
      let reaped = 0;
      for (const agent of agents) {
        if (!isSweepDue(agent, deps.idleTimeoutMs, at)) continue;
        if (!agent.owner) continue;
        try {
          const live = await deps.getAgent(agent.id);
          if (!live || !isSweepDue(live, deps.idleTimeoutMs, new Date()))
            continue;
          await deps.agentsFor(agent.owner, AGENT_SWEEP_ACTOR).delete(agent.id);
          reaped += 1;
        } catch (err) {
          process.stderr.write(
            `[agent-sweep] delete ${agent.id} failed: ${err instanceof Error ? err.message : err}\n`,
          );
        }
      }
      if (reaped > 0)
        process.stderr.write(`[agent-sweep] swept ${reaped} agent(s)\n`);
    } finally {
      running = false;
    }
  }

  return { tick };
}
