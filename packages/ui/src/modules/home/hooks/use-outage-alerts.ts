import type { OutageAlertNotice } from "api-server-api";
import { useMemo } from "react";

import { type AttentionData, useDismissibleNotices } from "./use-dismissals.js";

interface OutageAlerts {
  waiting: readonly OutageAlertNotice[];
  dismiss: (alert: OutageAlertNotice) => void;
}

const selectOutageAlerts = (data: AttentionData) => data.outageAlerts ?? [];
const outageAlertId = (alert: OutageAlertNotice) => alert.id;
const shownAt = (alert: OutageAlertNotice) =>
  Date.parse(alert.recoveredAt ?? alert.since);

export function useOutageAlerts(): OutageAlerts {
  const { waiting: unsorted, dismiss } = useDismissibleNotices(
    "outage-alert",
    selectOutageAlerts,
    outageAlertId,
  );

  const waiting = useMemo(
    () => [...unsorted].sort((a, b) => shownAt(b) - shownAt(a)),
    [unsorted],
  );

  return { waiting, dismiss };
}
