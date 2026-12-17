import { ARTIFACT_REQUEST_MAX_IN_FLIGHT } from "api-server-api";

import {
  type FollowerSnapshot,
  followSession,
  type FollowTarget,
  type SessionFollower,
} from "../../sessions/lib/session-follower.js";
import {
  createSharedConnection,
  type SharedConnection,
} from "../../sessions/lib/shared-connection.js";

export type PageFollow =
  | { ok: true; follower: SessionFollower }
  | { ok: false; reason: "too-many-open" };

export interface PageFollowers {
  follow: (
    target: FollowTarget,
    onChange: (snapshot: FollowerSnapshot) => void,
  ) => PageFollow;
  closeAll: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The followers of one page frame's
 * conversations. They share one connection to the page's agent, which closes
 * with the last of them, and at most as many are open at once as the page may
 * have requests in flight, so a page that opens conversations in a loop holds
 * a bounded number of Sessions watched; one more is refused with
 * `too-many-open`. `operable` says whether the agent may be reached now, so a
 * dropped connection waits for a stopped agent as the chat's does.
 */
export function createPageFollowers(
  opts: { operable?: (agentId: string) => boolean } = {},
): PageFollowers {
  const connections = new Map<string, SharedConnection>();
  const open = new Set<SessionFollower>();

  const connectionTo = (agentId: string): SharedConnection => {
    const known = connections.get(agentId);
    if (known) return known;
    const operable = opts.operable;
    const made = createSharedConnection(agentId, {
      ...(operable && { operable: () => operable(agentId) }),
    });
    connections.set(agentId, made);
    return made;
  };

  return {
    follow: (target, onChange) => {
      if (open.size >= ARTIFACT_REQUEST_MAX_IN_FLIGHT)
        return { ok: false, reason: "too-many-open" };
      const inner = followSession(
        connectionTo(target.agentId),
        target,
        onChange,
      );
      const follower: SessionFollower = {
        ready: inner.ready,
        snapshot: inner.snapshot,
        send: inner.send,
        stop: inner.stop,
        loadOlder: inner.loadOlder,
        close: () => {
          open.delete(follower);
          inner.close();
        },
      };
      open.add(follower);
      return { ok: true, follower };
    },
    closeAll: () => {
      for (const follower of [...open]) follower.close();
    },
  };
}
