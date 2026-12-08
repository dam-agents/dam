import crypto from "node:crypto";

import type { TtlStore } from "../../../core/ttl-store.js";
import {
  isRelayTokenShape,
  isRenderTokenShape,
  relayGrantCovers,
  relayGrantFor,
  renderGrantCovers,
  type RelayCaller,
  type RelayGrant,
  type RenderGrant,
} from "../domain/share-grant.js";

export interface GrantTokenService<Caller> {
  mint(caller: Caller): Promise<string>;
  verify(token: string | undefined, caller: Caller): Promise<boolean>;
}

export type RelayTokenService = GrantTokenService<RelayCaller>;
export type RenderTokenService = GrantTokenService<RenderGrant>;

export function createGrantTokenService<Caller, Grant>(deps: {
  grants: TtlStore<Grant>;
  isShape: (token: string) => boolean;
  toGrant: (caller: Caller) => Grant;
  covers: (grant: Grant, caller: Caller) => boolean;
}): GrantTokenService<Caller> {
  const { grants, isShape, toGrant, covers } = deps;
  return {
    async mint(caller) {
      const token = crypto.randomBytes(32).toString("base64url");
      await grants.set(token, toGrant(caller));
      return token;
    },

    async verify(token, caller) {
      if (token === undefined || !isShape(token)) return false;
      const grant = await grants.peek(token);
      return grant !== null && covers(grant, caller);
    },
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the relay token proves that a call to the share
 * host's relay routes comes from the share page the viewer opened. The share
 * cookie cannot prove it: the browser sends that cookie with a call any page
 * on the same site forges. The share page gets one token when it renders,
 * bound to the artifact, its version, the viewer and their share sign-in, and
 * only that page holds it. A call whose token was minted for another viewer,
 * another sign-in or an older version is refused.
 */
export function createRelayTokenService(deps: {
  grants: TtlStore<RelayGrant>;
}): RelayTokenService {
  return createGrantTokenService({
    grants: deps.grants,
    isShape: isRelayTokenShape,
    toGrant: relayGrantFor,
    covers: relayGrantCovers,
  });
}

export function createRenderTokenService(deps: {
  grants: TtlStore<RenderGrant>;
}): RenderTokenService {
  return createGrantTokenService({
    grants: deps.grants,
    isShape: isRenderTokenShape,
    toGrant: (caller) => caller,
    covers: renderGrantCovers,
  });
}
