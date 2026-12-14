import { match } from "ts-pattern";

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
  known: ReadonlySet<string>;
  floor: number | null;
}

export type MoreLoad = "current" | "waiting" | "failed";

export interface MoreRead {
  listedAt: number;
  failedAt: number;
  asleep: boolean;
  answerable: boolean;
  fetching: boolean;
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
  return match(channelTypeOfSession(session))
    .with("chat", () => null)
    .with("schedule", () => "scheduled")
    .with("slack", "telegram", "terminal", (type) => CHANNEL_TYPE_LABELS[type])
    .exhaustive();
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the "more" list shows the Agent's own
 * session list as it is now. Only a list read after the list opened counts,
 * so rows cached from an earlier opening wait, as the record's rows do. A
 * cached list counts too when the Agent answers and no read runs, since then
 * no newer read comes. The list has failed when the Agent sleeps and no wake
 * runs, or when a read failed after the list opened.
 */
export function moreLoad(read: MoreRead, openedAt: number): MoreLoad {
  if (read.listedAt >= openedAt) return "current";
  if (read.asleep || read.failedAt >= openedAt) return "failed";
  if (read.listedAt > 0 && read.answerable && !read.fetching) return "current";
  return "waiting";
}

const idsOf = (list: readonly MoreEntry[]) =>
  list.map((entry) => entry.session.sessionId);

/**
 * UNIT_BOUNDARY_DESCRIPTION: the order of the "more" list when it opens: the
 * working Sessions, then the rest by newest activity. `known` holds every
 * Session loaded at that moment, also the ones the group shows. `floor` is
 * the oldest activity among them. The runtime pages the list by activity, so
 * a later page brings only Sessions at or below the floor, and a Session
 * above it that the snapshot does not know arrived after the snapshot.
 */
export function takeMoreSnapshot(
  entries: readonly MoreEntry[],
  loaded: readonly SessionView[],
  source: MoreSource,
): MoreSnapshot {
  const times = loaded.map(activityTime).filter((t) => !Number.isNaN(t));
  return {
    source,
    running: idsOf(byActivity(entries.filter((entry) => entry.working))),
    earlier: idsOf(byActivity(entries.filter((entry) => !entry.working))),
    known: new Set(loaded.map((session) => session.sessionId)),
    floor: times.length > 0 ? Math.min(...times) : null,
  };
}

const placedIn = (snapshot: MoreSnapshot) =>
  new Set([...snapshot.running, ...snapshot.earlier]);

const arrivedAfter = (snapshot: MoreSnapshot, entry: MoreEntry) =>
  !snapshot.known.has(entry.session.sessionId) &&
  (snapshot.floor === null || activityTime(entry.session) > snapshot.floor);

/**
 * UNIT_BOUNDARY_DESCRIPTION: the snapshot with the rows that joined the list
 * since it was taken placed at the end of Earlier, newest first: the rows a
 * later page brought, and the rows the snapshot knew but did not place, such
 * as a Session the group showed as pinned until it was unpinned. Once placed,
 * a row keeps its place, so new activity on it later moves nothing. Only a
 * Session that arrived after the snapshot stays out, to wait behind "N new".
 * It returns the same snapshot when no row joined.
 */
export function placeJoinedRows(
  snapshot: MoreSnapshot,
  entries: readonly MoreEntry[],
): MoreSnapshot {
  const placed = placedIn(snapshot);
  const joined = entries.filter(
    (entry) =>
      !placed.has(entry.session.sessionId) && !arrivedAfter(snapshot, entry),
  );
  if (joined.length === 0) return snapshot;
  return {
    ...snapshot,
    earlier: [...snapshot.earlier, ...idsOf(byActivity(joined))],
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
 * its snapshot, so a change of state moves no row. The rows that joined since
 * the snapshot come at the end of Earlier, as `placeJoinedRows` places them.
 * A Session that arrived after the snapshot is only counted, as new. The runs
 * of one schedule fold into one item at the place of the newest run.
 */
export function moreSections(
  entries: readonly MoreEntry[],
  snapshot: MoreSnapshot,
): MoreSections {
  const placed = placeJoinedRows(snapshot, entries);
  const byId = new Map(
    entries.map((entry) => [entry.session.sessionId, entry]),
  );
  const pick = (ids: readonly string[]) =>
    ids.flatMap((id) => byId.get(id) ?? []);
  const earlier = pick(placed.earlier);
  const shown = placedIn(placed);
  return {
    running: pick(placed.running),
    earlier: foldRuns(earlier),
    earlierCount: earlier.length,
    fresh: entries.filter((entry) => !shown.has(entry.session.sessionId))
      .length,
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
