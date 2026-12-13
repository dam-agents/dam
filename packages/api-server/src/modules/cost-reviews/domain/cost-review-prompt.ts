export const COST_REVIEW_SKILL = "agent-cost-review";
export const COST_REVIEW_SESSION_TITLE = "Cost review";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the first turn of the Session the platform opens
 * when the owner accepts the offer of a cost review. It names the skill that
 * holds the procedure, so the procedure lives in one place. The owner asked
 * for a review, not for changes, so the agent offers changes and makes none
 * before the owner says yes.
 */
export function composeCostReviewPrompt(): string {
  return [
    "Your owner accepted the platform's offer of a cost review for you, and will read your reply in this chat.",
    "",
    `Use your ${COST_REVIEW_SKILL} skill to find out where your spend went over the last 7 days and what would cut it most. Answer here in the chat.`,
    "Recommend changes and offer to make the ones you can. Do not change your schedules, instructions, skills or settings until the owner says yes.",
    `If you do not have the ${COST_REVIEW_SKILL} skill, say so, then review your spend as well as you can with \`dam metrics "$PLATFORM_AGENT_ID" --since 168\`.`,
  ].join("\n");
}
