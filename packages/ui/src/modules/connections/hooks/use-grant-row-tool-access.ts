import type { ConnectionView } from "api-server-api";

import type { RowToolAccess } from "../components/catalog-connection-row.js";
import type { GrantDetails } from "../components/default-accounts-callout.js";

type RowToolAccessOf = (
  connection: ConnectionView,
) => RowToolAccess | undefined;

// UNIT_BOUNDARY_DESCRIPTION: the Tool access button of each row of one Agent's connections, where the viewer may change that Agent's tool access; the row itself says nothing of it, since which tools run without asking shows on their rows in the dialog. Undefined while the grants load; a grant without tool access of its own, one of a connection whose requests the gateway does not read, says nothing.
export function useGrantRowToolAccess(
  grants: ReadonlyMap<string, GrantDetails> | undefined,
  onEdit?: (connection: ConnectionView) => void,
): RowToolAccessOf | undefined {
  if (!grants) return undefined;
  return (connection) => {
    const access = grants.get(connection.id)?.toolAccess;
    if (!access) return undefined;
    return { ...(onEdit && { onEdit: () => onEdit(connection) }) };
  };
}
