import { Spinner } from "@/components/ui/spinner";

import { NavTreeLine } from "./nav-tree-line.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the line a group shows in place of its Sessions
 * when it could not read them. A click reads them again, and the line shows a
 * spinner while that runs.
 */
export function NavTreeFailedLine({
  retrying,
  onRetry,
  testId,
}: {
  retrying: boolean;
  onRetry: () => void;
  testId: string;
}) {
  return (
    <NavTreeLine onClick={onRetry} disabled={retrying} data-testid={testId}>
      Couldn't load sessions. Retry
      {retrying && <Spinner />}
    </NavTreeLine>
  );
}
