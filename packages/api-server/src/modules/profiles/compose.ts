import type { Db, DbTx } from "db";
import type {
  HarnessCatalog,
  OwnerModelCatalogView,
  SessionPair,
} from "api-server-api";
import type { SubPseudonymizer } from "../../core/sub-pseudonymizer.js";
import { createProfilesRepository } from "./infrastructure/profiles-repository.js";
import {
  bindNewAgentDefault,
  createProfilesService,
  newAgentDefault,
  profileResolver,
  restrictedAgentDefault,
  type RestrictedProfileFit,
} from "./services/profiles-service.js";

export function composeProfileResolver(db: Db, pseudo: SubPseudonymizer) {
  return profileResolver(createProfilesRepository(db, pseudo));
}

/* UNIT_BOUNDARY_DESCRIPTION: the same resolver over one transaction's connection, for a read that holds the agent's row and must not take a second connection (D193B). */
export function composeProfileResolverOn(pseudo: SubPseudonymizer) {
  return (executor: Db | DbTx) =>
    profileResolver(createProfilesRepository(executor as Db, pseudo));
}

export function composeProfilesForOwner(deps: {
  db: Db;
  subPseudonymizer: SubPseudonymizer;
  owner: string;
  agentBinding: readonly string[] | "*";
  catalog: Pick<HarnessCatalog, "default" | "harnesses">;
  sharedCurveBender: boolean;
  reconcileConnections?: () => Promise<void>;
  inHouseCatalog: () => Promise<OwnerModelCatalogView>;
  republish: (agentId: string) => Promise<string | null>;
  settingsProblem: (pair: SessionPair) => Promise<string | null>;
  restrictedFit?: (agentId: string) => Promise<RestrictedProfileFit | null>;
}) {
  const repo = createProfilesRepository(deps.db, deps.subPseudonymizer);
  const owner = {
    repo,
    owner: deps.owner,
    catalog: deps.catalog,
    sharedCurveBender: deps.sharedCurveBender,
  };
  const resolveProfile = profileResolver(repo);
  return {
    profiles: createProfilesService({
      ...owner,
      agentBinding: deps.agentBinding,
      resolve: resolveProfile,
      republish: deps.republish,
      settingsProblem: deps.settingsProblem,
      ...(deps.restrictedFit && { restrictedFit: deps.restrictedFit }),
    }),
    resolveProfile,
    /* UNIT_BOUNDARY_DESCRIPTION: what a new Agent of this owner starts on; `restricted` asks for a Restricted Agent's, on the harness its create settled, or null while it settled none. */
    newAgentDefault: async (restricted?: { harness: string | null }) => {
      const reads = {
        ...owner,
        reconcileConnections: deps.reconcileConnections,
      };
      const chosen = restricted
        ? await restrictedAgentDefault(
            { ...reads, inHouseCatalog: deps.inHouseCatalog },
            restricted.harness,
          )
        : await newAgentDefault(reads);
      return (
        chosen && {
          name: chosen.profile?.name ?? null,
          model: chosen.pair.model,
          harness: chosen.pair.harness,
          connectionId: chosen.connectionId,
          bind: (agentId: string) =>
            bindNewAgentDefault(owner, agentId, chosen),
        }
      );
    },
  };
}
