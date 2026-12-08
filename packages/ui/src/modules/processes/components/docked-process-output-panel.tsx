import { ArrowLeft } from "@carbon/icons-react";
import { PROCESS_OUTPUT_MAX_BYTES } from "agent-runtime-api";
import { useMemo, useRef } from "react";

import { DockedPanelHeader } from "@/components/docked-panel-header";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useIsDesktop } from "@/hooks/use-is-desktop";

import { TruncateStart } from "../../../components/truncate-start.js";
import { useStore } from "../../../store.js";
import { SidePanelCloseButton } from "../../sessions/components/side-panel-close-button.js";
import { useProcesses, useProcessOutput } from "../api/queries.js";
import { useStickToBottom } from "../hooks/use-stick-to-bottom.js";
import { findListedProcess } from "../lib/listed-process.js";

interface Props {
  agentId: string;
  outputKey: string;
}

export function DockedProcessOutputPanel({ agentId, outputKey }: Props) {
  const setDock = useStore((s) => s.setDock);
  /* UNIT_BOUNDARY_DESCRIPTION: Back returns to the docked processes on a desktop, and on a phone when the output was opened from them (the agent menu's Processes); otherwise a phone keeps the list in its sections screen, which closing the dock shows again. */
  const desktop = useIsDesktop();
  const fromDockedList = useStore(
    (s) => s.dock?.kind === "process-output" && s.dock.fromDockedList === true,
  );
  const { data: list, isPending } = useProcesses(agentId, {
    enabled: true,
    poll: false,
  });
  const listed = useMemo(
    () => findListedProcess(list, outputKey),
    [list, outputKey],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockedPanelHeader className="pl-2">
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label="Back to processes"
          tooltip="Back to processes"
          onClick={() =>
            setDock(
              desktop || fromDockedList ? { kind: "processes", agentId } : null,
            )
          }
        >
          <ArrowLeft size={16} />
        </Button>
        <div className="flex min-w-0 flex-1 flex-col">
          <TruncateStart
            className="font-mono text-sm font-medium text-foreground"
            title={listed?.command}
          >
            {listed?.command ?? "Output"}
          </TruncateStart>
          {listed?.outputPath && (
            <TruncateStart
              className="font-mono text-2xs text-muted-foreground"
              title={listed.outputPath}
            >
              {listed.outputPath}
            </TruncateStart>
          )}
        </div>
        {listed && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {listed.status}
          </span>
        )}
        <SidePanelCloseButton onClose={() => setDock(null)} />
      </DockedPanelHeader>
      {listed ? (
        <OutputBody
          agentId={agentId}
          outputKey={outputKey}
          running={listed.running}
        />
      ) : isPending ? (
        <CenteredSpinner />
      ) : (
        <Notice text="This process is no longer listed." />
      )}
    </div>
  );
}

function OutputBody({
  agentId,
  outputKey,
  running,
}: {
  agentId: string;
  outputKey: string;
  running: boolean;
}) {
  const { data, isPending, isError } = useProcessOutput(
    agentId,
    outputKey,
    running,
  );
  const bodyRef = useRef<HTMLPreElement>(null);
  const onScroll = useStickToBottom(bodyRef, data?.text);

  if (!data) {
    if (isError) return <Notice text="This output can't be read." />;
    if (isPending) return <CenteredSpinner />;
    return null;
  }
  return (
    <>
      {data.truncated && (
        <p className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
          Showing the last {PROCESS_OUTPUT_MAX_BYTES / 1024} KiB.
        </p>
      )}
      <pre
        ref={bodyRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-xs text-foreground"
      >
        {data.text || (
          <span className="text-muted-foreground">No output yet.</span>
        )}
      </pre>
    </>
  );
}

function CenteredSpinner() {
  return (
    <div className="flex flex-1 items-center justify-center">
      <Spinner size={18} />
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return <p className="px-4 py-5 text-sm text-muted-foreground">{text}</p>;
}
