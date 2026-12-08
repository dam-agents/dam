import type { ConnectionTemplateView, ConnectionView } from "api-server-api";

import { ListGroup } from "@/components/ui/list-group";

import type { CatalogProviderGroup } from "../lib/catalog-providers.js";
import type {
  RowGrantControls,
  RowMaintenanceActions,
  RowToolAccess,
} from "./catalog-connection-row.js";
import { ConnectionIcon } from "./connection-icon.js";
import { ConnectionRows } from "./connection-rows.js";

interface Props {
  group: CatalogProviderGroup;
  templateById: Map<string, ConnectionTemplateView>;
  grant?: (connection: ConnectionView) => RowGrantControls | undefined;
  onManage?: () => void;
  onDelete?: (id: string, name: string) => void;
  deletingId?: string | null;
  maintenance?: (
    connection: ConnectionView,
  ) => RowMaintenanceActions | undefined;
  toolAccess?: (connection: ConnectionView) => RowToolAccess | undefined;
}

export function ConnectionGroup({
  group,
  templateById,
  grant,
  onManage,
  onDelete,
  deletingId = null,
  maintenance,
  toolAccess,
}: Props) {
  const { provider, connections } = group;
  return (
    <ListGroup
      testId={`connection-group-${provider.id}`}
      title={provider.title}
      icon={
        <ConnectionIcon
          iconSlug={provider.iconSlug}
          alt=""
          size={16}
          className="shrink-0 text-foreground/80"
        />
      }
      accessory={
        <span className="shrink-0 text-sm text-muted-foreground">
          {connections.length} connection{connections.length === 1 ? "" : "s"}
        </span>
      }
    >
      <ConnectionRows
        bare
        held
        connections={connections}
        templateById={templateById}
        grant={grant}
        onManage={onManage}
        onDelete={onDelete}
        deletingId={deletingId}
        maintenance={maintenance}
        toolAccess={toolAccess}
      />
    </ListGroup>
  );
}
