import type { SecurityCheckNotice } from "api-server-api";
import { useCallback, useMemo } from "react";

import { useDismissedKind } from "../../home/hooks/use-dismissals.js";

export interface SecurityCheckNotices {
  waiting: readonly SecurityCheckNotice[];
  dismiss: (notice: SecurityCheckNotice) => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the security check alerts the bell tells, without the ones the owner dismissed. A dismissal names one report, so it hides that alert only and the next report is told again.
export function useSecurityCheckNotices(): SecurityCheckNotices {
  const { data, dismissed, dismissIds } = useDismissedKind("security-check");

  const waiting = useMemo(
    () =>
      (data?.securityChecks ?? []).filter(
        (notice) => !dismissed.has(notice.id),
      ),
    [data, dismissed],
  );

  const dismiss = useCallback(
    (notice: SecurityCheckNotice) => dismissIds([notice.id]),
    [dismissIds],
  );

  return { waiting, dismiss };
}
