import { Locked } from "@carbon/icons-react";

import { Notice } from "@/components/ui/notice";

import { getBrand } from "../../../brand.js";
import { formatDate } from "../../../lib/format-time.js";
import { useRemovedAgentEditors } from "../../agents/api/queries.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Why the owner cannot add Agent Editors to an
 * agent that acts as them on the platform: every editor could make it act as
 * the owner too, on everything the owner holds. It says how to share the
 * agent anyway: make it act as itself first.
 */
export function ActsAsYouEditorsNotice() {
  const brand = getBrand().name;
  return (
    <div data-testid="people-acts-as-owner">
      <Notice icon={Locked} title="This agent can't have Agent Editors.">
        It acts as you on {brand}, so anyone who edits it could act as you too.
        To share it, make it act as itself first: in Connections, remove the{" "}
        {brand} connection and add it again.
      </Notice>
    </div>
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent Editors the platform took off this agent because it acted as the owner, each with the day it happened, so the owner knows whom to add again once it acts as itself. Nothing shows when none were taken off. */
export function RemovedEditorsNote({ agentId }: { agentId: string }) {
  const { data: removed } = useRemovedAgentEditors(agentId);
  if (!removed || removed.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 text-xs text-muted-foreground"
      data-testid="people-removed-editors"
    >
      <p>
        {getBrand().name} took these Agent Editors off because this agent acted
        as you:
      </p>
      <ul className="flex flex-col gap-0.5">
        {removed.map((editor) => (
          <li key={editor.email}>
            <span className="text-foreground">{editor.email}</span>, on{" "}
            {formatDate(editor.removedAt)}
          </li>
        ))}
      </ul>
    </div>
  );
}
