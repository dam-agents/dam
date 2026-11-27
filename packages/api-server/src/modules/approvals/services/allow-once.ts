import type {
  AllowOnceShape,
  ApprovalsRepository,
} from "../infrastructure/approvals-repository.js";

// UNIT_BOUNDARY_DESCRIPTION: uses up an approve once that a request sent again may take before its gate files or joins an approval. While an approve once outlives the client that asked, a network request, a web search or a tool call of the same shape takes one that was answered within a hold window. With owner requests in Slack turned off, the gates keep the rule from before that feature: only a tool call takes one, and only until its approval's own expiry.
export async function takeAllowOnce(
  deps: {
    repo: Pick<ApprovalsRepository, "consumeAllowOnce">;
    holdSeconds: number;
    allowOnceOutlivesClient?: boolean;
  },
  input: { agentId: string; shape: AllowOnceShape },
): Promise<string | null> {
  if (deps.allowOnceOutlivesClient !== false)
    return deps.repo.consumeAllowOnce({
      ...input,
      answeredSince: new Date(Date.now() - deps.holdSeconds * 1000),
    });
  if (input.shape.type !== "mcp_tool_call") return null;
  return deps.repo.consumeAllowOnce({
    ...input,
    answeredSince: new Date(0),
    unexpired: true,
  });
}
