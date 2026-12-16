import { useFeatures } from "../../features/api/queries.js";

/* UNIT_BOUNDARY_DESCRIPTION: whether this person is offered Sentry: its switch and the Agent policy in an Agent's General settings, and the company security policy on the Operator page. It decides only what is offered. An Agent that has Sentry on stays under its rules, and shows its switch and its policy, whatever this says. */
export function useSentryOffered(): boolean {
  return useFeatures().data?.sentry ?? false;
}
