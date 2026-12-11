import { agentKindSchema, type AgentKind } from "api-server-api";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import {
  ANN_AGENT_KIND,
  ANN_KB_SHARE_ROOTS,
  ANN_KB_TEMPLATE,
  LABEL_OWNER,
} from "../../modules/agents/infrastructure/labels.js";
import { legacyShareRoots } from "../../modules/kb-shares/domain/legacy-roots.js";

export interface AgentIdentity {
  agentId: string;
  owner: string;
  kbShareRoots?: readonly string[];
}

export async function resolveAgent(
  getAgent: (id: string) => Promise<KubeObject | null>,
  agentId: string,
): Promise<AgentIdentity | null> {
  const obj = await getAgent(agentId);
  if (!obj) return null;
  const owner = obj.metadata?.labels?.[LABEL_OWNER];
  if (!owner) return null;

  const annotations = obj.metadata?.annotations ?? {};
  const kindParse = agentKindSchema.safeParse(annotations[ANN_AGENT_KIND]);
  const shareRoots = shareRootsOf(
    annotations,
    kindParse.success ? kindParse.data : undefined,
  );
  return {
    agentId,
    owner,
    ...(shareRoots ? { kbShareRoots: shareRoots } : {}),
  };
}

function shareRootsOf(
  annotations: Record<string, string>,
  kind: AgentKind | undefined,
): readonly string[] | undefined {
  const declared = (annotations[ANN_KB_SHARE_ROOTS] ?? "")
    .split(",")
    .map((root) => root.trim())
    .filter((root) => root.length > 0);
  if (declared.length > 0) return declared;
  if (kind !== "knowledge-base") return undefined;
  return legacyShareRoots(annotations[ANN_KB_TEMPLATE]);
}
