package reconciler

import (
	"time"

	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

const (
	annActiveSession   = apiv1.AnnActiveSession
	annLastActivity    = apiv1.AnnLastActivity
	annStopRequested   = apiv1.AnnStopRequested
	annReclaimedAt     = apiv1.AnnReclaimedAt
	annMemoryWaitUntil = apiv1.AnnMemoryWaitUntil
)

func shouldRun(annotations map[string]string, idleTimeout time.Duration, now time.Time) bool {
	if annotations[annStopRequested] != "" {
		return false
	}
	if idleTimeout <= 0 {
		return true
	}
	if annotations[annActiveSession] == "true" {
		return true
	}
	last := annotations[annLastActivity]
	if last == "" {
		return true
	}
	t, err := time.Parse(time.RFC3339, last)
	if err != nil {
		return true
	}
	if r, err := time.Parse(time.RFC3339, annotations[annReclaimedAt]); err == nil && !t.After(r) {
		return false
	}
	return now.Sub(t) <= idleTimeout
}

// UNIT_BOUNDARY_DESCRIPTION: the idle window an Agent hibernates after: its own override, else the chart-wide default. An ordinary Agent is not offered the setting, so it reads the install's default; an Environment carries the idle timeout its owning Agent gave it, and one that carries an override anyway — a Template or starter kit seed — honours it.
func effectiveIdleTimeout(override *metav1.Duration, base config.AgentBase) time.Duration {
	if override != nil {
		return override.Duration
	}
	return base.VMIdleTimeout.AsDuration()
}

// UNIT_BOUNDARY_DESCRIPTION: the reason a condition of the status carries, or none when the status has no such condition.
func readReason(conds []metav1.Condition, condType string) string {
	if cond := apimeta.FindStatusCondition(conds, condType); cond != nil {
		return cond.Reason
	}
	return ""
}
