import type { SessionView } from "../../../types.js";
import {
  CHANNEL_TYPE_LABELS,
  channelTypeOfSession,
} from "../../home/lib/activity-filter.js";
import { newestFirst } from "../../sessions/lib/sidebar-session-window.js";
import type { GroupRows, TreeRow } from "./group-rows.js";
import type { RowMark } from "./row-mark.js";

export interface MoreEntry {
  session: SessionView;
  row: TreeRow;
  working: boolean;
}

export type MoreSource = "provisional" | "listed";

export type ShownRows = Pick<GroupRows, "pinned" | "recent">;

export interface MoreSnapshot {
  source: MoreSource;
  running: readonly string[];
  earlier: readonly string[];
  floor: number | null;
}

export type EarlierItem =
  | { kind: "session"; entry: MoreEntry }
  | { kind: "runs"; scheduleId: string; runs: MoreEntry[] };

export interface MoreSections {
  running: MoreEntry[];
  earlier: EarlierItem[];
  earlierCount: number;
  fresh: number;
}

const activityOf = (s: SessionView) => s.updatedAt ?? s.createdAt;
const activityTime = (s: SessionView) => Date.parse(activityOf(s));

const byActivity = (entries: readonly MoreEntry[]) =>
  newestFirst(
    entries,
    (entry) => activityOf(entry.session),
    (entry) => entry.session.sessionId,
  );

export function sessionMark(
  session: SessionView,
  state: { working: boolean; unread: boolean },
): RowMark | null {
  if (session.failed) return "failed";
  if (state.working) return "working";
  if (state.unread) return "unread";
  return null;
}

export function sessionKindLabel(session: SessionView): string | null {
  const type = channelTypeOfSession(session);
  if (type === "chat") return null;
  if (type === "schedule") return "scheduled";
  return CHANNEL_TYPE_LABELS[type];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the order of the "more" list when it opens: the
 * working Sessions, then the rest by newest activity. `floor` is the oldest
 * activity among all the Sessions loaded so far. The runtime pages the list
 * by activity, so a later page brings only Sessions at or below the floor,
 * and a Session above it arrived after the snapshot.
 */
export function takeMoreSnapshot(
  entries: readonly MoreEntry[],
  loaded: readonly SessionView[],
  source: MoreSource,
): MoreSnapshot {
  const ids = (list: readonly MoreEntry[]) =>
    list.map((entry) => entry.session.sessionId);
  const times = loaded.map(activityTime).filter((t) => !Number.isNaN(t));
  return {
    source,
    running: ids(byActivity(entries.filter((entry) => entry.working))),
    earlier: ids(byActivity(entries.filter((entry) => !entry.working))),
    floor: times.length > 0 ? Math.min(...times) : null,
  };
}

function foldRuns(entries: readonly MoreEntry[]): EarlierItem[] {
  const runsOf = new Map<string, MoreEntry[]>();
  for (const entry of entries) {
    const id = entry.session.scheduleId;
    if (!id) continue;
    runsOf.set(id, [...(runsOf.get(id) ?? []), entry]);
  }
  const placed = new Set<string>();
  return entries.flatMap((entry): EarlierItem[] => {
    const id = entry.session.scheduleId;
    const runs = id ? runsOf.get(id) : undefined;
    if (!id || !runs || runs.length < 2) return [{ kind: "session", entry }];
    if (placed.has(id)) return [];
    placed.add(id);
    return [{ kind: "runs", scheduleId: id, runs }];
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the sections of the "more" list, in the order of
 * its snapshot, so a change of state moves no row. A Session the snapshot
 * does not know joins at the end when a later page brought it, and is only
 * counted as new when it arrived after the snapshot. The runs of one
 * schedule fold into one item at the place of the newest run.
 */
export function moreSections(
  entries: readonly MoreEntry[],
  snapshot: MoreSnapshot,
): MoreSections {
  const byId = new Map(
    entries.map((entry) => [entry.session.sessionId, entry]),
  );
  const pick = (ids: readonly string[]) =>
    ids.flatMap((id) => byId.get(id) ?? []);
  const known = new Set([...snapshot.running, ...snapshot.earlier]);
  const unknown = entries.filter(
    (entry) => !known.has(entry.session.sessionId),
  );
  const isFresh = (entry: MoreEntry) =>
    snapshot.floor === null || activityTime(entry.session) > snapshot.floor;
  const older = byActivity(unknown.filter((entry) => !isFresh(entry)));
  const earlier = [...pick(snapshot.earlier), ...older];
  return {
    running: pick(snapshot.running),
    earlier: foldRuns(earlier),
    earlierCount: earlier.length,
    fresh: unknown.filter(isFresh).length,
  };
}

export function titleMatches(session: SessionView, text: string): boolean {
  return (session.title ?? "").toLowerCase().includes(text.toLowerCase());
}

export function searchResults(
  entries: readonly MoreEntry[],
  text: string,
): MoreEntry[] {
  return byActivity(
    entries.filter((entry) => titleMatches(entry.session, text)),
  );
}

export function strongestMark(entries: readonly MoreEntry[]): RowMark | null {
  const marks = new Set(entries.map((entry) => entry.row.mark));
  if (marks.has("failed")) return "failed";
  if (marks.has("working")) return "working";
  if (marks.has("unread")) return "unread";
  return null;
}
