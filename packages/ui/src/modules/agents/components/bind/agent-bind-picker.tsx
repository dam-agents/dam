import { Add } from "@carbon/icons-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";

import { ListSkeleton } from "../../../../components/list-skeleton.js";
import type { AgentView } from "../../../../types.js";
import { ConnectionAudienceNotice } from "../../../connections/components/connection-audience-notice.js";
import type { SharedChannel } from "../../../sandboxes/lib/shared-channels.js";
import { useActiveScheduleCounts } from "../../hooks/use-active-schedule-counts.js";
import { useBindSharingConfirm } from "../../hooks/use-bind-sharing-confirm.js";
import { useInlineAgentCreate } from "../../hooks/use-inline-agent-create.js";
import { BindModeChoice, type BindModeCopy } from "./bind-mode-choice.js";
import { type BindMessenger, BindPage } from "./bind-page.js";
import { withCommandChips } from "./command-chip.js";
import { PickerFooter } from "./picker-footer.js";
import { PickerSearch } from "./picker-search.js";
import { PickerSectionList } from "./picker-section-list.js";
import { pickerSections } from "./picker-sections.js";

export interface BindPickerCopy {
  messenger: BindMessenger;
  title: string;
  subtitle: string;
  emptySubtitle: string;
  consent: string;
  action: string;
  audience: SharedChannel | null;
  pickedAction?: (agentName: string) => string;
  modes?: (agentName: string | null) => BindModeCopy;
  /* UNIT_BOUNDARY_DESCRIPTION: why no Restricted Agent can be connected here, so the page shows them apart, greyed out, with this reason, before anything is picked. Absent, one connects as any agent does, as in its owner's own DM. */
  restrictedUnavailable?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: why an agent already connected here cannot be picked again, said on its card; null for an agent that is not here. */
  alreadyHere?: (agent: AgentView) => string | null;
}

interface Props {
  copy: BindPickerCopy;
  error: { title: string; hint: string } | null;
  pending: boolean;
  onPick: (agent: AgentView, postOnly: boolean) => void;
  onAgentCreated: () => void;
}

export function AgentBindPicker({
  copy,
  error,
  pending,
  onPick,
  onAgentCreated,
}: Props) {
  const { isLoading, displayedAgents, creating, canCreate, create } =
    useInlineAgentCreate();
  const [query, setQuery] = useState("");
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [postOnlyPicked, setPostOnly] = useState(false);
  const scheduleCounts = useActiveScheduleCounts();

  const restrictedReason = copy.restrictedUnavailable;
  const sections = useMemo(
    () =>
      pickerSections(
        displayedAgents,
        query,
        restrictedReason
          ? {
              label: "Restricted agents",
              reason: restrictedReason,
              holds: (agent) => agent.restricted,
            }
          : undefined,
      ),
    [displayedAgents, query, restrictedReason],
  );
  const selected = displayedAgents.find((a) => a.id === pickedId) ?? null;
  const bindConfirm = useBindSharingConfirm(selected);
  const whisper = copy.messenger === "slack" && selected?.whisper === true;
  const unavailable = (agent: AgentView) => copy.alreadyHere?.(agent) ?? null;
  const postOnly = copy.modes !== undefined && postOnlyPicked;
  const sharing = postOnly ? null : bindConfirm.body(copy.audience, whisper);
  const action =
    selected && copy.pickedAction
      ? copy.pickedAction(selected.name)
      : copy.action;

  const confirmPick = async () => {
    if (!selected) return;
    if (
      !postOnly &&
      !(await bindConfirm.confirm(copy.audience, action, whisper))
    )
      return;
    onPick(selected, postOnly);
  };

  const createAgent = async () => {
    const agent = await create();
    if (!agent) return;
    setPickedId(agent.id);
    onAgentCreated();
  };

  const createButton = (
    <Button
      variant="link"
      size="inline"
      onClick={() => void createAgent()}
      disabled={!canCreate}
      tone="muted"
      className="mt-6 text-sm"
    >
      <Add size={16} /> {creating ? "Creating…" : "Create a new agent"}
    </Button>
  );

  if (isLoading) {
    return (
      <BindPage
        messenger={copy.messenger}
        title={copy.title}
        subtitle={copy.subtitle}
      >
        <div className="mt-6">
          <ListSkeleton rows={3} rowHeight={100} />
        </div>
      </BindPage>
    );
  }

  if (displayedAgents.length === 0) {
    return (
      <BindPage
        messenger={copy.messenger}
        title={copy.title}
        subtitle={copy.emptySubtitle}
      >
        <PickerError error={error} />
        {createButton}
      </BindPage>
    );
  }

  return (
    <BindPage
      messenger={copy.messenger}
      title={copy.title}
      subtitle={copy.subtitle}
      footer={
        <PickerFooter
          consent={postOnly ? "" : copy.consent}
          choice={
            copy.modes && (
              <BindModeChoice
                copy={copy.modes(selected?.name ?? null)}
                postOnly={postOnly}
                onChange={setPostOnly}
                disabled={pending}
              />
            )
          }
          notice={
            bindConfirm.dismissed &&
            sharing && (
              <ConnectionAudienceNotice className="mb-4">
                {sharing}
              </ConnectionAudienceNotice>
            )
          }
          action={action}
          enabled={selected !== null}
          pending={pending}
          onConfirm={() => void confirmPick()}
        />
      }
    >
      <PickerSearch value={query} onChange={setQuery} />
      <PickerError error={error} />
      {sections.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">
          No agents match “{query.trim()}”.
        </p>
      ) : (
        <PickerSectionList
          sections={sections}
          selectedId={selected?.id ?? null}
          scheduleCounts={scheduleCounts}
          unavailable={unavailable}
          onSelect={(agent) => setPickedId(agent.id)}
        />
      )}
      {createButton}
    </BindPage>
  );
}

function PickerError({ error }: { error: Props["error"] }) {
  if (!error) return null;
  return (
    <p className="mt-4 text-sm text-danger">
      {error.title} — {withCommandChips(error.hint)}
    </p>
  );
}
