import {
  type ConnectionView,
  type GrantScope,
  type KeySwitch,
  keySwitchesOn,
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

import { getBrand } from "../../../brand.js";
import { useSetGrantScope } from "../api/mutations.js";
import { mutationMessage } from "../lib/mutation-message.js";
import {
  newSwitchesIn,
  scopeOfSwitches,
  subAgentSwitchesLocked,
  switchesOnIn,
} from "../lib/platform-key-switches.js";
import type { GrantAgent } from "./grant-tool-access-dialog.js";

interface Props {
  agent: GrantAgent;
  connection: ConnectionView;
  /* UNIT_BOUNDARY_DESCRIPTION: the scope of the Agent's grant of the platform Connection, which says what its own key may do. */
  scope: GrantScope | undefined;
  onClose: () => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the dialog where the owner switches what one Agent's own key may do on the platform: five switches on the Agent itself and eight on its sub-agents, in plain words, each within what an Agent may ever do. Reading is always on and has no switch. The sub-agent switches are greyed out while the Agent may not make sub-agents. A switch the owner has not seen yet is marked new and starts off. Every switch on narrows nothing, so the key grows with what an Agent may do. Save changes this Agent's key only, and it keeps the same key.
export function GrantPlatformKeyDialog({
  agent,
  connection,
  scope,
  onClose,
}: Props) {
  const [on, setOn] = useState(() => switchesOnIn(scope));
  const fresh = newSwitchesIn(scope);
  const save = useSetGrantScope();
  const saveError = mutationMessage(
    save.error,
    "Couldn't change what this agent may do. Please try again.",
  );
  const locked = subAgentSwitchesLocked(on);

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

  const row = (s: KeySwitch, disabled: boolean) => (
    <div key={s.id} data-testid={`platform-key-switch-${s.id}`}>
      <ToggleRow
        title={
          <span className="inline-flex items-center gap-2">
            {s.label}
            {fresh.has(s.id) && (
              <Badge
                variant="muted"
                data-testid={`platform-key-switch-new-${s.id}`}
              >
                New
              </Badge>
            )}
          </span>
        }
        label={s.label}
        checked={on.has(s.id)}
        onCheckedChange={(next) => turn(s.id, next)}
        disabled={disabled || save.isPending}
      />
    </div>
  );

  return (
    <Modal onClose={save.isPending ? undefined : onClose}>
      <DialogHeader
        title={`What ${agent.name} may do on ${getBrand().name}`}
        subtitle="It always reads itself, its sub-agents, its spend and its metrics."
        onClose={onClose}
        closeDisabled={save.isPending}
        closeTestId="grant-platform-key-close"
      />
      <DialogBody className="flex flex-col gap-5">
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold text-foreground">On itself</h3>
          {keySwitchesOn("itself").map((s) => row(s, false))}
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            On its sub-agents
          </h3>
          {locked && (
            <p className="text-sm text-muted-foreground">
              Turn on “Create and delete sub-agents” to change these.
            </p>
          )}
          {keySwitchesOn("subAgents").map((s) => row(s, locked))}
        </section>
        {saveError && (
          <Callout tone="danger" size="sm">
            {saveError}
          </Callout>
        )}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={save.isPending}
        label="Save"
        pendingLabel="Saving…"
        pending={save.isPending}
        onSubmit={() => void submit()}
        testId="grant-platform-key-submit"
      />
    </Modal>
  );
}
