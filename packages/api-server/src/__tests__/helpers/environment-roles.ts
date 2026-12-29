import { accountOfUser } from "api-server-api";
import type { MembersRepository } from "../../modules/environments/infrastructure/members-repository.js";
import {
  createEnvironmentResources,
  type EnvironmentResourceOf,
} from "../../modules/environments/services/environment-resource.js";

type Lists = Pick<
  MembersRepository,
  "ofAgent" | "ofEnvironment" | "agentsOfAgent" | "agentsOfEnvironment"
>;

/* UNIT_BOUNDARY_DESCRIPTION: an Environment as the gate reads it, over one owner's Agents, each with the given Editor List, and the given share lists, each empty unless named; read by the server's own reader, so the real access decision answers. */
export function environmentResourceFor(
  owner: string,
  opts: {
    editors?: readonly string[];
    members?: Partial<Lists>;
    restricted?: boolean;
  } = {},
): EnvironmentResourceOf {
  const none = async () => [];
  return createEnvironmentResources({
    agentResource: async (agentId) => ({
      kind: "agent",
      id: agentId,
      account: { kind: "account", id: accountOfUser(owner), owner },
      parent: null,
      editors: opts.editors ?? [],
      actsAsOwner: false,
      restricted: opts.restricted ?? false,
    }),
    members: {
      ofAgent: none,
      ofEnvironment: none,
      agentsOfAgent: none,
      agentsOfEnvironment: none,
      ...opts.members,
    },
  });
}
