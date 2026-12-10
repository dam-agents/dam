import { Restart } from "@carbon/icons-react";

import { Button } from "@/components/ui/button";

import { useBrowserActions } from "../../browser/hooks/use-browser-actions.js";
import type { SectionHeaderSlot } from "./sandbox-home-header.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Browser section of an Agent's settings, as
 * the design places it: the two controls of the browser the Agent drives —
 * clear its data, which drops every sign-in, cookie and site's data after the
 * same confirm the browser panel asks, and restart it. Both are the browser
 * panel's own calls to the Agent's runtime, shared with the Browser Card.
 */
export function SandboxBrowserSection({
  agentId,
  header,
}: {
  agentId: string;
  header: SectionHeaderSlot;
}) {
  const { clearData, restart } = useBrowserActions(agentId);

  return (
    <div className="flex flex-col gap-3">
      {header()}
      <div className="flex gap-2">
        <Button
          variant="destructive"
          size="sm"
          data-testid="browser-clear-data"
          onClick={() => void clearData()}
        >
          Clear browser data
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="browser-restart"
          onClick={() => void restart()}
        >
          <Restart size={16} />
          Restart browser
        </Button>
      </div>
    </div>
  );
}
