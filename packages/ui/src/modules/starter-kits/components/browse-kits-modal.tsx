import type { StarterKitView } from "api-server-api";
import { useId, useMemo, useRef, useState } from "react";

import { DialogBody, DialogHeader, Modal } from "@/components/modal";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";

import { ListSkeleton } from "../../../components/list-skeleton.js";
import { useStore } from "../../../store.js";
import { useConnectionTemplates } from "../../connections/api/queries.js";
import { useFeaturedKits, useStarterKits } from "../api/queries.js";
import { useKitFilter } from "../hooks/use-kit-filter.js";
import type { KitSource } from "../lib/catalog-cards.js";
import { FeaturedKitsBanner } from "./featured-kits-banner.js";
import { KitFilterBar, KitSourceTabs } from "./kit-browser.js";
import { KitCard } from "./kit-card.js";
import { KitCatalogEmpty, KitCategoryGroups } from "./kit-catalog-panel.js";
import { KitLinkButton, KitLinkDialog } from "./kit-link-import.js";

export function BrowseKitsModal() {
  const setKitBrowserOpen = useStore((s) => s.setKitBrowserOpen);
  const onClose = () => setKitBrowserOpen(false);
  return (
    <Modal size="lg" heightClass="h-[95dvh] md:h-[85vh]" onClose={onClose}>
      <DialogHeader
        title="Browse starter kits"
        subtitle="Pick a starter kit to create your agent from."
        onClose={onClose}
      />
      <DialogBody>
        <StarterKitCatalog onOpenKit={onClose} />
      </DialogBody>
    </Modal>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The starter kit catalog: search and the
 * "Import from link" button, the install's featured kits while nothing is
 * searched, a tab for the team's kits and one for the
 * community's, and the selected tab's kits under category headings. The
 * Starter kits page and the Browse starter kits dialog both show it, and the
 * store keeps the selected tab, so the dialog that the kit page's Back opens
 * shows the tab the kit was picked from.
 */
export function StarterKitCatalog({ onOpenKit }: { onOpenKit?: () => void }) {
  const navigateToStarterKit = useStore((s) => s.navigateToStarterKit);
  const kits = useStarterKits();
  const featured = useFeaturedKits();
  const templates = useConnectionTemplates();
  const templateById = useMemo(
    () => new Map((templates.data ?? []).map((t) => [t.id, t])),
    [templates.data],
  );
  const all = useMemo(() => kits.data ?? [], [kits.data]);
  const source = useStore((s) => s.kitSource);
  const setSource = useStore((s) => s.setKitSource);
  const { query, setQuery, matched } = useKitFilter(all);
  const searchRef = useRef<HTMLInputElement>(null);
  const seeOther = (other: KitSource) => {
    setSource(other);
    searchRef.current?.focus();
  };
  const shown = matched[source];
  const counts = {
    team: matched.team.length,
    community: matched.community.length,
  };
  const openKit = (kit: StarterKitView) => {
    onOpenKit?.();
    navigateToStarterKit(kit.catalog, kit.id);
  };
  const panelIdPrefix = useId();
  const panelId = (kitSource: KitSource) => `${panelIdPrefix}-${kitSource}`;

  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const importFromLink = (
    <KitLinkButton onClick={() => setLinkDialogOpen(true)} />
  );

  return (
    <>
      {!kits.data && (
        <div className="mb-4 flex justify-end">{importFromLink}</div>
      )}

      {kits.isPending && <ListSkeleton rows={2} rowHeight={180} />}

      {kits.isError && (
        <Callout tone="danger">
          <p className="text-sm text-foreground">
            Couldn&apos;t load the starter kit catalog.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void kits.refetch()}
          >
            Retry
          </Button>
        </Callout>
      )}

      {kits.data && (
        <>
          <KitFilterBar
            query={query}
            onQueryChange={setQuery}
            inputRef={searchRef}
            action={importFromLink}
          />
          {query.trim() === "" && featured.length > 0 && (
            <FeaturedKitsBanner kits={featured} onOpen={openKit} />
          )}
          <KitSourceTabs
            value={source}
            onValueChange={setSource}
            counts={counts}
            panelId={panelId}
          />
          <div
            role="tabpanel"
            id={panelId(source)}
            aria-labelledby={`${panelId(source)}-tab`}
            className="pt-6"
          >
            {shown.length === 0 ? (
              <KitCatalogEmpty
                source={source}
                query={query}
                counts={counts}
                onSeeOther={seeOther}
              />
            ) : (
              <KitCategoryGroups
                kits={shown}
                renderKit={(kit) => (
                  <KitCard
                    key={`${kit.catalog}/${kit.id}`}
                    kit={kit}
                    templates={templates.data ?? []}
                    templateById={templateById}
                    onOpen={() => openKit(kit)}
                  />
                )}
              />
            )}
          </div>
        </>
      )}
      {linkDialogOpen && (
        <KitLinkDialog
          onClose={() => setLinkDialogOpen(false)}
          onOpenKit={() => {
            setLinkDialogOpen(false);
            onOpenKit?.();
          }}
        />
      )}
    </>
  );
}
