import { isNonNullObject, isRequest, SessionType } from "api-server-api";
import { mayStartPageConversation } from "../../../modules/artifact-library/index.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the id of a `session/new` that asks for a Page
 * Conversation the person signed in on the chat socket may not start, so the
 * relay answers it with an error and the runtime never creates that Session.
 * Null for every other frame, which the relay passes on. The relay alone knows
 * who is signed in, and the runtime keeps a Session's type and key as they
 * were created, so this is the one place to check them.
 */
export function refusedPageConversationStart(
  frame: unknown,
  starterSub: string,
  agentOwner: string | null,
): { id: string | number | null } | null {
  if (!isRequest(frame) || frame.method !== "session/new") return null;
  const params = isNonNullObject(frame.params) ? frame.params : {};
  const meta = isNonNullObject(params._meta) ? params._meta : {};
  const platform = isNonNullObject(meta.platform) ? meta.platform : {};
  if (platform.type !== SessionType.PageConversation) return null;
  const allowed =
    agentOwner !== null &&
    mayStartPageConversation(platform.threadTs, starterSub, agentOwner);
  return allowed ? null : { id: frame.id };
}
