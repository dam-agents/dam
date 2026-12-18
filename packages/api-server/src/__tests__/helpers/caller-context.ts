import {
  accountableUser,
  type ApiContext,
  type Authenticated,
  type Permission,
  type RequestAccess,
} from "api-server-api";
import type { MiddlewareHandler } from "hono";
import { callerOfKey } from "../../apps/api-server/access/authenticated.js";
import { httpEnforcement } from "../../apps/api-server/access/http-enforce.js";
import type { VerifiedPrincipal } from "../../apps/api-server/admission/auth.js";
import type { AccessChanges } from "../../apps/api-server/agent-proxies/access-changes.js";
import {
  createEnforcement,
  type Enforcement,
} from "../../apps/api-server/access/enforcement.js";
import {
  createResourceResolver,
  type RecordOwners,
} from "../../apps/api-server/access/resources.js";
import type { ApiVariables } from "../../core/http-context.js";
import { agentResource } from "../../modules/agents/domain/agent-resource.js";

/* UNIT_BOUNDARY_DESCRIPTION: a person signed in, as authentication proves one. */
export function signedIn(
  id = "owner-1",
  options: { email?: string; operator?: boolean } = {},
): Authenticated {
  return {
    principal: {
      kind: "user",
      id,
      verifiedEmail: options.email ?? null,
      operator: options.operator ?? false,
    },
    credential: { kind: "session" },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the caller a person's own key proves, through the translation authentication uses: that person, with the key's one list of permissions. */
export function userKeyCaller(
  scopes: readonly Permission[],
  ownerSub = "owner-1",
): Authenticated {
  return callerOfKey({
    id: "key-1",
    ownerSub,
    holder: { kind: "user", scopes },
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the caller a key made for an Agent proves: that Agent, inside its owner's account, with the key's list on itself and its list on its sub-agents. */
export function agentKeyCaller(
  agentId: string,
  itself: readonly Permission[],
  options: { subAgents?: readonly Permission[]; ownerSub?: string } = {},
): Authenticated {
  return callerOfKey({
    id: "key-1",
    ownerSub: options.ownerSub ?? "owner-1",
    holder: {
      kind: "agent",
      agentId,
      scopes: { itself, subAgents: options.subAgents ?? [] },
    },
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the stored relationships a test's world holds: who owns each Agent (every Agent is the caller's own unless said otherwise; null for one that does not exist), each Agent's Editor List, and the records that name an Agent. */
export interface AccessWorld {
  ownerOf?: (agentId: string) => string | null;
  editors?: Record<string, readonly string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agents that hold the platform Connection as their owner. */
  actingAsOwner?: readonly string[];
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of each sub-agent, by the sub-agent's id. */
  parents?: Record<string, string>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agents that carry the restricted mark, which the world then also lists as the account's Agents. */
  restricted?: readonly string[];
  records?: Partial<Omit<RecordOwners, "agent">>;
}

/* UNIT_BOUNDARY_DESCRIPTION: an access change watch that never reports a change, for a socket test that does not change who may reach the Agent. */
export const noAccessChanges: AccessChanges = {
  watch: () => () => {},
  close: () => {},
};

/* UNIT_BOUNDARY_DESCRIPTION: the real enforcement point over the stored relationships of `world`, as the server builds it, for tests of a router, a relay or an HTTP route. `answering` is whose account every Agent is in unless `world.ownerOf` says otherwise. */
export function worldEnforcement(
  answering: string,
  world: AccessWorld = {},
): Enforcement {
  const agent = async (agentId: string) => {
    const owner = world.ownerOf ? world.ownerOf(agentId) : answering;
    if (owner === null) return null;
    const parentId = world.parents?.[agentId];
    const sharing = (id: string) => ({
      editors: world.editors?.[id] ?? [],
      actsAsOwner: world.actingAsOwner?.includes(id) ?? false,
    });
    return agentResource(
      {
        id: agentId,
        owner,
        restricted: world.restricted?.includes(agentId) ?? false,
      },
      sharing(agentId),
      parentId === undefined
        ? null
        : {
            id: parentId,
            owner:
              (world.ownerOf ? world.ownerOf(parentId) : answering) ??
              undefined,
            ...sharing(parentId),
          },
    );
  };
  const subAgentsOf = async (agentId: string) =>
    Object.entries(world.parents ?? {})
      .filter(([, parent]) => parent === agentId)
      .map(([child]) => child);
  const none = async () => null;
  return createEnforcement({
    agentResource: agent,
    subAgentsOf,
    agentsOfAccount: async () =>
      (world.restricted ?? []).map((id) => ({ id, restricted: true })),
    resourcesOf: createResourceResolver({
      agent,
      schedule: world.records?.schedule ?? none,
      egressRule: world.records?.egressRule ?? none,
      environment: world.records?.environment ?? none,
      approval: world.records?.approval ?? none,
      artifact: world.records?.artifact ?? none,
    }),
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A fake ApiContext for router tests that keeps
 * the real decision: each procedure's declaration goes through the real
 * enforcement point, over the stored relationships of `world`, and the
 * procedure runs on the given services with the access it was allowed, or is
 * refused as it would be in the server.
 */
export function callerContext(
  services: object,
  caller: Authenticated = signedIn(),
  world: AccessWorld = {},
): ApiContext {
  const { decide } = worldEnforcement(accountableUser(caller.principal), world);
  const decided = (access: RequestAccess): ApiContext =>
    ({ ...services, caller, access, enforce }) as unknown as ApiContext;
  const enforce: ApiContext["enforce"] = async (permission, target, call) =>
    decided(await decide(caller, permission, target, call));
  return { ...services, caller, enforce } as unknown as ApiContext;
}

/* UNIT_BOUNDARY_DESCRIPTION: what authentication answers for a caller it proved, as a relay, a proxy or a route reads it: the caller and the client it came through. */
export function verified(
  caller: Authenticated,
  azp = "platform-ui",
): VerifiedPrincipal {
  return { caller, azp, roles: [] };
}

/* UNIT_BOUNDARY_DESCRIPTION: what the server's sign-in middleware leaves on an HTTP request once it proved the caller, with the real HTTP enforcement point over the stored relationships of `world`: a route or a proxy decides on it as it would in the server. */
export function signedInRequest(
  caller: Authenticated = signedIn(),
  world: AccessWorld = {},
  surface = "web",
): MiddlewareHandler<{ Variables: ApiVariables }> {
  const { decide } = worldEnforcement(accountableUser(caller.principal), world);
  const enforcing = httpEnforcement(decide);
  return async (c, next) => {
    c.set("caller", caller);
    c.set("roles", []);
    c.set("surface", surface);
    await enforcing(c, next);
  };
}
