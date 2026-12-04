import { useCallback, useEffect, useState } from "react";

import { emitToast } from "@/lib/toast";

import { api } from "../../../api.js";
import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import { useAgents } from "../../agents/api/queries.js";
import { parseRoute } from "../../platform/lib/routes.js";
import { useAgentConnectionGrants } from "../../sandboxes/hooks/use-agent-connection-grants.js";
import { useAppConnections } from "../api/queries.js";
import { useGrantScopeAgent } from "../hooks/use-grant-scope-agent.js";
import { parentAddedMessage } from "../lib/connection-hierarchy.js";
import { signedInConnectionId, signedInTicket } from "../lib/oauth-return.js";
import { signInFollowUpStep } from "../lib/sign-in-follow-up.js";
import { GrantGithubScopeDialog } from "./grant-github-scope-dialog.js";

// UNIT_BOUNDARY_DESCRIPTION: what the app does when a GitHub sign-in returns. On an Agent's own pages, for its owner, it asks at once what that Agent reaches through the sign-in and adds it with that choice. Anywhere else it says the sign-in is there and how an Agent gets it. A starter kit's setup asks for itself, and a sign-in that came back for another reason, such as a re-authentication of an account the Agent already holds, asks nothing.
export function SignInFollowUp() {
  const [connectionId, setConnectionId] = useState(() =>
    parseRoute(window.location.pathname).view === "starter-kit"
      ? null
      : signedInConnectionId(window.location.search),
  );
  /* UNIT_BOUNDARY_DESCRIPTION: a sign-in that came back in this window is
   * finished here, with this person's credential; the callback stored nothing.
   * A finish that fails leaves the Connection as it was and says so. */
  useEffect(() => {
    const ticket = signedInTicket(window.location.search);
    if (!ticket) return;
    void api.connections.finishOAuth
      .mutate({ ticket })
      .then((finished) => {
        void queryClient.invalidateQueries({
          queryKey: trpc.connections.list.queryKey(),
        });
        setConnectionId((held) => held ?? finished.connectionId);
        window.history.replaceState(
          {},
          "",
          `${window.location.pathname}?oauth=success&connection=${encodeURIComponent(finished.connectionId)}`,
        );
        emitToast({ kind: "success", message: "Connection authorized." });
      })
      .catch((err: unknown) =>
        emitToast({
          kind: "error",
          message:
            err instanceof Error ? err.message : "The sign-in did not finish.",
        }),
      );
  }, []);
  const clear = useCallback(() => setConnectionId(null), []);
  if (connectionId === null) return null;
  const route = parseRoute(window.location.pathname);
  return route.view === "chat" ? (
    <SignedInForAgent
      connectionId={connectionId}
      agentId={route.agent}
      onDone={clear}
    />
  ) : (
    <SignedInAlone connectionId={connectionId} onDone={clear} />
  );
}

function useSignedInAccount(connectionId: string) {
  const { data: connections } = useAppConnections();
  if (!connections) return undefined;
  const account = connections.find((c) => c.id === connectionId);
  return account?.isParent ? account : null;
}

function SignedInAlone({
  connectionId,
  onDone,
}: {
  connectionId: string;
  onDone: () => void;
}) {
  const account = useSignedInAccount(connectionId);
  useEffect(() => {
    if (account === undefined) return;
    if (account)
      emitToast({ kind: "success", message: parentAddedMessage(account) });
    onDone();
  }, [account, onDone]);
  return null;
}

function SignedInForAgent({
  connectionId,
  agentId,
  onDone,
}: {
  connectionId: string;
  agentId: string;
  onDone: () => void;
}) {
  const account = useSignedInAccount(connectionId);
  const agentsLoaded = !useAgents().isPending;
  const scopeFor = useGrantScopeAgent(agentId);
  const grants = useAgentConnectionGrants(agentId);
  const step = signInFollowUpStep({
    isAccount: account === undefined ? undefined : account !== null,
    agentsLoaded,
    grantsLoaded: grants.loaded,
    viewerSetsScope: scopeFor !== undefined,
    held: grants.grantedIds.has(connectionId),
  });
  useEffect(() => {
    if (step === "wait" || step === "ask") return;
    if (step === "tell" && account)
      emitToast({ kind: "success", message: parentAddedMessage(account) });
    onDone();
  }, [step, account, onDone]);
  if (step !== "ask" || !account || !scopeFor) return null;
  return (
    <GrantGithubScopeDialog
      agent={scopeFor}
      connection={account}
      onGrantFull={() => grants.toggleGrant(connectionId, true)}
      onClose={onDone}
    />
  );
}
