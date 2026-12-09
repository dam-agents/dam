package reconciler

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

func TestReclaimedPeerStaysDownUnderTheActivityItWasReclaimedUnder(t *testing.T) {
	stamp := time.Now().UTC()
	ann := map[string]string{
		annLastActivity: stamp.Add(-10 * time.Minute).Format(time.RFC3339),
		annReclaimedAt:  stamp.Format(time.RFC3339),
	}
	assert.False(t, shouldRun(ann, time.Hour, stamp), "reclaimed peer must not restart on its spent activity stamp")

	ann[annLastActivity] = stamp.Add(time.Second).Format(time.RFC3339)
	assert.True(t, shouldRun(ann, time.Hour, stamp.Add(time.Second)), "a newer bump must revive a reclaimed peer")
}

func TestReclaimEligibility(t *testing.T) {
	now := time.Now().UTC()
	idle := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }

	cases := []struct {
		name        string
		annotations map[string]string
		timeout     time.Duration
		eligible    bool
	}{
		{"unattended and past the floor", map[string]string{annLastActivity: idle(10 * time.Minute)}, time.Hour, true},
		{"inside the idle floor", map[string]string{annLastActivity: idle(time.Minute)}, time.Hour, false},
		{"never-hibernate declares always run", map[string]string{annLastActivity: idle(time.Hour)}, 0, false},
		{"attached session", map[string]string{annLastActivity: idle(10 * time.Minute), annActiveSession: "true"}, time.Hour, false},
		{"waiting on its sub-agents", map[string]string{annLastActivity: idle(10 * time.Minute), annInvocationsActive: "true"}, time.Hour, false},
		{"invocation target with a blocked driver", map[string]string{annLastActivity: idle(10 * time.Minute), annSweepable: "true"}, time.Hour, false},
		{"already hard-stopped", map[string]string{annLastActivity: idle(10 * time.Minute), annStopRequested: "now"}, time.Hour, false},
		{"no activity stamp fails open", map[string]string{}, time.Hour, false},
		{"unparseable stamp fails open", map[string]string{annLastActivity: "not-a-time"}, time.Hour, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, ok := reclaimEligible(&apiv1.Agent{ObjectMeta: metav1.ObjectMeta{Annotations: tc.annotations}}, tc.timeout, now, reclaimIdleFloor)
			assert.Equal(t, tc.eligible, ok)
		})
	}
}

// TEST_SCENARIO: a reclaim puts an awake idle agent to sleep after the agent's own reconcile read it, so that pass still reads the agent as one that should run. The pass must not record the agent up again over the reclaim, on its own gateway or on its owner gateway alike, or its next pass reads the record and starts the machine the reclaim stopped.
func TestAReclaimDuringAPassKeepsTheAgentAsleep(t *testing.T) {
	for name, setup := range map[string]func(t *testing.T) (*AgentReconciler, *fakeNode, *apiv1.Agent){
		"own gateway": func(t *testing.T) (*AgentReconciler, *fakeNode, *apiv1.Agent) {
			agent := vmAgentCR()
			r, node, _ := setupVMReconciler(t, agent)
			require.NoError(t, r.Reconcile(context.Background(), agent))
			return r, node, agent
		},
		"owner gateway": servedVMReconciler,
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			r, node, _ := setup(t)
			setAgentActivity(t, r, "my-agent", 4*time.Minute)
			stale := getAgent(t, r, "my-agent")
			require.True(t, node.spec("my-agent").Running)

			freed, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
			require.NoError(t, err)
			require.Equal(t, 1, freed)

			require.NoError(t, r.Reconcile(ctx, stale))
			up, err := r.gatewayDesiredUp(ctx, "my-agent")
			require.NoError(t, err)
			assert.False(t, up, "the pass that read the agent before the reclaim recorded it up again")

			require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
			assert.False(t, node.spec("my-agent").Running, "the next pass started the machine the reclaim stopped")
		})
	}
}
