import { useAttentionTree } from "../api/queries.js";

export type TreeRead =
  | { state: "loading" }
  | { state: "failed"; retrying: boolean; retry: () => void }
  | { state: "ready" };

/**
 * UNIT_BOUNDARY_DESCRIPTION: where the tree's read of the attention record
 * stands, so a group still loading or one whose read failed never looks like
 * a group with no Sessions. Rows already read stay ready while a later
 * refresh fails.
 */
export function useTreeRead(): TreeRead {
  const tree = useAttentionTree();
  if (tree.data !== undefined) return { state: "ready" };
  if (tree.isError)
    return {
      state: "failed",
      retrying: tree.isFetching,
      retry: () => void tree.refetch(),
    };
  return { state: "loading" };
}
