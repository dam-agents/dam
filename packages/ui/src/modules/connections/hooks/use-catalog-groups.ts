import {
  type ConnectionTemplateView,
  type ConnectionView,
  PROVIDER_TEMPLATE_IDS,
  SHARED_KB_TEMPLATE_ID,
} from "api-server-api";
import { useMemo } from "react";

import { useFeatures } from "../../features/api/queries.js";
import {
  type RestrictedOffer,
  useConnectionTemplates,
} from "../api/queries.js";
import { filterOfferedTemplates } from "../internal-only.js";
import {
  type CatalogProviderGroup,
  type CatalogTab,
  groupCatalog,
} from "../lib/catalog-providers.js";

const NO_TEMPLATES: ConnectionTemplateView[] = [];

/* UNIT_BOUNDARY_DESCRIPTION: the catalog's groups. For a Restricted Agent's catalog, `offer` keeps only the Templates it may hold a Connection of and only the Connections the offer lists as allowed, so it is shown nothing it could not take: a Connection the offer does not know yet stays hidden. */
export function useCatalogGroups(
  connections: readonly ConnectionView[],
  offer?: RestrictedOffer | null,
): {
  byTab: Map<CatalogTab, CatalogProviderGroup[]>;
  populated: CatalogProviderGroup[];
  templateById: Map<string, ConnectionTemplateView>;
  loading: boolean;
} {
  const templatesQ = useConnectionTemplates();
  const allTemplates = templatesQ.data ?? NO_TEMPLATES;
  const flags = useFeatures().data;
  const showInternal = flags?.["advanced-connections"] ?? false;

  const byTab = useMemo(
    () =>
      groupCatalog({
        offeredTemplates: filterOfferedTemplates(allTemplates, showInternal)
          .filter((t) => !PROVIDER_TEMPLATE_IDS.has(t.id))
          .filter((t) => t.id !== SHARED_KB_TEMPLATE_ID)
          .filter((t) => !offer || offer.templates.has(t.id)),
        allTemplates,
        connections: connections.filter(
          (c) =>
            !PROVIDER_TEMPLATE_IDS.has(c.templateId) &&
            c.templateId !== SHARED_KB_TEMPLATE_ID &&
            (!offer ||
              (offer.templates.has(c.templateId) && offer.allowed.has(c.id))),
        ),
      }),
    [allTemplates, connections, showInternal, offer],
  );
  const populated = useMemo(
    () => [...byTab.values()].flat().filter((g) => g.connections.length > 0),
    [byTab],
  );
  const templateById = useMemo(
    () => new Map(allTemplates.map((t) => [t.id, t])),
    [allTemplates],
  );
  return { byTab, populated, templateById, loading: templatesQ.isPending };
}
