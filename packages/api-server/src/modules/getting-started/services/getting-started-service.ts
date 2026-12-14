import type { GettingStartedService } from "api-server-api";

import { everyUnlock, toProgress, type Checklist } from "../domain/unlocks.js";
import type { GettingStartedRepository } from "../infrastructure/getting-started-repository.js";

export type OwnedAgentIds = (owner: string) => Promise<readonly string[]>;

export type ReadOrEnroll = (
  owner: string,
  newAgentId?: string,
) => Promise<Checklist | null>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The first time the platform meets a user here, it
 * decides once whether the checklist applies to them. A user who already owns
 * an Agent used the product before the checklist existed, so they get every
 * avatar at once and no checklist. The Agent whose create triggered the visit
 * does not count, because creating it is the checklist's first task.
 */
export function createReadOrEnroll(deps: {
  repo: GettingStartedRepository;
  ownedAgentIds: OwnedAgentIds;
}): ReadOrEnroll {
  return async (owner, newAgentId) => {
    const existing = await deps.repo.find(owner);
    if (existing) return existing;
    const owned = await deps.ownedAgentIds(owner);
    const existingUser = owned.some((id) => id !== newAgentId);
    await deps.repo.enroll(owner, existingUser ? everyUnlock() : []);
    return deps.repo.find(owner);
  };
}

export function createGettingStartedService(deps: {
  repo: GettingStartedRepository;
  readOrEnroll: ReadOrEnroll;
  owner: string;
}): GettingStartedService {
  const empty = { dismissedAt: null, unlocks: [] };

  async function progress() {
    const checklist = await deps.readOrEnroll(deps.owner);
    return toProgress(checklist ?? empty);
  }

  return {
    progress,
    async markUnlockSeen(task) {
      await deps.repo.markSeen(deps.owner, task);
      return progress();
    },
    async markAvatarPicked(character) {
      await deps.repo.markPicked(deps.owner, character);
      return progress();
    },
    async setDismissed(dismissed) {
      await deps.readOrEnroll(deps.owner);
      await deps.repo.setDismissed(deps.owner, dismissed);
      const checklist = await deps.repo.find(deps.owner);
      return toProgress(checklist ?? empty);
    },
  };
}
