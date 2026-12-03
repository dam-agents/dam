import type { ConnectionView } from "api-server-api";

import type { RowToolAccess } from "../components/catalog-connection-row.js";
import type { GrantDetails } from "../components/default-accounts-callout.js";
import { isDamConnection } from "../lib/dam-connection.js";
import { githubGrantReach } from "../lib/github-grant-scope.js";

const GITHUB_REFUSED = "GitHub refused this access";

type RowScope = (connection: ConnectionView) => RowToolAccess | undefined;

/* UNIT_BOUNDARY_DESCRIPTION: the rows' scope for the catalog where an Agent's Connections are chosen. A row there says what the Agent's own grant reaches, except the platform Connection's: how one Agent acts on the platform is said and changed in that Agent's own list, and the catalog keeps the line that holds for every Agent. */
export function catalogRowScope(
  scope: RowScope | undefined,
): RowScope | undefined {
  if (!scope) return undefined;
  return (connection) =>
    isDamConnection(connection) ? undefined : scope(connection);
}

// UNIT_BOUNDARY_DESCRIPTION: what a row of one Agent says about the scope of its grant, and the Change button where the owner may change it. The platform Connection's row says how the Agent reaches the platform: as its owner, or as itself with a key of its own. A GitHub sign-in's or installation's row says what the Agent reaches through it: an account, repositories and permissions, or full access, and a warning when GitHub refused to renew the token for it, so the owner changes what the Agent reaches or repairs the account. Every other row is left to its own access; a viewer who may not change it sees the line without the button.
export function useGrantRowScope(
  grants: ReadonlyMap<string, GrantDetails> | undefined,
  onEdit?: (connection: ConnectionView) => void,
): RowScope | undefined {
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
        ...(grants.get(connection.id)?.tokenRefused
          ? { refused: GITHUB_REFUSED }
          : {}),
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
