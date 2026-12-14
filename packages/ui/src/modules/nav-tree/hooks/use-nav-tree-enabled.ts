import { useEffect } from "react";

import { getUser } from "../../../auth.js";
import {
  readPersistedFlag,
  writePersistedFlag,
} from "../../../lib/persisted-prefs.js";
import { useFeatures } from "../../features/api/queries.js";

const FLAG = "nav-tree";
const KEY_PREFIX = "platform-nav-tree:enabled:v1:";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the sidebar shows the tree, from the
 * `nav-tree` Internal Feature. Until the feature flags answer, it uses the
 * last answer this browser saw for the signed-in person, so a person with the
 * tree on does not see today's nav flash on every page load. The key holds the
 * person's `sub`, as the fold state does. Once the flags answer, their value
 * wins and is kept for the next load. With no kept answer the tree is off.
 */
export function useNavTreeEnabled(): boolean {
  const key = `${KEY_PREFIX}${getUser()?.profile.sub ?? ""}`;
  const answered = useFeatures().data?.[FLAG];
  useEffect(() => {
    if (answered !== undefined) writePersistedFlag(key, answered);
  }, [key, answered]);
  return answered ?? readPersistedFlag(key, false);
}
