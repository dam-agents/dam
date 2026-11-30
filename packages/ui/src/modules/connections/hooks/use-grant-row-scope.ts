import type { ConnectionView } from "api-server-api";

import type { RowToolAccess } from "../components/catalog-connection-row.js";
import type { GrantDetails } from "../components/default-accounts-callout.js";
import { isDamConnection } from "../lib/dam-connection.js";
import { githubGrantReach } from "../lib/github-grant-scope.js";

// UNIT_BOUNDARY_DESCRIPTION: what a row of one Agent says about the scope of its grant, and the Change button where the owner may change it. The platform Connection's row says how the Agent reaches the platform: as its owner, or as itself with a key of its own. A GitHub sign-in's or installation's row says what the Agent reaches through it: an account, repositories and permissions, or full access. Every other row is left to its own access; a viewer who may not change it sees the line without the button.
export function useGrantRowScope(
  grants: ReadonlyMap<string, GrantDetails> | undefined,
  onEdit?: (connection: ConnectionView) => void,
): ((connection: ConnectionView) => RowToolAccess | undefined) | undefined {
  if (!grants) return undefined;
  return (connection) => {
    if (!grants.has(connection.id)) return undefined;
    const edit = onEdit && {
      onEdit: () => onEdit(connection),
      editLabel: "Change",
    };
    if (connection.isParent)
      return {
        summary: {
          text: githubGrantReach(connection, grants.get(connection.id)?.scope)
            .text,
          tone: "quiet",
        },
        ...edit,
      };
    if (!isDamConnection(connection)) return undefined;
    return {
      actsAsItself: grants.get(connection.id)?.scope !== undefined,
      ...(onEdit && {
        onEdit: () => onEdit(connection),
        editLabel: "Change",
      }),
    };
  };
}
