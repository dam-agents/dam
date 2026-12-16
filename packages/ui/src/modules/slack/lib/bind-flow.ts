import type { BindErrorCopy } from "../../agents/components/bind/bind-flow.js";

export function callbackErrorCopy(
  code: string,
  brandShort: string,
): BindErrorCopy {
  switch (code) {
    case "denied":
      return {
        title: "Login was cancelled",
        hint: `Run \`/${brandShort} bind\` in the channel to try again.`,
        terminal: true,
      };
    case "expired":
      return {
        title: "This bind link has expired",
        hint: `Run \`/${brandShort} bind\` in the channel to get a fresh link.`,
        terminal: true,
      };
    default:
      return {
        title: "Login failed",
        hint: `Run \`/${brandShort} bind\` in the channel to try again.`,
        terminal: true,
      };
  }
}

export function bindErrorCopy(
  code: string | undefined,
  brandShort: string,
): BindErrorCopy {
  switch (code) {
    case "BAD_REQUEST":
      return {
        title: "This link is invalid or has expired",
        hint: `Run \`/${brandShort} bind\` in the channel to get a fresh link.`,
        terminal: true,
      };
    case "CONFLICT":
      return {
        title: "That agent is already connected to this channel",
        hint: "Pick a different agent — a channel can hold several, but each only once.",
        terminal: false,
      };
    case "NOT_FOUND":
      return {
        title: "That agent no longer exists",
        hint: "Pick a different agent.",
        terminal: false,
      };
    case "UNPROCESSABLE_CONTENT":
      return {
        title: "Couldn't tell which Slack workspace this conversation is in",
        hint: `Run \`/${brandShort} bind\` in the conversation again — a fresh link carries its workspace.`,
        terminal: true,
      };
    case "SERVICE_UNAVAILABLE":
      return {
        title: "Slack couldn't be reached to check this conversation",
        hint: "The link is still good — try again in a moment.",
        terminal: false,
      };
    case "FORBIDDEN":
      return {
        title: "A restricted agent can't be connected here",
        hint: "It talks only with you, in your own Slack DM with the app. Pick another agent here, or ask it in that DM to post here: you approve each post.",
        terminal: false,
      };
    default:
      return {
        title: "Something went wrong",
        hint: `Try again — or run \`/${brandShort} bind\` in the channel for a fresh link.`,
        terminal: false,
      };
  }
}

export type OnboardStep =
  "waiting" | "confirm" | "auto" | "binding" | "done" | "picker";

/* UNIT_BOUNDARY_DESCRIPTION: where a page opened from a DM's "Get started" stands. Once the person's assistant is ready it binds at once when the server proved the signed-in account is the Slack person the link was issued for, and otherwise asks them to confirm, because a forwarded link would connect the reader's assistant to someone else's DM; one already in that DM counts as done; a person without an assistant in time, or a bind that failed otherwise, gets the ordinary picker on the same link, and keeps it. */
export function onboardStep(input: {
  assistantReady: boolean;
  sameAccount: boolean;
  timedOut: boolean;
  bind: "idle" | "pending" | "success" | "error";
  bindErrorCode: string | undefined;
}): OnboardStep {
  if (input.bind === "success") return "done";
  if (input.bind === "error")
    return input.bindErrorCode === "CONFLICT" ? "done" : "picker";
  if (input.bind === "pending") return "binding";
  if (input.timedOut) return "picker";
  if (!input.assistantReady) return "waiting";
  return input.sameAccount ? "auto" : "confirm";
}
