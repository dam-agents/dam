import type { GrantToolOrigin } from "api-server-api";

import { getUser } from "../../../auth.js";

interface Props {
  origin: GrantToolOrigin;
  testId: string;
}

function setterOf(origin: GrantToolOrigin): string {
  if (origin.setBy === getUser()?.profile.sub) return "you";
  return origin.setByEmail ?? "someone who uses this Agent";
}

// UNIT_BOUNDARY_DESCRIPTION: where one rule in the tool access dialog came from: "From the description", with the description's own words that decide it, or "Set by" the person who set it. A rule copied from the release before counts as the person's who set it then.
export function ToolRuleOrigin({ origin, testId }: Props) {
  const text =
    origin.origin === "description"
      ? `From the description${origin.reason ? `: “${origin.reason}”` : ""}`
      : `Set by ${setterOf(origin)}`;
  return (
    <p
      className="break-words text-xs text-muted-foreground"
      data-testid={testId}
      data-origin={origin.origin}
    >
      {text}
    </p>
  );
}
