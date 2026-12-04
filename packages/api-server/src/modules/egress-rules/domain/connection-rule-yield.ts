import type { EgressRuleRow } from "./types.js";
import { allowBeatsBlock } from "./owner-block.js";

interface ConnectionAllow {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
}

// UNIT_BOUNDARY_DESCRIPTION: whether a rule of the owner's keeps a Connection's allow for its host from being written. A manual rule on the host does, whatever it says: editing a Connection's rule makes it manual, and the owner who narrowed it must not get the wide allow back on the next sync. An inbox rule decides one held request, so it never narrows the Connection: an inbox allow never keeps the allow out, and an inbox deny does only where the allow would undo it.
export function userRuleKeepsOut(
  allow: ConnectionAllow,
  own: Pick<
    EgressRuleRow,
    "host" | "port" | "method" | "pathPattern" | "verdict" | "source"
  >,
): boolean {
  if (own.source === "manual") return true;
  return own.verdict === "deny" && allowBeatsBlock(allow, own);
}
