import type { ApprovalView, PromotionRule } from "api-server-api";

import { useStore } from "../../../store.js";
import { confirmStagedGatewayRestart } from "../../egress-rules/gateway-restart.js";

interface EgressApprovalRestart {
  confirmAllowPath: (confirmLabel: string) => Promise<boolean>;
  confirmDenyPath: (confirmLabel: string) => Promise<boolean>;
  confirmHost: (confirmLabel: string) => Promise<boolean>;
  permanentTooltip: string;
  denyForeverTooltip: string;
  allowHostTooltip: string;
}

export function useEgressApprovalRestart(
  row: ApprovalView,
): EgressApprovalRestart {
  const showConfirm = useStore((s) => s.showConfirm);

  const payload =
    row.payload.kind === "ext_authz" || row.payload.kind === "egress_proposal"
      ? row.payload
      : null;
  const narrowRule: PromotionRule | null = payload
    ? {
        host: payload.host,
        method: payload.method,
        pathPattern: payload.path,
        source: "inbox",
      }
    : null;
  const hostRule: PromotionRule | null = payload
    ? { host: payload.host, method: "*", pathPattern: "*", source: "inbox" }
    : null;

  /* UNIT_BOUNDARY_DESCRIPTION: an allow is written for the parent too when the request names one; a denial never is. */
  const allowedFor = payload?.parentAgentId ? [payload.parentAgentId] : [];

  const confirmFor = (
    rule: PromotionRule | null,
    confirmLabel: string,
    addsAlsoFor: readonly string[] = [],
  ) =>
    rule
      ? confirmStagedGatewayRestart(
          showConfirm,
          row.agentId,
          { adds: [rule], addsAlsoFor },
          confirmLabel,
        )
      : Promise.resolve(true);

  const inspectionNote = payload
    ? ` Needs request inspection for ${payload.host}, which restarts the network gateway unless it is already inspected.`
    : "";

  return {
    confirmAllowPath: (confirmLabel) =>
      confirmFor(narrowRule, confirmLabel, allowedFor),
    confirmDenyPath: (confirmLabel) => confirmFor(narrowRule, confirmLabel),
    confirmHost: (confirmLabel) =>
      confirmFor(hostRule, confirmLabel, allowedFor),
    permanentTooltip: `Allow this exact path on this host (writes a rule).${inspectionNote}`,
    denyForeverTooltip: `Deny this exact path on this host (writes a deny rule).${inspectionNote}`,
    allowHostTooltip: payload
      ? `Allow all requests to ${payload.host} (writes a wildcard rule). Never restarts the network gateway.`
      : "Allow all requests to this host (writes a wildcard rule).",
  };
}
