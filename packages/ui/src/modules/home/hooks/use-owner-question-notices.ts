import {
  type OwnerQuestionNotice,
  ownerQuestionNoticeKey,
} from "api-server-api";
import { useCallback, useMemo } from "react";

import { ownerQuestionGroups } from "../lib/owner-question-groups.js";
import { type AttentionData, useDismissibleNotices } from "./use-dismissals.js";

interface OwnerQuestionNotices {
  waiting: readonly OwnerQuestionNotice[][];
  dismiss: (group: readonly OwnerQuestionNotice[]) => void;
}

const selectOwnerQuestions = (data: AttentionData) => data.ownerQuestions ?? [];

// UNIT_BOUNDARY_DESCRIPTION: the sub-agent questions the bell tells, one group per Agent, without the ones the owner dismissed. A dismissal only hides the card: the question still waits, and still takes the input of its chat.
export function useOwnerQuestionNotices(): OwnerQuestionNotices {
  const { waiting: ungrouped, dismissIds } = useDismissibleNotices(
    "owner-question",
    selectOwnerQuestions,
    ownerQuestionNoticeKey,
  );

  const waiting = useMemo(() => ownerQuestionGroups(ungrouped), [ungrouped]);

  const dismiss = useCallback(
    (group: readonly OwnerQuestionNotice[]) =>
      dismissIds(group.map(ownerQuestionNoticeKey)),
    [dismissIds],
  );

  return { waiting, dismiss };
}
