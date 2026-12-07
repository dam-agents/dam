import type { DefaultModelNotice } from "api-server-api";
import { useMemo } from "react";

import { type AttentionData, useDismissibleNotices } from "./use-dismissals.js";

interface DefaultModelNotices {
  all: readonly DefaultModelNotice[];
  byAgentEvenDismissed: ReadonlyMap<string, readonly DefaultModelNotice[]>;
  waiting: readonly DefaultModelNotice[];
  dismiss: (notice: DefaultModelNotice) => void;
}

const selectDefaultModels = (data: AttentionData) => data.defaultModels ?? [];
const defaultModelId = (notice: DefaultModelNotice) => notice.id;

export function useDefaultModelNotices(): DefaultModelNotices {
  const { all, waiting, dismiss } = useDismissibleNotices(
    "default-model",
    selectDefaultModels,
    defaultModelId,
  );

  const byAgentEvenDismissed = useMemo(() => {
    const byAgent = new Map<string, DefaultModelNotice[]>();
    for (const notice of all)
      byAgent.set(notice.agentId, [
        ...(byAgent.get(notice.agentId) ?? []),
        notice,
      ]);
    return byAgent;
  }, [all]);

  return { all, byAgentEvenDismissed, waiting, dismiss };
}
