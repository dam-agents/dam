import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import { LABEL_OWNER } from "../../modules/agents/infrastructure/labels.js";

export interface AgentIdentity {
  agentId: string;
  owner: string;
}

export async function resolveAgent(
  getAgent: (id: string) => Promise<KubeObject | null>,
  agentId: string,
): Promise<AgentIdentity | null> {
  const obj = await getAgent(agentId);
  if (!obj) return null;
  const owner = obj.metadata?.labels?.[LABEL_OWNER];
  if (!owner) return null;
  return { agentId, owner };
}
