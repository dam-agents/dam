import type { StarterKitView } from "api-server-api";
import type { ReactNode } from "react";
import { match } from "ts-pattern";

import { Button } from "@/components/ui/button";
import { labelVariants } from "@/components/ui/label";

import {
  CATEGORY_LABEL,
  kitsByCategory,
  type KitSource,
  kitSourceLabel,
} from "../lib/catalog-cards.js";

export function KitCategoryGroups({
  kits,
  renderKit,
}: {
  kits: readonly StarterKitView[];
  renderKit: (kit: StarterKitView) => ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      {kitsByCategory(kits).map(({ category, kits: group }) => (
        <section key={category} className="flex flex-col gap-4 pt-6">
          <div className="flex items-center gap-2">
            <h3 className={labelVariants()}>{CATEGORY_LABEL[category]}</h3>
            <span className="text-2xs text-placeholder">{group.length}</span>
            <span aria-hidden className="h-px flex-1 bg-border" />
          </div>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {group.map(renderKit)}
          </div>
        </section>
      ))}
    </div>
  );
}

const otherSource = (source: KitSource): KitSource =>
  match(source)
    .with("team", (): KitSource => "community")
    .with("community", (): KitSource => "team")
    .exhaustive();

const sourceInSentence = (source: KitSource): string =>
  match(source)
    .with("team", () => kitSourceLabel("team"))
    .with("community", () => "community")
    .exhaustive();

export function KitCatalogEmpty({
  source,
  query,
  counts,
  onSeeOther,
}: {
  source: KitSource;
  query: string;
  counts: Record<KitSource, number>;
  onSeeOther: (source: KitSource) => void;
}) {
  const q = query.trim();
  const other = otherSource(source);
  const otherCount = counts[other];
  return (
    <div className="flex flex-col items-center gap-2 py-20 text-center">
      {match({ searching: q.length > 0, elsewhere: otherCount > 0 })
        .with({ searching: false }, () => (
          <>
            <EmptyTitle>No {sourceInSentence(source)} kits yet</EmptyTitle>
            {source === "community" && (
              <p className="text-sm text-muted-foreground">
                Kits other users publish show up here.
              </p>
            )}
          </>
        ))
        .with({ searching: true, elsewhere: true }, () => (
          <>
            <EmptyTitle>
              No {sourceInSentence(source)} kits match &quot;{q}&quot;
            </EmptyTitle>
            <Button variant="outline" onClick={() => onSeeOther(other)}>
              See {otherCount} in {kitSourceLabel(other)}
            </Button>
          </>
        ))
        .with({ searching: true, elsewhere: false }, () => (
          <EmptyTitle>No starter kits match &quot;{q}&quot;</EmptyTitle>
        ))
        .exhaustive()}
    </div>
  );
}

function EmptyTitle({ children }: { children: ReactNode }) {
  return <p className="text-base font-semibold text-foreground">{children}</p>;
}
