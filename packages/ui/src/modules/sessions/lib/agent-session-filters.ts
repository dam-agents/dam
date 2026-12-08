import { useSyncExternalStore } from "react";

import {
  browserStorage,
  type KeyValueStore,
  safeGetItem,
  safeSetItem,
} from "../../../lib/safe-storage.js";
import {
  type ActivityFilters,
  CHANNEL_TYPES,
  isFiltered,
  parseActivityFilters,
  serializeActivityFilters,
  sessionChannelTypesFor,
  type StateFilter,
} from "../../home/lib/activity-filter.js";
import type { SessionListNarrowing } from "../api/keys.js";
import { keepFirstSessionPages } from "../api/queries.js";

const KEY = "platform-agent-session-filters";
const listeners = new Set<() => void>();
const NO_FILTERS: ReadonlyMap<string, ActivityFilters> = new Map();
let cached: {
  raw: string | null;
  map: ReadonlyMap<string, ActivityFilters>;
  json: ReadonlyMap<string, string>;
} | null = null;

export function readAgentSessionFilters(
  store: KeyValueStore = browserStorage,
): ReadonlyMap<string, ActivityFilters> {
  const raw = safeGetItem(store, KEY);
  if (cached?.raw === raw) return cached.map;
  let entries: unknown = {};
  try {
    entries = raw ? JSON.parse(raw) : {};
  } catch {}
  const map = new Map<string, ActivityFilters>();
  const kept = new Map<string, string>();
  if (typeof entries === "object" && entries !== null)
    for (const [agentId, value] of Object.entries(entries)) {
      const filters = parseActivityFilters(value);
      if (!isFiltered(filters)) continue;
      const json = JSON.stringify(serializeActivityFilters(filters));
      const previous = cached?.map.get(agentId);
      map.set(
        agentId,
        previous && cached?.json.get(agentId) === json ? previous : filters,
      );
      kept.set(agentId, json);
    }
  cached = { raw, map, json: kept };
  return map;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function setAgentSessionFilter(
  agentId: string,
  filters: ActivityFilters,
  store: KeyValueStore = browserStorage,
): void {
  const current = readAgentSessionFilters(store);
  if (current.has(agentId) && !isFiltered(filters))
    keepFirstSessionPages(agentId);
  const next = Object.fromEntries(
    [...current].map(([id, f]) => [id, serializeActivityFilters(f)]),
  );
  if (isFiltered(filters)) next[agentId] = serializeActivityFilters(filters);
  else delete next[agentId];
  safeSetItem(store, KEY, JSON.stringify(next));
  for (const listener of listeners) listener();
}

export function useAgentSessionFilters(): ReadonlyMap<string, ActivityFilters> {
  return useSyncExternalStore(
    subscribe,
    () => readAgentSessionFilters(),
    () => NO_FILTERS,
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the session filter the viewer set on one Agent's row in the sidebar, kept in this browser only, like pins; undefined while the Agent has none, since a filter reset to the default is removed rather than stored. Other tabs see a change, or storage cleared, through the storage event; an Agent whose filter did not change keeps the same object, so its list does not filter again.
export function useAgentSessionFilter(
  agentId: string,
): ActivityFilters | undefined {
  return useSyncExternalStore(
    subscribe,
    () => readAgentSessionFilters().get(agentId),
    () => undefined,
  );
}

const LIST_STATUS_OF: Record<StateFilter, SessionListNarrowing["status"]> = {
  any: undefined,
  "in-progress": "running",
  unread: "unread",
};

export type SessionListFilter = Partial<ActivityFilters> & { title?: string };

// UNIT_BOUNDARY_DESCRIPTION: the part of an Agent's session filter that its runtime can apply to the session list itself, so each page it sends holds matching Sessions only. A title keeps the Sessions whose title contains it, with no regard to case.
export function sessionListNarrowing(
  filter: SessionListFilter | undefined,
): SessionListNarrowing {
  if (!filter) return {};
  const { channelTypes, state = "any", title } = filter;
  const status = LIST_STATUS_OF[state];
  return {
    ...(channelTypes &&
      channelTypes.size < CHANNEL_TYPES.length && {
        channelTypes: sessionChannelTypesFor(
          CHANNEL_TYPES.filter((type) => channelTypes.has(type)),
        ),
      }),
    ...(status && { status }),
    ...(title && { title }),
  };
}
