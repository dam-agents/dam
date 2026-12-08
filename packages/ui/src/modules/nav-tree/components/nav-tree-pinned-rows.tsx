import type { ReactNode } from "react";

import { OrderDropIndicator } from "../../agents/components/order-drop-indicator.js";
import { useOrderDrag } from "../../agents/hooks/use-order-drag.js";
import type { OrderDrop } from "../../agents/lib/sidebar-order.js";
import { useSetSessionPinOrder } from "../../sessions/api/session-pins.js";
import type { TreeRow } from "../lib/group-rows.js";
import { pinsAfterMove, pinsAfterStep } from "../lib/pin-order.js";

function PinnedRowDrag({
  scope,
  sessionId,
  onMove,
  onStep,
  children,
}: {
  scope: string;
  sessionId: string;
  onMove: (sessionId: string, drop: OrderDrop) => void;
  onStep: (sessionId: string, step: -1 | 1) => void;
  children: ReactNode;
}) {
  const drag = useOrderDrag({
    scope,
    id: sessionId,
    ready: true,
    onMove,
    onStep,
  });
  return (
    <div {...drag.dragProps} className="relative">
      {children}
      <OrderDropIndicator at={drag.indicator} />
    </div>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Agent's pinned rows in the tree, in the
 * person's own order, which they change by drag or by Alt+Up and Alt+Down
 * on a focused row. Each Agent's rows drag in their own scope, so a row
 * drops only among the pinned rows of its Agent, never on a recent row or
 * on an Agent's header.
 */
export function NavTreePinnedRows({
  agentId,
  rows,
  renderRow,
}: {
  agentId: string;
  rows: readonly TreeRow[];
  renderRow: (row: TreeRow) => ReactNode;
}) {
  const setOrder = useSetSessionPinOrder();
  const sessionIds = rows.map((row) => row.sessionId);
  const save = (next: string[] | null) => {
    if (next) setOrder.mutate({ agentId, sessionIds: next });
  };

  return (
    <div className="flex flex-col gap-px" data-testid="nav-tree-pinned">
      {rows.map((row) => (
        <PinnedRowDrag
          key={row.sessionId}
          scope={`session-pins:${agentId}`}
          sessionId={row.sessionId}
          onMove={(id, drop) => save(pinsAfterMove(sessionIds, id, drop))}
          onStep={(id, step) => save(pinsAfterStep(sessionIds, id, step))}
        >
          {renderRow(row)}
        </PinnedRowDrag>
      ))}
    </div>
  );
}
