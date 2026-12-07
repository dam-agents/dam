import { useState } from "react";

import { RenameDialog } from "@/components/rename-dialog";
import { getErrorMessage } from "@/lib/errors";

import type { AgentView } from "../../../types.js";
import { useUpdateAgent } from "../api/mutations.js";
import { resolveCharacter } from "./avatar/agent-avatar.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The design's Rename agent dialog, opened from the
 * agent menu in the chat: one Name field, saved on Save or Enter. An Agent
 * whose avatar came from its name keeps that avatar, as an in-place rename
 * does.
 */
export function RenameAgentDialog({
  agent,
  onClose,
}: {
  agent: AgentView;
  onClose: () => void;
}) {
  const [value, setValue] = useState(agent.name);
  const [error, setError] = useState<string | null>(null);
  const rename = useUpdateAgent({ inlineError: true });
  const next = value.trim();

  const save = async () => {
    if (!next || rename.isPending) return;
    if (next === agent.name) {
      onClose();
      return;
    }
    try {
      await rename.mutateAsync({
        id: agent.id,
        name: next,
        ...(agent.avatar
          ? {}
          : { avatar: resolveCharacter(agent.name, agent.avatar) }),
      });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't rename the agent."));
    }
  };

  return (
    <RenameDialog
      title="Rename agent"
      fieldLabel="Name"
      value={value}
      onChange={(nextValue) => {
        setValue(nextValue);
        setError(null);
      }}
      onSubmit={() => void save()}
      onClose={onClose}
      pending={rename.isPending}
      disabled={!next}
      error={error ?? undefined}
      inputProps={{
        size: "sm",
        "aria-label": "Name",
        maxLength: 64,
        autoFocus: true,
      }}
    />
  );
}
