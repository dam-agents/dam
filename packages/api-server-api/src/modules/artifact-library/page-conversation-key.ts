import type { z } from "zod";

import { artifactPromptConversationSchema } from "./prompt.js";

const KEY_PREFIX = "page-conversation:";
const ARTIFACT_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

export const pageConversationNameSchema =
  artifactPromptConversationSchema.brand<"PageConversationName">();

export type PageConversationName = z.infer<typeof pageConversationNameSchema>;

export interface PageConversationKeyParts {
  artifactId: string;
  name: PageConversationName;
  ownerSub: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the key of a Page Conversation names the page,
 * the conversation and the owner, so the platform, not page code, picks the
 * Session. The api-server builds it and finds the Session by it; the runtime
 * reads the page back from it for the block it gives the agent. Its prefix is
 * its own, so it never spells a key of the Session a page's prompt opens. The
 * page's id holds no colon, nor does the name, which only a parsed
 * `pageConversationNameSchema` gives, and the sub comes last, so no name a
 * page chooses can spell the key of another page or another person (a sub
 * may hold colons).
 */
export function pageConversationKey(
  artifactId: string,
  name: PageConversationName,
  ownerSub: string,
): string {
  return `${KEY_PREFIX}${artifactId}:${name}:${ownerSub}`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the page, the conversation and the owner read
 * back from a Session's key, or null for a key that `pageConversationKey`
 * cannot have made. A Session's key is what a client sent when it opened the
 * Session, so every part is checked again here.
 */
export function parsePageConversationKey(
  key: string,
): PageConversationKeyParts | null {
  if (!key.startsWith(KEY_PREFIX)) return null;
  const rest = key.slice(KEY_PREFIX.length);
  const first = rest.indexOf(":");
  const second = rest.indexOf(":", first + 1);
  if (first === -1 || second === -1) return null;
  const artifactId = rest.slice(0, first);
  const name = pageConversationNameSchema.safeParse(
    rest.slice(first + 1, second),
  );
  const ownerSub = rest.slice(second + 1);
  if (!ARTIFACT_ID_PATTERN.test(artifactId) || !name.success || !ownerSub)
    return null;
  return { artifactId, name: name.data, ownerSub };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the conversation's name in a key of this page
 * and this owner, so a page lists only its own conversations; any other key
 * reads as null.
 */
export function conversationNameOf(
  key: string,
  artifactId: string,
  ownerSub: string,
): PageConversationName | null {
  const parts = parsePageConversationKey(key);
  return parts?.artifactId === artifactId && parts.ownerSub === ownerSub
    ? parts.name
    : null;
}
