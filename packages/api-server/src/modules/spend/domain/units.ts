import {
  spendUnitOfProvider,
  type SpendAmount,
  type SpendCounts,
  type SpendUnit,
} from "api-server-api";

export type { SpendUnit };

export const UNIT_RANK: readonly SpendUnit[] = [
  "usd",
  "usd_list",
  "bobcoin",
  "free",
];

const SPEND_COUNT_FIELDS = [
  "calls",
  "estimatedCalls",
  "uncachedInputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWrite5mTokens",
  "cacheWrite1hTokens",
  "webSearches",
] as const satisfies readonly (keyof SpendCounts)[];

export function zeroSpendCounts(): SpendCounts {
  return {
    calls: 0,
    estimatedCalls: 0,
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    webSearches: 0,
  };
}

export function addSpendCounts(into: SpendCounts, row: SpendCounts): void {
  for (const field of SPEND_COUNT_FIELDS) into[field] += row[field];
}

export function groupByUnit<Row extends SpendAmount, Entry extends SpendAmount>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
  start: (row: Row) => Entry,
  add: (into: Entry, row: Row) => void,
): Entry[] {
  const groups = new Map<string, Entry>();
  for (const row of rows) {
    const key = `${keyOf(row)}\u0000${row.unit}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = start(row);
      groups.set(key, entry);
    }
    entry.costMicros += row.costMicros;
    add(entry, row);
  }
  return [...groups.values()];
}

export function byUnitThenCost<T extends SpendAmount>(
  label?: (entry: T) => string,
): (a: T, b: T) => number {
  return (a, b) =>
    UNIT_RANK.indexOf(a.unit) - UNIT_RANK.indexOf(b.unit) ||
    b.costMicros - a.costMicros ||
    (label ? label(a).localeCompare(label(b)) : 0);
}

export function unitOf(provider: string): SpendUnit {
  return spendUnitOfProvider(provider) ?? "usd";
}

export function payingProvider(providers: readonly string[]): {
  provider: string;
  ambiguous: boolean;
} {
  const ranked = [...new Set(providers)].sort(
    (a, b) =>
      UNIT_RANK.indexOf(unitOf(a)) - UNIT_RANK.indexOf(unitOf(b)) ||
      a.localeCompare(b),
  );
  return { provider: ranked[0] ?? "", ambiguous: ranked.length > 1 };
}
