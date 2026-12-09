import type { FeaturedKitAddress } from "api-server-api";
import { z } from "zod/v4";

import { getLogger } from "../../../core/logger.js";

export function parseFeaturedKits(
  raw: string | undefined,
  catalogs: readonly string[],
): FeaturedKitAddress[] {
  if (!raw || raw.trim() === "") return [];
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `STARTER_KITS_FEATURED is not valid JSON: ${(err as Error).message}`,
    );
  }
  const parsed = z.array(z.string()).safeParse(json);
  if (!parsed.success)
    throw new Error(
      "STARTER_KITS_FEATURED is invalid: it must be a list of <catalog>/<kit> addresses",
    );
  const addresses = parsed.data.map(toAddress);
  const known = new Set(catalogs);
  const unknown = addresses.filter((a) => !known.has(a.catalog));
  if (unknown.length > 0)
    getLogger().warn(
      { entries: unknown.map((a) => `${a.catalog}/${a.id}`) },
      "starter kits: a featured kit names a catalog this install does not have; it is not featured",
    );
  return addresses.filter((a) => known.has(a.catalog));
}

function toAddress(entry: string): FeaturedKitAddress {
  const [catalog, id, ...rest] = entry.split("/");
  if (!catalog || !id || rest.length > 0)
    throw new Error(
      `STARTER_KITS_FEATURED entry "${entry}" is not a <catalog>/<kit> address`,
    );
  return { catalog, id };
}
