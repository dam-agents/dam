import { emitToast } from "@/lib/toast";

import { api } from "../../../api.js";
import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import { signedInTicket } from "./oauth-return.js";

const attempts = new Map<string, Promise<string | null>>();
let last: Promise<string | null> | null = null;

function replaceSearch(search: string): void {
  window.history.replaceState(
    {},
    "",
    search === ""
      ? window.location.pathname
      : `${window.location.pathname}?${search}`,
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a sign-in that came back in this window is
 * finished here, with this person's credential; the callback stored nothing.
 * The ticket leaves the link before the request goes out, so a view that
 * mounts again, or another view that reads the link first, cannot send it a
 * second time. What is left in the link is what every page already reads: the
 * finished Connection, or the reason the sign-in did not finish.
 */
export function finishReturnedSignIn(): Promise<string | null> {
  const ticket = signedInTicket(window.location.search);
  /* UNIT_BOUNDARY_DESCRIPTION: the ticket leaves the link at once, so a
   * caller that arrives after that joins the attempt already in flight rather
   * than starting none. */
  if (ticket === null) return last ?? Promise.resolve(null);
  const started = attempts.get(ticket);
  if (started) return started;

  /* UNIT_BOUNDARY_DESCRIPTION: while the request is in flight the link says
   * nothing about the outcome, so no view announces a success the server has
   * not confirmed yet. */
  const params = new URLSearchParams(window.location.search);
  params.delete("ticket");
  params.delete("oauth");
  params.delete("connection");
  replaceSearch(params.toString());

  const attempt = api.connections.finishOAuth
    .mutate({ ticket })
    .then(
      async ({ connectionId }) => {
        const done = new URLSearchParams(window.location.search);
        done.set("oauth", "success");
        done.set("connection", connectionId);
        replaceSearch(done.toString());
        await queryClient.invalidateQueries({
          queryKey: trpc.connections.list.queryKey(),
        });
        emitToast({ kind: "success", message: "Connection authorized." });
        return connectionId;
      },
      (err: unknown) => {
        const message =
          err instanceof Error ? err.message : "The sign-in did not finish.";
        const failed = new URLSearchParams(window.location.search);
        failed.set("oauth", "error");
        failed.set("message", message);
        replaceSearch(failed.toString());
        emitToast({ kind: "error", message });
        return null;
      },
    )
    .finally(() => {
      attempts.delete(ticket);
      if (last === attempt) last = null;
    });
  attempts.set(ticket, attempt);
  last = attempt;
  return attempt;
}
