import { useMutation } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";
import { agentsKeys } from "../../agents/api/queries.js";

const EGRESS_AND_APPROVALS = [
  trpc.egressRules.pathKey(),
  trpc.approvals.pathKey(),
];

export function useCreateEgressRule() {
  return useMutation({
    ...trpc.egressRules.create.mutationOptions(),
    meta: {
      invalidates: EGRESS_AND_APPROVALS,
      errorToast: "Couldn't add the rule",
    },
  });
}

export function useRevokeEgressRule() {
  return useMutation({
    ...trpc.egressRules.revoke.mutationOptions(),
    meta: {
      invalidates: EGRESS_AND_APPROVALS,
      errorToast: "Couldn't revoke the rule",
    },
  });
}

export function useApplyEgressPreset() {
  return useMutation({
    ...trpc.egressRules.applyPreset.mutationOptions(),
    meta: {
      invalidates: EGRESS_AND_APPROVALS,
      errorToast: "Couldn't apply preset",
    },
  });
}

export function useRestorePlatformRule() {
  return useMutation({
    ...trpc.egressRules.restorePlatformRule.mutationOptions(),
    meta: {
      invalidates: [trpc.egressRules.pathKey()],
      errorToast: "Couldn't restore the rule",
    },
  });
}

export function useSetChildEgress() {
  return useMutation({
    ...trpc.egressRules.setChildEgress.mutationOptions(),
    meta: {
      invalidates: [trpc.egressRules.pathKey()],
      errorToast: "Couldn't change the setting",
    },
  });
}

export function useSetWebSearchRule() {
  return useMutation({
    ...trpc.webSearch.setRule.mutationOptions(),
    meta: {
      invalidates: [trpc.webSearch.pathKey(), trpc.approvals.pathKey()],
      errorToast: "Couldn't change the web search rule",
    },
  });
}

export function useSetWebSearchControl() {
  return useMutation({
    ...trpc.agents.setWebSearchControl.mutationOptions(),
    meta: {
      invalidates: [agentsKeys.listWithChannels(), trpc.webSearch.pathKey()],
      errorToast: "Couldn't change web search control",
    },
  });
}
