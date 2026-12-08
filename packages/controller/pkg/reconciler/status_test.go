package reconciler

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

func TestUpdateAgentStatus_PublishesCondition(t *testing.T) {
	u, err := agentToUnstructured(&apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent", Namespace: "test-agents"},
	})
	require.NoError(t, err)
	dyn := newFakeDynamic(u)

	require.NoError(t, updateAgentStatus(context.Background(), dyn, "test-agents", "my-agent", func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReady, true, "AllPodsReady", "PodsNotReady", "", 2)
		s.ObservedGeneration = 2
	}))

	got := getAgentFrom(t, dyn, "my-agent")
	require.Len(t, got.Status.Conditions, 1)
	assert.Equal(t, apiv1.ConditionReady, got.Status.Conditions[0].Type)
	assert.Equal(t, metav1.ConditionTrue, got.Status.Conditions[0].Status)
}

func TestUpdateAgentStatus_ReconcileError(t *testing.T) {
	u, err := agentToUnstructured(&apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent", Namespace: "test-agents"},
	})
	require.NoError(t, err)
	dyn := newFakeDynamic(u)

	require.NoError(t, updateAgentStatus(context.Background(), dyn, "test-agents", "my-agent", func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReconciled, false, "Reconciled", "ReconcileError", "boom", 0)
	}))

	got := getAgentFrom(t, dyn, "my-agent")
	require.Len(t, got.Status.Conditions, 1)
	assert.Equal(t, metav1.ConditionFalse, got.Status.Conditions[0].Status)
	assert.Equal(t, "boom", got.Status.Conditions[0].Message)
}

func TestUpdateAgentStatus_NoOpWhenUnchanged(t *testing.T) {
	u, err := agentToUnstructured(&apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent", Namespace: "test-agents"},
	})
	require.NoError(t, err)
	dyn := newFakeDynamic(u)

	mutate := func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReady, false, "AllPodsReady", "PodsNotReady", "", 1)
		s.ObservedGeneration = 1
	}
	require.NoError(t, updateAgentStatus(context.Background(), dyn, "test-agents", "my-agent", mutate))
	rv1 := getAgentFrom(t, dyn, "my-agent").ResourceVersion

	require.NoError(t, updateAgentStatus(context.Background(), dyn, "test-agents", "my-agent", mutate))
	assert.Equal(t, rv1, getAgentFrom(t, dyn, "my-agent").ResourceVersion, "redundant status update must not write")
}

func TestSetBackoffExceeded_StampsTerminalCondition(t *testing.T) {
	u, err := agentToUnstructured(&apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent", Namespace: "test-agents"},
	})
	require.NoError(t, err)
	dyn := newFakeDynamic(u)
	r := NewAgentReconciler(nil, dyn, newFakeMetadata(nil, dyn), &config.Config{Namespace: "test-agents"})

	r.SetBackoffExceeded(context.Background(), "my-agent",
		fmt.Errorf("gateway Service ClusterIP not yet assigned"))

	got := getAgentFrom(t, dyn, "my-agent")
	require.Len(t, got.Status.Conditions, 1)
	c := got.Status.Conditions[0]
	assert.Equal(t, apiv1.ConditionReconciled, c.Type)
	assert.Equal(t, metav1.ConditionFalse, c.Status)
	assert.Equal(t, "BackoffLimitExceeded", c.Reason)
	assert.Contains(t, c.Message, "gateway Service ClusterIP not yet assigned")

	r.SetBackoffExceeded(context.Background(), "my-agent",
		fmt.Errorf("gateway Service ClusterIP not yet assigned"))
	again := getAgentFrom(t, dyn, "my-agent")
	require.Len(t, again.Status.Conditions, 1)
	assert.Equal(t, c.Message, again.Status.Conditions[0].Message, "a retry that fails the same way must not change the status, or its watch event requeues the Agent around the backoff")
}

func TestSetError_DoesNotDowngradeBackoffExceeded(t *testing.T) {
	u, err := agentToUnstructured(&apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent", Namespace: "test-agents"},
	})
	require.NoError(t, err)
	dyn := newFakeDynamic(u)
	r := NewAgentReconciler(nil, dyn, newFakeMetadata(nil, dyn), &config.Config{Namespace: "test-agents"})

	r.SetBackoffExceeded(context.Background(), "my-agent", fmt.Errorf("boom"))
	_ = r.setError(context.Background(), "my-agent", "still failing")

	got := getAgentFrom(t, dyn, "my-agent")
	require.Len(t, got.Status.Conditions, 1)
	assert.Equal(t, "BackoffLimitExceeded", got.Status.Conditions[0].Reason, "setError must not downgrade BackoffLimitExceeded")
}

func TestUpdateAgentStatus_NotFound(t *testing.T) {
	dyn := newFakeDynamic()
	err := updateAgentStatus(context.Background(), dyn, "test-agents", "missing", func(s *apiv1.AgentStatus) {
		s.ObservedGeneration = 1
	})
	assert.Error(t, err)
}

// TEST_SCENARIO: a VM runner behind a proxy that answers errors with a large HTML page. The page reaches the Agent's condition capped, so the status stays writable under the API server's 32 KiB message limit.
func TestSetStatusCondition_CapsMessage(t *testing.T) {
	var s apiv1.AgentStatus
	page := "502 Bad Gateway: <html>" + strings.Repeat("é", 50000)
	setStatusCondition(&s, apiv1.ConditionAgentPodReady, false, "PodReady", "NotReady", page, 1)
	msg := s.Conditions[0].Message
	assert.LessOrEqual(t, len(msg), conditionMessageMax+len("…"))
	assert.True(t, strings.HasPrefix(msg, "502 Bad Gateway: <html>é"))
	assert.True(t, utf8.ValidString(msg))
}
