import type { StarterKitView } from "api-server-api";
import { useMemo, useState } from "react";

import {
  type KitSource,
  kitSource,
  matchesSearch,
} from "../lib/catalog-cards.js";

export function useKitFilter(kits: readonly StarterKitView[]) {
  const [query, setQuery] = useState("");

  const matched = useMemo(() => {
    const bySource: Record<KitSource, StarterKitView[]> = {
      team: [],
      community: [],
    };
    for (const kit of kits) {
      if (matchesSearch(kit, query)) bySource[kitSource(kit)].push(kit);
    }
    return bySource;
  }, [kits, query]);

  return { query, setQuery, matched };
}
