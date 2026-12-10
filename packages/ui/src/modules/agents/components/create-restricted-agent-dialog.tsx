import { Locked } from "@carbon/icons-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";

import {
  RESTRICTED_AGENT_INSIDE,
  RESTRICTED_AGENT_POINTS,
} from "../lib/restricted-agent-copy.js";
import { RestrictedAgentPoints } from "./restricted-agent-points.js";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The last step before a Restricted Agent exists. It
 * says what such an Agent does and that the choice is final, so nobody creates
 * one without having read it.
 */
export function CreateRestrictedAgentDialog({
  open,
  onOpenChange,
  onConfirm,
}: Props) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      kind="info"
      icon={Locked}
      title="Create a restricted agent?"
      description={
        <div data-testid="create-restricted-agent-summary">
          <p>
            A restricted agent keeps its data {RESTRICTED_AGENT_INSIDE}. It:
          </p>
          <RestrictedAgentPoints points={RESTRICTED_AGENT_POINTS} />
          <p className="mt-3 font-medium text-foreground">
            This can&apos;t be turned off later, and an existing agent
            can&apos;t be made restricted.
          </p>
        </div>
      }
      confirmLabel="Create restricted agent"
      onConfirm={onConfirm}
    />
  );
}
