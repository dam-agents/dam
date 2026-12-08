export const ATTENTION_RETENTION_DAYS = 90;

export type AttentionItemKind =
  | "session"
  | "approval"
  | "default-model"
  | "outage-alert"
  | "owner-question"
  | "security-check";

export interface AttentionRecordRow {
  agentId: string;
  sessionId: string;
  ownerSub: string;
  mode: string;
  type: string;
  title: string | null;
  scheduleId: string | null;
  threadTs: string | null;
  harness: string | null;
  createdAt: Date;
  activityAt: Date | null;
  seenAt: Date | null;
  working: boolean;
  failed: boolean;
  promptedAt: Date | null;
  startedBySub?: string | null;
  startedByEmail?: string | null;
}

export interface DismissalRow {
  kind: AttentionItemKind;
  itemId: string;
  dismissedAt: Date;
}

function sameTime(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a freshly captured record says anything the
 * stored one does not. Capture runs on every pod notice, most of which concern a
 * session this one did not change, so the writer compares before it writes and
 * skips the unchanged — no row touched, no event emitted, no hint fanned out.
 * Capture time is excluded deliberately: it moves on every read and would make
 * every comparison differ.
 */
export function sameRecord(
  stored: AttentionRecordRow,
  next: AttentionRecordRow,
): boolean {
  return (
    stored.ownerSub === next.ownerSub &&
    stored.mode === next.mode &&
    stored.type === next.type &&
    stored.title === next.title &&
    stored.scheduleId === next.scheduleId &&
    stored.threadTs === next.threadTs &&
    stored.harness === next.harness &&
    stored.working === next.working &&
    stored.failed === next.failed &&
    sameTime(stored.promptedAt, next.promptedAt) &&
    (stored.startedBySub ?? null) === (next.startedBySub ?? null) &&
    (stored.startedByEmail ?? null) === (next.startedByEmail ?? null) &&
    sameTime(stored.createdAt, next.createdAt) &&
    sameTime(stored.activityAt, next.activityAt) &&
    sameTime(stored.seenAt, next.seenAt)
  );
}
