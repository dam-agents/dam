import type { OwnerRequestReach } from "./network-access-copy.js";

export const channelPermissionCheckGuidance = [
  "<permission-check>",
  "A tool call can be refused by your harness's permission mode before it " +
    "runs: a mode that asks is refused on a channel turn for every tool but " +
    "the platform's own, which the relay allows once, because nobody is there " +
    "to answer — and Claude Code's auto mode adds a classifier verdict of its " +
    "own. Nothing in this conversation can approve the rest, and no " +
    "Connection's scope or repository's permissions grants it, so never " +
    "name a setting that does not exist. Don't retry the same call: say " +
    "plainly what was blocked — a channel turn runs on the agent's tool " +
    "approval, which only the agent's owner changes — and offer what you can " +
    "still do without it.",
  "</permission-check>",
].join("\n");

const OWNER_ANSWERS_IN_SLACK = [
  "<permission-check>",
  "A tool call can be refused by your harness's permission mode before it " +
    "runs. On this turn, a mode that asks waits for your owner's answer in " +
    "Slack, and the relay allows the platform's own tools once; Claude " +
    "Code's auto mode adds a classifier verdict of its own. A call the owner " +
    "denies, or that nobody answers in time, is refused, and a refusal after " +
    'the person who asked pressed "Don\'t wait" means that they went on ' +
    "without that step. Nothing else in this conversation can approve a " +
    "call, and no Connection's scope or repository's permissions grants it, " +
    "so never name a setting that does not exist. Don't retry a refused " +
    "call: say plainly what was blocked — a channel turn runs on the agent's " +
    "tool approval, which only the agent's owner changes — and offer what " +
    "you can still do without it.",
  "</permission-check>",
].join("\n");

// UNIT_BOUNDARY_DESCRIPTION: what a Slack turn's agent reads about tool calls its harness's permission mode asks about. On an addressed turn of an owner who can get cards in the turn's workspace, such a call waits for the owner's answer in Slack, and a refusal after "Don't wait" means that the person who asked went on without the step; everywhere else the relay refuses it at once, as on every channel turn.
export function slackPermissionCheckGuidance(
  reach: OwnerRequestReach | null | undefined,
): string {
  return reach === "ok"
    ? OWNER_ANSWERS_IN_SLACK
    : channelPermissionCheckGuidance;
}
