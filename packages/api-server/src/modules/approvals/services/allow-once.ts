import type {
  AllowOnceShape,
  ApprovalsRepository,
} from "../infrastructure/approvals-repository.js";

// UNIT_BOUNDARY_DESCRIPTION: uses up an approve once that a request sent again may take before its gate files or joins an approval. For an owner whose approve once outlives the client that asked, which is an owner with owner requests in Slack on, a network request, a web search or a tool call of the same shape takes one that was answered within a hold window. For any other owner, the gates keep the rule from before that feature: only a tool call takes one, and only until its approval's own expiry. A platform search asks for that tool-call rule too (`untilExpiry`), because its tool call stops waiting long before the approval ends and the owner's answer has only the next call to reach.
export async function takeAllowOnce(
  deps: {
    repo: Pick<ApprovalsRepository, "consumeAllowOnce">;
    holdSeconds: number;
    allowOnceOutlivesClient?: (ownerSub: string) => Promise<boolean>;
  },
  input: {
    agentId: string;
    ownerSub: string;
    shape: AllowOnceShape;
    untilExpiry?: boolean;
  },
): Promise<string | null> {
  const target = { agentId: input.agentId, shape: input.shape };
  const outlives = deps.allowOnceOutlivesClient
    ? await deps.allowOnceOutlivesClient(input.ownerSub).catch(() => false)
    : true;
  if (outlives)
    return deps.repo.consumeAllowOnce({
      ...target,
      answeredSince: new Date(Date.now() - deps.holdSeconds * 1000),
    });
  if (input.shape.type !== "mcp_tool_call" && !input.untilExpiry) return null;
  return deps.repo.consumeAllowOnce({
    ...target,
    answeredSince: new Date(0),
    unexpired: true,
  });
}
