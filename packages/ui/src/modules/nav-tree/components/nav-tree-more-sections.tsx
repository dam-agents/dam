import type { ReactNode } from "react";
import { match } from "ts-pattern";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { cn } from "@/lib/utils";

import { useToggleSet } from "../../../hooks/use-toggle-set.js";
import { useSchedules } from "../../schedules/api/queries.js";
import {
  type EarlierItem,
  type MoreEntry,
  type MoreSections,
  strongestMark,
} from "../lib/more-list.js";
import { ACTION_COLUMN, AVATAR_COLUMN, TREE_LINE } from "./nav-tree-columns.js";
import { NavTreeMark } from "./nav-tree-mark.js";
import { type MoreRowActions, NavTreeMoreRow } from "./nav-tree-more-row.js";

function SectionHead({ label, count }: { label: string; count: number }) {
  return (
    <div
      className={cn(
        TREE_LINE,
        "px-4 pt-2.5 pb-1 font-mono text-2xs tracking-widest text-muted-foreground uppercase",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className={ACTION_COLUMN}>{count}</span>
    </div>
  );
}

function ScheduleRuns({
  name,
  runs,
  open,
  onToggle,
  children,
}: {
  name: string;
  runs: readonly MoreEntry[];
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        data-testid="nav-tree-more-runs"
        className={cn(
          TREE_LINE,
          "h-8 w-full min-w-0 px-4 text-left transition-colors hover:bg-muted/60",
          FOCUS_RING,
        )}
      >
        <span className={AVATAR_COLUMN}>
          <NavTreeMark mark={strongestMark(runs)} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">
          {name}
        </span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {runs.length} runs
        </span>
        <span aria-hidden className={ACTION_COLUMN} />
      </button>
      {open && children}
    </>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the sections of the "more" list: Running now,
 * then Earlier, each with its count. In Earlier the runs of one schedule show
 * as one row with the schedule's name and the number of runs, and a click
 * unfolds them in place.
 */
export function NavTreeMoreSections({
  agentId,
  sections,
  shared,
  actions,
}: {
  agentId: string;
  sections: MoreSections;
  shared: boolean;
  actions: MoreRowActions;
}) {
  const unfolded = useToggleSet<string>();
  const schedules = useSchedules(agentId).data;
  const scheduleName = (scheduleId: string, runs: readonly MoreEntry[]) =>
    schedules?.find((schedule) => schedule.id === scheduleId)?.name ??
    runs[0]?.session.title ??
    "Schedule";
  const row = (entry: MoreEntry, child = false) => (
    <NavTreeMoreRow
      key={entry.session.sessionId}
      entry={entry}
      shared={shared}
      child={child}
      actions={actions}
    />
  );
  const earlierItem = (item: EarlierItem) =>
    match(item)
      .with({ kind: "session" }, ({ entry }) => row(entry))
      .with({ kind: "runs" }, ({ scheduleId, runs }) => (
        <ScheduleRuns
          key={`runs:${scheduleId}`}
          name={scheduleName(scheduleId, runs)}
          runs={runs}
          open={unfolded.selected.has(scheduleId)}
          onToggle={() => unfolded.toggle(scheduleId)}
        >
          {runs.map((entry) => row(entry, true))}
        </ScheduleRuns>
      ))
      .exhaustive();

  return (
    <>
      {sections.running.length > 0 && (
        <section aria-label="Running now" data-testid="nav-tree-more-running">
          <SectionHead label="Running now" count={sections.running.length} />
          {sections.running.map((entry) => row(entry))}
        </section>
      )}
      {sections.earlier.length > 0 && (
        <section aria-label="Earlier" data-testid="nav-tree-more-earlier">
          <SectionHead label="Earlier" count={sections.earlierCount} />
          {sections.earlier.map(earlierItem)}
        </section>
      )}
    </>
  );
}
