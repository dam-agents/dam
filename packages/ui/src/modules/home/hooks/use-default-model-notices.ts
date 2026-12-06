import type { DefaultModelNotice } from "api-server-api";
import { useCallback, useMemo } from "react";

import { useDismissedKind } from "./use-dismissals.js";

interface DefaultModelNotices {
  all: readonly DefaultModelNotice[];
  byAgentEvenDismissed: ReadonlyMap<string, readonly DefaultModelNotice[]>;
  waiting: readonly DefaultModelNotice[];
  dismiss: (notice: DefaultModelNotice) => void;
}

export function useDefaultModelNotices(): DefaultModelNotices {
  const { data, dismissed, dismissIds } = useDismissedKind("default-model");

  const { all, byAgentEvenDismissed, waiting } = useMemo(() => {
    const notices = data?.defaultModels ?? [];
    const byAgent = new Map<string, DefaultModelNotice[]>();
    for (const notice of notices)
      byAgent.set(notice.agentId, [
        ...(byAgent.get(notice.agentId) ?? []),
        notice,
      ]);
    return {
      all: notices,
      byAgentEvenDismissed: byAgent,
      waiting: notices.filter((n) => !dismissed.has(n.id)),
    };
  }, [data, dismissed]);

  const dismiss = useCallback(
    (notice: DefaultModelNotice) => dismissIds([notice.id]),
    [dismissIds],
  );

  return { all, byAgentEvenDismissed, waiting, dismiss };
}
