import type { ConnectionView } from "api-server-api";

import type { RowToolAccess } from "../components/catalog-connection-row.js";
import type { GrantDetails } from "../components/default-accounts-callout.js";
import { isDamConnection } from "../lib/dam-connection.js";
import { githubGrantReach } from "../lib/github-grant-scope.js";
import { switchedOffSummary } from "../lib/platform-key-switches.js";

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

// UNIT_BOUNDARY_DESCRIPTION: what a row of one Agent says about the scope of its grant, and the Change button where the owner may change it. The platform Connection's row says how the Agent reaches the platform, as itself with a key of its own or as its owner. Acting as itself, it says how many switches its grant leaves off and has the button that switches them; acting as its owner, it has none: the app offers no way to make an Agent act as its owner, nor back. A GitHub sign-in's or installation's row says what the Agent reaches through it: an account, repositories and permissions, or full access, and a warning when GitHub refused to renew the token for it, so the owner changes what the Agent reaches or repairs the account. Every other row is left to its own access; a viewer who may not change it sees the line without the button. So does the owner of a sub-agent on a GitHub row: what the sub-agent reaches there is what its parent reaches, and is changed on the parent.
export function useGrantRowScope(
  grants: ReadonlyMap<string, GrantDetails> | undefined,
  onEdit?: (connection: ConnectionView) => void,
  heldAsParent = false,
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
        ...(heldAsParent ? undefined : edit),
      };
    if (!isDamConnection(connection)) return undefined;
    const scope = grants.get(connection.id)?.scope;
    if (scope === undefined) return { actsAsItself: false };
    const off = switchedOffSummary(scope);
    return {
      actsAsItself: true,
      ...(off ? { summary: { text: off, tone: "quiet" } } : {}),
      ...edit,
    };
  };
}
