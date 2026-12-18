import type { FeatureFlags } from "api-server-api";

import type { ConversationServer } from "./page-conversation-host.js";

type FeatureRefusal = {
  ok: false;
  reason: "feature-off" | "agent-unreachable";
};

const OFF: FeatureRefusal = { ok: false, reason: "feature-off" };
const UNREAD: FeatureRefusal = { ok: false, reason: "agent-unreachable" };

/**
 * UNIT_BOUNDARY_DESCRIPTION: The page conversations feature decides what the
 * app offers, never what the server allows: a flag never gates an endpoint.
 * In the app the person who sees a page is its owner, so with their feature
 * off the app tells the page `feature-off` itself, at once, and never asks
 * the server. Flags it cannot read refuse as `agent-unreachable`, which a
 * page may try again. Whether the page is sealed is the shown document's
 * own rule; who may open a conversation is the server's.
 */
export function withConversationFeature(
  server: ConversationServer,
  flags: () => Promise<FeatureFlags>,
): ConversationServer {
  const refusal = () =>
    flags().then(
      (on) => (on["page-conversations"] === true ? null : OFF),
      () => UNREAD,
    );
  return {
    open: async (name) => (await refusal()) ?? server.open(name),
    list: async () => (await refusal()) ?? server.list(),
  };
}
