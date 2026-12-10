import type { Brand, FeatureId } from "api-server-api";

import { securityCheckFeatureRow } from "./security-check-feature-row.js";

export interface FeatureRow {
  label: string;
  description: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the name and the one-line promise of every feature, as its switch shows them in Settings. The rows that name the install or its assistant are built from the brand. */
export function featureRows(brand: Brand): Record<FeatureId, FeatureRow> {
  return {
    "advanced-connections": {
      label: "Advanced connections",
      description:
        "See the pre-release connection catalog: Google services, Spotify, YouTube and custom client credentials.",
    },
    processes: {
      label: "Processes panel",
      description:
        "See what runs in your agent, what keeps it awake, and what finished while you were away.",
    },
    environments: {
      label: "Environments and kept sub-agents",
      description:
        "Let your agents run sandboxes of their own and keep them: Environments for other people and agents to open, such as one per pull request, and sub-agents kept after their result, which your agent can enter, give more work, run in parallel and continue a conversation with. Both sleep when unused and expire.",
    },
    hermes: {
      label: "Hermes harness",
      description:
        "Offer Nous Research's Hermes Agent beside the other harnesses when you start a session or pick an agent's defaults, on agents whose image carries it.",
    },
    "github-enterprise-hosts": {
      label: "GitHub Enterprise hosts",
      description:
        "Pick which GitHub Enterprise host to connect to, and move a GitHub Enterprise sign-in to another host, on an install that offers more than one.",
    },
    "chat-network-approvals": {
      label: "Network approvals in the chat",
      description:
        "Allow or deny an agent's waiting network request in the open conversation, above the message box. Without it, approvals wait in the approvals list and in notifications.",
    },
    "one-time-tasks": {
      label: "One-time tasks",
      description:
        "Create a schedule that runs once, at a set time or right away, in a session of its own, and edit one before it runs.",
    },
    "nav-tree": {
      label: "Left nav tree",
      description:
        "Show each of your agents as a group in the left nav, with its pinned sessions under it, in place of the Agents and Sessions lists.",
    },
    "restricted-agents": {
      label: "Restricted agents",
      description:
        "Offer a restricted agent when you create one, on its own or from a starter kit. This is a UI mock for now: the agent is marked as restricted and nothing is enforced.",
    },
    "slack-owner-requests": {
      label: "Owner requests in Slack",
      description:
        "When one of your agents needs your answer, get a card in your Slack DM with the app, and answer there.",
    },
    "security-check": securityCheckFeatureRow(brand),
  };
}
