package v1

// UNIT_BOUNDARY_DESCRIPTION: the labels and annotations shared between the PostgreSQL agent store and the reconciler.
const (
	LabelOwner    = "agent-platform.ai/owner"
	LabelTemplate = "agent-platform.ai/template"

	AnnLastActivity    = "agent-platform.ai/last-activity"
	AnnActiveSession   = "agent-platform.ai/active-session"
	AnnStopRequested   = "agent-platform.ai/stop-requested"
	AnnDisabled        = "agent-platform.ai/disabled"
	AnnReclaimedAt     = "agent-platform.ai/reclaimed-at"
	AnnRollRev         = "agent-platform.ai/roll-rev"
	AnnRestricted      = "agent-platform.ai/restricted"
	AnnMachineUp       = "agent-platform.ai/machine-up-at"
	AnnMachineDown     = "agent-platform.ai/machine-down-at"
	AnnMemoryWaitUntil = "agent-platform.ai/memory-wait-until"
	AnnRunnerOOMKill   = "agent-platform.ai/runner-oom-kill"
	AnnRunnerOOMDone   = "agent-platform.ai/runner-oom-over"
)
