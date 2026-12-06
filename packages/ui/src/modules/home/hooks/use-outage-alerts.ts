import type { OutageAlertNotice } from "api-server-api";
import { useCallback, useMemo } from "react";

import { useDismissedKind } from "./use-dismissals.js";

interface OutageAlerts {
  waiting: readonly OutageAlertNotice[];
  dismiss: (alert: OutageAlertNotice) => void;
}

const shownAt = (alert: OutageAlertNotice) =>
  Date.parse(alert.recoveredAt ?? alert.since);

export function useOutageAlerts(): OutageAlerts {
  const { data, dismissed, dismissIds } = useDismissedKind("outage-alert");

  const waiting = useMemo(
    () =>
      (data?.outageAlerts ?? [])
        .filter((alert) => !dismissed.has(alert.id))
        .sort((a, b) => shownAt(b) - shownAt(a)),
    [data, dismissed],
  );

  const dismiss = useCallback(
    (alert: OutageAlertNotice) => dismissIds([alert.id]),
    [dismissIds],
  );

  return { waiting, dismiss };
}
