import { TRPCError } from "@trpc/server";
import { accountableUser } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import type { LiveApiKeyById } from "../../../modules/api-keys/index.js";
import type { OpenLink } from "../../../modules/machine-links/index.js";
import { callerOfKey } from "../access/authenticated.js";
import type { Decide } from "../access/enforcement.js";

export interface LinkStandingDeps {
  liveKey: LiveApiKeyById;
  decide: Decide;
  ownerMayAct: (sub: string) => Promise<boolean>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a link that is open between two
 * machines may stay open. It is the decision that gave the link's ticket,
 * made again: the key the ticket names, read as authentication reads it now,
 * must still be live and still be the dialing Agent's own; the person who
 * answers for that Agent must still be allowed to act; and the one
 * enforcement point must still allow `terminal:manage` on the target for
 * that Agent with that key. Anything else answers false, a failure to decide
 * included, as a socket through the api-server is closed when its check
 * fails. No rule here is the link's own: whether the person may still act
 * is the question a socket is held to, with its answer while the identity
 * provider cannot be asked.
 */
export function createLinkStanding(
  deps: LinkStandingDeps,
): (link: OpenLink) => Promise<boolean> {
  return async (link) => {
    try {
      const key = await deps.liveKey(link.key);
      if (!key) return false;
      const caller = callerOfKey(key);
      if (caller.principal.kind !== "agent") return false;
      if (caller.principal.id !== link.dialer) return false;
      if (!(await deps.ownerMayAct(accountableUser(caller.principal))))
        return false;
      await deps.decide(
        caller,
        "terminal:manage",
        { on: "agent", agent: { kind: "agent", agentId: link.target } },
        { path: "relay.link", type: "subscription" },
      );
      return true;
    } catch (err) {
      if (!(err instanceof TRPCError))
        getLogger().warn(
          { err, link: link.id },
          "machine_links.recheck_failed",
        );
      return false;
    }
  };
}
