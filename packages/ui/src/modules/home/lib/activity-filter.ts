import {
  SESSION_CHANNEL_TYPES,
  type SessionChannelType,
  sessionChannelTypeOf,
} from "agent-runtime-api";
import type { AttentionItem } from "api-server-api";

// An artifact's button opens its session the way a chat does, so users meet it as a chat: the filter has no type of its own for it.
export type ChannelType = Exclude<SessionChannelType, "artifact">;

export const CHANNEL_TYPES: readonly ChannelType[] =
  SESSION_CHANNEL_TYPES.filter(
    (type): type is ChannelType => type !== "artifact",
  );

export const CHANNEL_TYPE_LABELS: Record<ChannelType, string> = {
  chat: "Chat",
  slack: "Slack",
  telegram: "Telegram",
  schedule: "Schedule",
  terminal: "Terminal",
};

export type StateFilter = "any" | "needs-attention" | "in-progress" | "unread";

export const STATE_FILTERS: readonly StateFilter[] = [
  "any",
  "needs-attention",
  "in-progress",
  "unread",
];

export const STATE_FILTER_LABELS: Record<StateFilter, string> = {
  any: "All",
  "needs-attention": "Needs attention",
  "in-progress": "In progress",
  unread: "Unread",
};

export interface ActivityFilters {
  channelTypes: ReadonlySet<ChannelType>;
  state: StateFilter;
}

export function defaultActivityFilters(): ActivityFilters {
  return { channelTypes: new Set(CHANNEL_TYPES), state: "any" };
}

export function isFiltered(filters: ActivityFilters): boolean {
  return (
    filters.channelTypes.size < CHANNEL_TYPES.length || filters.state !== "any"
  );
}

export function activityFilterSummary(filters: ActivityFilters): string {
  const types = CHANNEL_TYPES.filter((type) => filters.channelTypes.has(type));
  const hidden = CHANNEL_TYPES.filter(
    (type) => !filters.channelTypes.has(type),
  );
  const labels = (list: readonly ChannelType[]) =>
    list.map((type) => CHANNEL_TYPE_LABELS[type]).join(", ");
  const parts = [
    ...(hidden.length > 0
      ? [
          types.length === 0
            ? "No types"
            : types.length <= 2
              ? labels(types)
              : hidden.length <= 2
                ? `All but ${labels(hidden)}`
                : `${types.length} types`,
        ]
      : []),
    ...(filters.state !== "any" ? [STATE_FILTER_LABELS[filters.state]] : []),
  ];
  return parts.join(" · ");
}

export interface StoredActivityFilters {
  hidden: ChannelType[];
  state: StateFilter;
}

export function serializeActivityFilters(
  filters: ActivityFilters,
): StoredActivityFilters {
  return {
    hidden: CHANNEL_TYPES.filter((type) => !filters.channelTypes.has(type)),
    state: filters.state,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: reads a filter saved by serializeActivityFilters, from storage another version of the UI may have written. It names the types the user hid, so a type a later version adds shows until the user hides it; an unknown state is All, and anything that is not a saved filter is the default.
export function parseActivityFilters(raw: unknown): ActivityFilters {
  if (typeof raw !== "object" || raw === null) return defaultActivityFilters();
  const { hidden, state } = raw as Record<string, unknown>;
  if (!Array.isArray(hidden) || typeof state !== "string")
    return defaultActivityFilters();
  return {
    channelTypes: new Set(
      CHANNEL_TYPES.filter((type) => !hidden.includes(type)),
    ),
    state: STATE_FILTERS.find((s) => s === state) ?? "any",
  };
}

export function toggleChannelType(
  filters: ActivityFilters,
  type: ChannelType,
): ActivityFilters {
  const next = new Set(filters.channelTypes);
  if (next.has(type)) next.delete(type);
  else next.add(type);
  return { ...filters, channelTypes: next };
}

export function onlyChannelType(
  filters: ActivityFilters,
  type: ChannelType,
): ActivityFilters {
  return { ...filters, channelTypes: new Set([type]) };
}

export function showAllChannelTypes(filters: ActivityFilters): ActivityFilters {
  return { ...filters, channelTypes: new Set(CHANNEL_TYPES) };
}

export function channelTypeOfSession(
  session: Pick<AttentionItem, "type" | "mode"> & {
    scheduleId?: string | null;
  },
): ChannelType {
  const type = sessionChannelTypeOf(session);
  return type === "artifact" ? "chat" : type;
}

// UNIT_BOUNDARY_DESCRIPTION: the runtime's own channel types for the types a user checked, so the runtime, which files artifact sessions apart, sends them with Chat.
export function sessionChannelTypesFor(
  types: readonly ChannelType[],
): SessionChannelType[] {
  return types.flatMap((type): SessionChannelType[] =>
    type === "chat" ? ["chat", "artifact"] : [type],
  );
}
