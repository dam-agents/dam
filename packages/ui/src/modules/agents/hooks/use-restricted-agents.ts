import { useFeatures } from "../../features/api/queries.js";

/* UNIT_BOUNDARY_DESCRIPTION: whether this person is offered a Restricted Agent when they create an Agent. An Agent that is one shows its mark to everyone who can open it, whatever this says. */
export function useRestrictedAgents(): boolean {
  return useFeatures().data?.["restricted-agents"] ?? false;
}
