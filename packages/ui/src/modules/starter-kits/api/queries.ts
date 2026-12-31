import { skipToken, useQuery } from "@tanstack/react-query";
import { LINKED_KIT_CATALOG } from "api-server-api";
import { useMemo } from "react";

import { trpc } from "../../../trpc.js";
import { resolveFeaturedKits } from "../lib/catalog-cards.js";
import { kitLinkUrl, mayReadKit } from "../lib/kit-link.js";

export function useStarterKits(enabled = true) {
  return useQuery({
    ...trpc.starterKits.list.queryOptions(),
    enabled,
  });
}

export function useFeaturedKits() {
  const addresses = useQuery({
    ...trpc.starterKits.featured.queryOptions(),
    staleTime: Infinity,
  });
  const kits = useStarterKits();
  return useMemo(
    () => resolveFeaturedKits(addresses.data ?? [], kits.data ?? []),
    [addresses.data, kits.data],
  );
}

export function useStarterKit(catalog: string | null, id: string | null) {
  const linked = catalog === LINKED_KIT_CATALOG;
  const catalogKit = useQuery({
    ...trpc.starterKits.get.queryOptions({
      catalog: catalog ?? "",
      id: id ?? "",
    }),
    enabled: !linked && catalog !== null && id !== null,
    refetchOnMount: "always",
    retry: (failures, error) =>
      error.data?.code !== "NOT_FOUND" && failures < 3,
  });
  const linkedKit = useQuery({
    ...trpc.starterKits.inspect.queryOptions({ url: kitLinkUrl(id ?? "") }),
    enabled: linked && id !== null && mayReadKit(id),
    staleTime: Infinity,
    refetchOnMount: "always",
    retry: (failures, error) =>
      error.data?.code === "BAD_GATEWAY" && failures < 2,
  });
  return linked ? linkedKit : catalogKit;
}

export function useKitUpdates() {
  return useQuery({
    ...trpc.starterKits.updates.queryOptions(),
    staleTime: 60_000,
  });
}

export function useKitUpdate(agentId: string | null) {
  const { data } = useKitUpdates();
  return agentId ? data?.find((u) => u.agentId === agentId) : undefined;
}

export function useKitUpdateChanges(
  agentId: string,
  target: string | null,
  enabled: boolean,
) {
  const base = trpc.starterKits.updateChanges.queryOptions({ agentId });
  return useQuery({
    queryKey: [...base.queryKey, target],
    queryFn:
      enabled && target !== null
        ? (ctx) => base.queryFn!({ ...ctx, queryKey: base.queryKey })
        : skipToken,
    staleTime: Infinity,
  });
}
