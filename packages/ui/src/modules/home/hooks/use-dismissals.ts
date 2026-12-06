import { useMutation } from "@tanstack/react-query";
import type { DismissedEntry } from "api-server-api";
import { useCallback, useMemo } from "react";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import { useAttention } from "../api/queries.js";
import {
  dismissalsByKey,
  type DismissalTarget,
  dismissalTarget,
  isDismissedItem,
} from "../lib/dismissals.js";
import type { FeedItem } from "../lib/feed-item.js";

function useDismissAttentionMutation() {
  return useMutation({
    ...trpc.attention.dismiss.mutationOptions(),
    meta: { errorToast: "Couldn't dismiss" },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: trpc.attention.listForOwner.queryKey(),
      }),
  });
}

export function useDismissedKind(kind: DismissedEntry["kind"]) {
  const attention = useAttention();
  const { mutate } = useDismissAttentionMutation();

  const dismissed = useMemo(
    () =>
      new Set(
        (attention.data?.dismissed ?? [])
          .filter((d) => d.kind === kind)
          .map((d) => d.id),
      ),
    [attention.data, kind],
  );

  const dismissIds = useCallback(
    (ids: readonly string[]) => {
      if (ids.length > 0) mutate({ items: ids.map((id) => ({ kind, id })) });
    },
    [mutate, kind],
  );

  return { data: attention.data, dismissed, dismissIds };
}

interface Dismissals {
  isDismissed: (item: FeedItem) => boolean;
  dismiss: (items: readonly FeedItem[]) => void;
}

export function useDismissals(): Dismissals {
  const attention = useAttention();
  const { mutate } = useDismissAttentionMutation();

  const byKey = useMemo(
    () => dismissalsByKey(attention.data?.dismissed ?? []),
    [attention.data],
  );

  const isDismissed = useCallback(
    (item: FeedItem) => isDismissedItem(item, byKey),
    [byKey],
  );

  const dismiss = useCallback(
    (items: readonly FeedItem[]) => {
      const targets = items
        .map(dismissalTarget)
        .filter((target): target is DismissalTarget => target !== null);
      if (targets.length > 0) mutate({ items: targets });
    },
    [mutate],
  );

  return { isDismissed, dismiss };
}
