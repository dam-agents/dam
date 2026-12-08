import type { GrantToolOrigin } from "api-server-api";

import { getUser } from "../../../auth.js";

const CHANGED_AT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/* UNIT_BOUNDARY_DESCRIPTION: when a rule last changed, in the viewer's locale, such as "Dec 7, 3:27 PM". */
export function changedAtText(at: string): string {
  return CHANGED_AT.format(new Date(at));
}

function changerOf(origin: GrantToolOrigin): string {
  if (origin.setBy === getUser()?.profile.sub) return "you";
  return origin.setByEmail ?? "someone who uses this Agent";
}

/* UNIT_BOUNDARY_DESCRIPTION: the text of the mark on a rule a person set: who changed it ("you" for the viewer, else their email) and when, in the viewer's locale, such as "Changed by you · last changed Dec 7, 3:27 PM". */
export function ownerRuleMarkText(origin: GrantToolOrigin): string {
  return `Changed by ${changerOf(origin)} · last changed ${changedAtText(origin.setAt)}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the small mark on a tool, an operation or a group whose rule a person set, with who changed it and when. A rule from the description, or copied from the release before, has none.
export function OwnerRuleMark({
  origin,
  testId,
}: {
  origin: GrantToolOrigin;
  testId: string;
}) {
  if (origin.origin !== "user") return null;
  return (
    <span
      className="break-words font-sans text-xs text-muted-foreground"
      data-testid={testId}
    >
      {ownerRuleMarkText(origin)}
    </span>
  );
}
