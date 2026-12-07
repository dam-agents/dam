import { useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";
import { useFeatures } from "../../features/api/queries.js";

const TREE_STALE_MS = 5_000;

export function useNavTreeEnabled(): boolean {
  return useFeatures().data?.["nav-tree"] ?? false;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the tree's read of the attention record: for each
 * Agent the owner has, the recent rows and the counts behind the "N more"
 * line. It never asks an Agent, so a sleeping Agent stays asleep. The live
 * `attention` hint refreshes it, as it refreshes `attention.listForOwner`,
 * since both sit under `trpc.attention.pathKey()`.
 */
export function useAttentionTree() {
  return useQuery({
    ...trpc.attention.treeForOwner.queryOptions(),
    staleTime: TREE_STALE_MS,
  });
}
