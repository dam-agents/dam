import type { MachineLinksService } from "api-server-api";
import type { K8sClient } from "../agents/infrastructure/k8s.js";
import {
  listRunnerEndpoints,
  runnerEndpointOf,
} from "../agents/infrastructure/runner-endpoint.js";
import {
  closeLinks,
  listOpenLinks,
  type OpenLink,
} from "./infrastructure/runner-links.js";
import { createLinkTickets } from "./services/link-tickets.js";
import { createLinkWatch, type LinkWatch } from "./services/link-watch.js";

/* UNIT_BOUNDARY_DESCRIPTION: link tickets for one account's machines, signed for the runner those machines run on. */
export function composeMachineLinksForOwner(deps: {
  k8s: K8sClient;
  owner: string;
}): MachineLinksService {
  return createLinkTickets({
    runner: () => runnerEndpointOf(deps.k8s, deps.owner),
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the watch over every runner's open links, which closes the ones the access decision no longer allows. The decision is handed in, so this module holds no rule of its own about who may reach whom. */
export function composeMachineLinkWatch(deps: {
  k8s: K8sClient;
  stillAllowed: (link: OpenLink) => Promise<boolean>;
  keyRevoked: (onRevoked: () => void) => () => void;
}): LinkWatch {
  return createLinkWatch({
    runners: async () =>
      (await listRunnerEndpoints(deps.k8s)).map(({ endpoint }) => endpoint),
    openLinks: listOpenLinks,
    close: closeLinks,
    stillAllowed: deps.stillAllowed,
    keyRevoked: deps.keyRevoked,
  });
}
