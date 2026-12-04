// UNIT_BOUNDARY_DESCRIPTION: puts a caller's ISO time bound inside the range a ClickHouse DateTime64(9) column can hold, where the store parses it instead of throwing. A bound past the end becomes the end, so it admits every record, and one before the start becomes the start, so it admits none. The range sits a day inside DateTime64(9)'s own, so no server time zone moves the parsed bound back out of it.
const MIN_MS = Date.parse("1900-01-02T00:00:00Z");
const MAX_MS = Date.parse("2262-04-10T00:00:00Z");

export const clampToDateTime64 = (iso: string): string => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  if (ms < MIN_MS) return new Date(MIN_MS).toISOString();
  if (ms > MAX_MS) return new Date(MAX_MS).toISOString();
  return iso;
};
