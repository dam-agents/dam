import type { z } from "zod";
import type {
  senderSchema,
  sessionNoticeSchema,
  sessionModeSchema,
  sessionPurposeSchema,
  sessionSchema,
  sessionTypeSchema,
  sessionHistoryInputSchema,
  sessionHistorySchema,
  sessionCategorySchema,
  sessionChannelTypeSchema,
  sessionDirectoryEntrySchema,
  sessionListCursorSchema,
  sessionListInputSchema,
  setSessionTitleInputSchema,
} from "./schemas.js";

export type SessionMode = z.infer<typeof sessionModeSchema>;
export type SessionType = z.infer<typeof sessionTypeSchema>;
export type SessionPurpose = z.infer<typeof sessionPurposeSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type Sender = z.infer<typeof senderSchema>;
export type SessionNotice = z.infer<typeof sessionNoticeSchema>;
export type SessionCategory = z.infer<typeof sessionCategorySchema>;
export type SessionChannelType = z.infer<typeof sessionChannelTypeSchema>;
export type SessionListCursor = z.infer<typeof sessionListCursorSchema>;
export type SessionListQuery = NonNullable<
  z.infer<typeof sessionListInputSchema>
>;

export interface SessionPage {
  sessions: Session[];
  nextCursor: SessionListCursor | null;
  // UNIT_BOUNDARY_DESCRIPTION: set when the harness had not answered in time, so sessions only the harness knows may be missing; a reader must not take a session's absence from this page as its removal. A notice follows once the full list is ready.
  incomplete?: true;
}

export type SetSessionTitleInput = z.infer<typeof setSessionTitleInputSchema>;

export type SessionHistoryInput = z.infer<typeof sessionHistoryInputSchema>;
export type SessionHistory = z.infer<typeof sessionHistorySchema>;

export interface SessionsService {
  list(query?: SessionListQuery): Promise<SessionPage>;
  watch(signal?: AbortSignal): AsyncIterable<SessionNotice>;
  history(
    sessionId: string,
    opts?: Pick<SessionHistoryInput, "tail">,
  ): Promise<SessionHistory>;
  setTitle(input: SetSessionTitleInput): Promise<boolean>;
  byRef(ref: string): Promise<string | null>;
}

export type SessionDirectoryEntry = z.infer<typeof sessionDirectoryEntrySchema>;

export const PIN_MODEL_METHOD = "_platform/session/pin_model";
export const NO_MODEL_REASON = "no-model";
/** UNIT_BOUNDARY_DESCRIPTION: the session's model provider could not list its models (a key it rejects, or cannot reach), and the model is not in the provider's last good list, so the runtime refuses the turn with this reason in `data.platform.reason` instead of forwarding it to a harness that would never answer. */
export const PROVIDER_LISTING_FAILED_REASON = "provider-listing-failed";
/** UNIT_BOUNDARY_DESCRIPTION: the harness refused the model the session runs on — gone, invalid, or its provider's key refused — so its queued turns are answered with this reason in `data.platform.reason`. */
export const MODEL_REFUSED_BY_HARNESS_REASON = "model-refused-by-harness";
export const CONFIGURE_SESSION_METHOD = "_platform/session/configure";
