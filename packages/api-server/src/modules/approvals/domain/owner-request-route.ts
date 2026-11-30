import type { OwnerRoute } from "api-server-api";

export type CardReach = "ok" | "unlinked" | "off";

export interface HoldSituation {
  addressedTurnOpen: boolean;
  releasedTurnOpen: boolean;
  channelTurnOpen: boolean;
  attended: boolean;
  scheduledWebSearch: boolean;
  cardReach: CardReach;
}

export type HoldBasis =
  | "addressed-turn"
  | "released-turn"
  | "unattended-channel-turn"
  | "scheduled-web-search"
  | "hold";

export interface HoldDecision {
  readonly verdict: "hold" | "refuse";
  readonly route: OwnerRoute;
  readonly basis: HoldBasis;
}

// UNIT_BOUNDARY_DESCRIPTION: whether a gate holds an unmatched request for its owner or refuses it at once, and how the request reaches the owner. Five rules, in order: a web search of a scheduled session refuses, as before owner requests in Slack, also while a Slack turn of the same agent is open, because the search names its own session; an addressed Slack turn of an owner who can get cards holds on the `turn` route; a Slack turn whose person pressed "Don't wait" refuses for an owner who can get cards, also while someone has the agent open, so a retry does not wait again, and for any other owner the press changes nothing; a channel turn that nobody attends refuses, because nobody there can answer; every other request holds on the `background` route. A refused request still files its row for the owner, on the `background` route.
export function decideHold(situation: HoldSituation): HoldDecision {
  if (situation.scheduledWebSearch)
    return {
      verdict: "refuse",
      route: "background",
      basis: "scheduled-web-search",
    };
  if (situation.addressedTurnOpen && situation.cardReach === "ok")
    return { verdict: "hold", route: "turn", basis: "addressed-turn" };
  if (situation.releasedTurnOpen && situation.cardReach === "ok")
    return { verdict: "refuse", route: "background", basis: "released-turn" };
  if (situation.channelTurnOpen && !situation.attended)
    return {
      verdict: "refuse",
      route: "background",
      basis: "unattended-channel-turn",
    };
  return { verdict: "hold", route: "background", basis: "hold" };
}
