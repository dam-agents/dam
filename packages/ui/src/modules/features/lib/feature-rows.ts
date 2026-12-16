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
    apps: {
      label: "Apps",
      description:
        "Let your agents run sandboxes of their own and keep them: Apps for other people and agents to open, such as one per pull request. They sleep when unused and expire.",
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
        "Allow or deny an agent's waiting network request in the open conversation, above the message box. Without it, approvals wait in Notifications, behind the bell.",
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
        "Offer a restricted agent when you create one, on its own or from a starter kit. A restricted agent reaches only hosts inside the organization, and each request to another host waits for its owner, who sees all of it.",
    },
    "sealed-artifacts": {
      label: "Sealed artifacts",
      description:
        "Your artifacts load nothing from other sites and cannot send data to them. An artifact that needs an outside image or library shows gaps until its agent fixes it.",
    },
    sentry: {
      label: "Sentry",
      description:
        "Offer the Sentry switch and the agent policy in an agent's General settings, and the company security policy on the Operator page, on an install that has Sentry. An agent with Sentry on keeps its switch and its rules whatever you choose here.",
    },
    "slack-owner-requests": {
      label: "Owner requests in Slack",
      description:
        "When one of your agents needs your answer, get a card in your Slack DM with the app, and answer there.",
    },
    "security-check": securityCheckFeatureRow(brand),
  };
}
