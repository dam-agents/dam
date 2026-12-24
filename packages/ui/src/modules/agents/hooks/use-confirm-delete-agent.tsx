import { api } from "../../../api.js";
import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useAgents } from "../api/queries.js";
import { AgentNames } from "../components/agent-names.js";
import { subAgentsOf } from "../lib/sub-agents.js";

interface GoingArtifacts {
  count: number | null;
  shared: number;
}

async function artifactsOf(
  agentIds: readonly string[],
): Promise<GoingArtifacts> {
  try {
    const lists = await Promise.all(
      agentIds.map((agentId) => api.artifactLibrary.list.query({ agentId })),
    );
    const all = lists.flat();
    return {
      count: all.length,
      shared: all.filter((a) => a.visibility !== "private").length,
    };
  } catch {
    return { count: null, shared: 0 };
  }
}

function RestrictedArtifactsGo({
  artifacts: { count, shared },
}: {
  artifacts: GoingArtifacts;
}) {
  if (count === 0) return null;
  if (count === null)
    return (
      <>
        , and <strong>its artifacts with their share links</strong>
      </>
    );
  return (
    <>
      , and{" "}
      <strong>
        {count === 1 ? "its artifact" : `its ${String(count)} artifacts`}
      </strong>
      {shared > 0 &&
        (shared === 1
          ? ". One is shared, and its link stops working"
          : `. ${String(shared)} are shared, and their links stop working`)}
    </>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the confirmation before an Agent is deleted. It
 * names the sub-agents the viewer lists that go with it, since deleting an
 * Agent deletes its sub-agents; an Agent with none is asked about as before.
 * A Restricted Agent's artifacts go with it, so it counts them and says how
 * many share links end; when they cannot be counted it still says they go.
 */
export function useConfirmDeleteAgent() {
  const showConfirm = useStore((s) => s.showConfirm);
  const { data } = useAgents();
  return async (agent: AgentView): Promise<boolean> => {
    const subAgents = subAgentsOf(agent.id, [
      ...(data?.list ?? []),
      ...(data?.shared ?? []),
    ]);
    const artifacts = agent.restricted
      ? await artifactsOf([agent, ...subAgents].map((a) => a.id))
      : null;
    return showConfirm(
      <>
        This also deletes <strong>its workspace and sessions</strong>
        {subAgents.length > 0 && (
          <>
            , and {subAgents.length === 1 ? "its sub-agent" : "its sub-agents"}{" "}
            <strong>
              <AgentNames agents={subAgents} />
            </strong>
          </>
        )}
        {artifacts && <RestrictedArtifactsGo artifacts={artifacts} />}. There is
        no going back.
      </>,
      `Delete agent “${agent.name}”?`,
      { kind: "destructive", confirmLabel: "Delete agent" },
    );
  };
}
