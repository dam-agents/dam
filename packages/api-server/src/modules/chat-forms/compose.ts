import type { Db } from "db";
import type {
  ChatFormPreferences,
  ChatFormPreferencesService,
} from "api-server-api/chat-forms";

import { createChatFormPreferencesRepository } from "./infrastructure/preferences-repository.js";
import { createChatFormPreferencesService } from "./services/preferences-service.js";

export function composeChatFormPreferencesForOwner(opts: {
  db: Db;
  ownerSub: string;
  isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
}): ChatFormPreferencesService {
  return createChatFormPreferencesService({
    repo: createChatFormPreferencesRepository(opts.db),
    ownerSub: opts.ownerSub,
    isAgentOwnedBy: opts.isAgentOwnedBy,
  });
}

export function createChatFormPreferencesReader(
  db: Db,
): (agentId: string) => Promise<ChatFormPreferences | null> {
  const repo = createChatFormPreferencesRepository(db);
  return async (agentId) => {
    const preferences = await repo.get(agentId);
    return preferences.forms === "off" ? null : preferences;
  };
}
