import type { SecurityCheckNotice } from "api-server-api";

import { type AttentionData, useDismissibleNotices } from "./use-dismissals.js";

export interface SecurityCheckNotices {
  waiting: readonly SecurityCheckNotice[];
  dismiss: (notice: SecurityCheckNotice) => void;
}

const selectSecurityChecks = (data: AttentionData) => data.securityChecks ?? [];
const securityCheckId = (notice: SecurityCheckNotice) => notice.id;

// UNIT_BOUNDARY_DESCRIPTION: the security check alerts the bell tells, without the ones the owner dismissed. A dismissal names one report, so it hides that alert only and the next report is told again.
export function useSecurityCheckNotices(): SecurityCheckNotices {
  const { waiting, dismiss } = useDismissibleNotices(
    "security-check",
    selectSecurityChecks,
    securityCheckId,
  );
  return { waiting, dismiss };
}
