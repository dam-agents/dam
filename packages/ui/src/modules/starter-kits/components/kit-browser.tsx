import { Close, Search } from "@carbon/icons-react";
import type { StarterKitView } from "api-server-api";
import type { ReactNode } from "react";
import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs } from "@/components/ui/tabs";

import {
  KIT_SOURCES,
  type KitSource,
  kitSource,
  kitSourceLabel,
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

export function KitFilterBar({
  query,
  onQueryChange,
  action,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  action?: ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="mb-4 flex gap-3">
      <div className="relative min-w-0 flex-1">
        <Search
          size={16}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search starter kits…"
          aria-label="Search starter kits"
          className="pl-9 pr-9"
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Clear search"
            tooltip="Clear search"
            onClick={() => {
              onQueryChange("");
              inputRef.current?.focus();
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
          >
            <Close size={16} />
          </Button>
        )}
      </div>
      {action}
    </div>
  );
}

export function KitSourceTabs({
  value,
  onValueChange,
  counts,
  panelId,
}: {
  value: KitSource;
  onValueChange: (source: KitSource) => void;
  counts: Record<KitSource, number>;
  panelId: (source: KitSource) => string;
}) {
  const tabs = KIT_SOURCES.map((source) => ({
    value: source,
    panelId: panelId(source),
    testId: `kit-source-tab-${source}`,
    label: (
      <span className="flex items-baseline gap-1.5">
        {kitSourceLabel(source)}
        <span className="font-normal text-placeholder">{counts[source]}</span>
      </span>
    ),
  }));
  return (
    <Tabs
      tabs={tabs}
      value={value}
      onValueChange={onValueChange}
      variant="underline"
      ariaLabel="Starter kits by publisher"
    />
  );
}
