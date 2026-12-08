import { useMemo, useState } from "react";

import { DialogBody, DialogHeader, Modal } from "@/components/modal";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";

import { ListSkeleton } from "../../../components/list-skeleton.js";
import { useStore } from "../../../store.js";
import { useConnectionTemplates } from "../../connections/api/queries.js";
import { useStarterKits } from "../api/queries.js";
import { CATEGORY_LABEL } from "../lib/catalog-cards.js";
import { KitCard, KitFilterBar, useKitFilter } from "./kit-browser.js";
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
 * "Import from link" button, category tabs and one card per kit. The Starter
 * kits page and the Browse starter kits dialog both show it.
 */
export function StarterKitCatalog({ onOpenKit }: { onOpenKit?: () => void }) {
  const navigateToStarterKit = useStore((s) => s.navigateToStarterKit);
  const kits = useStarterKits();
  const templates = useConnectionTemplates();
  const templateById = useMemo(
    () => new Map((templates.data ?? []).map((t) => [t.id, t])),
    [templates.data],
  );
  const all = useMemo(() => kits.data ?? [], [kits.data]);
  const { query, setQuery, filter, setFilter, shown, tabs } = useKitFilter(all);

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
            filter={filter}
            onFilterChange={setFilter}
            tabs={tabs}
            action={importFromLink}
          />
          {shown.length === 0 ? (
            <div className="flex flex-wrap items-center gap-2 py-8 text-sm text-muted-foreground">
              <p>
                No starter kits
                {filter !== "all" && ` in ${CATEGORY_LABEL[filter]}`} match
                &quot;{query}&quot;
              </p>
              {filter !== "all" && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setFilter("all")}
                >
                  Show all
                </Button>
              )}
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {shown.map((kit) => (
                <KitCard
                  key={`${kit.catalog}/${kit.id}`}
                  kit={kit}
                  templates={templates.data ?? []}
                  templateById={templateById}
                  onOpen={() => {
                    onOpenKit?.();
                    navigateToStarterKit(kit.catalog, kit.id);
                  }}
                />
              ))}
            </div>
          )}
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
