import {
  type ConnectionView,
  type GrantScope,
  KEY_SWITCHES,
  keySwitchesOn,
  type KeySwitchSide,
} from "api-server-api";
import { useState } from "react";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { ToggleRow } from "@/components/ui/toggle-row";

import { useSetGrantScope } from "../api/mutations.js";
import { mutationMessage } from "../lib/mutation-message.js";
import {
  scopeOfSwitches,
  subAgentSwitchesLocked,
  switchesOnIn,
} from "../lib/platform-key-switches.js";
import { AccessSummaryBadge } from "./access-summary-label.js";
import type { GrantAgent } from "./grant-tool-access-dialog.js";

interface Props {
  agent: GrantAgent;
  connection: ConnectionView;
  /* UNIT_BOUNDARY_DESCRIPTION: the scope of the Agent's grant of the platform Connection, which says what its own key may do. */
  scope: GrantScope | undefined;
  onClose: () => void;
}

const SIDE_TITLE: Record<KeySwitchSide, string> = {
  itself: "On itself",
  subAgents: "On its sub-agents",
};

const sameSwitches = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

// UNIT_BOUNDARY_DESCRIPTION: the dialog where the owner grants what one Agent's own key may do on the platform, laid out as the Tool access dialog is: a group of switches on the Agent itself and one on its sub-agents, each a bordered group with how many it allows, and each switch a row with what it allows in plain words. Reading is always on and has no switch. The sub-agent group is greyed out, and says why, while the Agent may not make sub-agents. A switch added after the owner chose shows unticked. Save stores the one list of switches ticked, for this Agent's key only, and it keeps the same key.
export function GrantPlatformKeyDialog({
  agent,
  connection,
  scope,
  onClose,
}: Props) {
  const [held] = useState(() => switchesOnIn(scope));
  const [on, setOn] = useState(held);
  const save = useSetGrantScope();
  const saveError = mutationMessage(
    save.error,
    "Couldn't change what this agent may do. Please try again.",
  );
  const locked = subAgentSwitchesLocked(on);
  const allowed = KEY_SWITCHES.filter((s) => on.has(s.id)).length;

  const turn = (id: string, next: boolean) =>
    setOn((was) => {
      const changed = new Set(was);
      if (next) changed.add(id);
      else changed.delete(id);
      return changed;
    });

  const submit = async () => {
    try {
      await save.mutateAsync({
        agentId: agent.id,
        connectionId: connection.id,
        scope: scopeOfSwitches(on),
      });
      onClose();
    } catch {}
  };

  const group = (side: KeySwitchSide, disabled: boolean) => {
    const switches = keySwitchesOn(side);
    const count = switches.filter((s) => on.has(s.id)).length;
    return (
      <div
        className="rounded-lg border border-border"
        data-testid={`platform-key-group-${side}`}
      >
        <div className="px-3 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            {SIDE_TITLE[side]}
            <Badge
              variant="muted"
              size="sm"
              className="font-mono"
              data-testid={`platform-key-group-${side}-count`}
            >
              {`${count}/${switches.length}`}
            </Badge>
          </div>
          {disabled && (
            <p
              className="mt-0.5 text-xs text-muted-foreground"
              data-testid={`platform-key-group-${side}-hint`}
            >
              Turn on “Create and delete sub-agents” to change these.
            </p>
          )}
        </div>
        <ul className="divide-y divide-border-hairline border-t border-border-hairline px-3">
          {switches.map((s) => (
            <li
              key={s.id}
              className="py-2.5"
              data-testid={`platform-key-switch-${s.id}`}
            >
              <ToggleRow
                title={s.label}
                description={s.description}
                checked={on.has(s.id)}
                onCheckedChange={(next) => turn(s.id, next)}
                disabled={disabled || save.isPending}
              />
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <Modal onClose={save.isPending ? undefined : onClose} size="md">
      <DialogHeader
        title="Platform access"
        subtitle={`${connection.name} · for ${agent.name}`}
        onClose={onClose}
        closeDisabled={save.isPending}
        closeTestId="grant-platform-key-close"
      />
      <DialogBody className="flex flex-col gap-4">
        {group("itself", false)}
        {group("subAgents", locked)}
        <p className="text-sm text-muted-foreground">
          {`Reading is always on: ${agent.name} sees itself, its sub-agents, its spend and its metrics.`}
        </p>
        {saveError && (
          <Callout tone="danger" size="sm">
            {saveError}
          </Callout>
        )}
      </DialogBody>
      <DialogActions
        leading={
          <AccessSummaryBadge
            summary={{
              text: `${allowed} of ${KEY_SWITCHES.length} allowed`,
              tone: "quiet",
            }}
            testId="grant-platform-key-summary"
          />
        }
        onCancel={onClose}
        cancelDisabled={save.isPending}
        label="Save"
        pendingLabel="Saving…"
        pending={save.isPending}
        disabled={sameSwitches(on, held)}
        onSubmit={() => void submit()}
        testId="grant-platform-key-submit"
      />
    </Modal>
  );
}
