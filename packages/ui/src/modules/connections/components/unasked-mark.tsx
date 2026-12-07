import { WarningAlt } from "@carbon/icons-react";

import { Tooltip } from "@/components/ui/tooltip";

/* UNIT_BOUNDARY_DESCRIPTION: what the warning on a row says: a tool or an operation that does not only read and runs without asking, or the Default of the tools that post or change set to Allow. */
export const UNASKED_ROW = "Can change things without asking";
export const UNASKED_DEFAULT =
  "Tools without their own rule can change things without asking";

// UNIT_BOUNDARY_DESCRIPTION: the small warning beside the control of a tool, an operation or a group whose calls change things and are sent without asking anyone, named and explained by its tooltip, on hover and on focus.
export function UnaskedMark({
  label,
  testId,
}: {
  label: string;
  testId: string;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        className="inline-flex cursor-help items-center rounded-sm text-warning-fg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        data-testid={testId}
      >
        <WarningAlt size={14} aria-hidden />
      </button>
    </Tooltip>
  );
}
