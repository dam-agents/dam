import { useMemo } from "react";

import { getUser } from "../../../auth.js";
import { useAgent } from "../../agents/api/queries.js";
import { type SenderNames, senderNames } from "../lib/sender-names.js";

export function useSenderNames(agentId: string | null): SenderNames {
  const agent = useAgent(agentId);
  const parentId = agent?.parentId ?? null;
  const parentName = useAgent(parentId)?.name ?? null;
  const access = agent?.access;
  const viewerSub = getUser()?.profile.sub;
  return useMemo(
    () =>
      senderNames(
        viewerSub,
        access,
        parentId === null ? null : { id: parentId, name: parentName },
      ),
    [viewerSub, access, parentId, parentName],
  );
}
