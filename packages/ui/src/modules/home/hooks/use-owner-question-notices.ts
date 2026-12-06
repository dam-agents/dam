import {
  type OwnerQuestionNotice,
  ownerQuestionNoticeKey,
} from "api-server-api";
import { useCallback, useMemo } from "react";

import { ownerQuestionGroups } from "../lib/owner-question-groups.js";
import { useDismissedKind } from "./use-dismissals.js";

interface OwnerQuestionNotices {
  waiting: readonly OwnerQuestionNotice[][];
  dismiss: (group: readonly OwnerQuestionNotice[]) => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the sub-agent questions the bell tells, one group per Agent, without the ones the owner dismissed. A dismissal only hides the card: the question still waits, and still takes the input of its chat.
export function useOwnerQuestionNotices(): OwnerQuestionNotices {
  const { data, dismissed, dismissIds } = useDismissedKind("owner-question");

  const waiting = useMemo(
    () =>
      ownerQuestionGroups(
        (data?.ownerQuestions ?? []).filter(
          (notice) => !dismissed.has(ownerQuestionNoticeKey(notice)),
        ),
      ),
    [data, dismissed],
  );

  const dismiss = useCallback(
    (group: readonly OwnerQuestionNotice[]) =>
      dismissIds(group.map(ownerQuestionNoticeKey)),
    [dismissIds],
  );

  return { waiting, dismiss };
}
