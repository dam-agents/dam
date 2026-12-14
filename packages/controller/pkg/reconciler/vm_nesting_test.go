package reconciler

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_OVERVIEW: nesting is asked for per Agent, through the nestedVirtualization the Agent's Backend still carries, or for every agent at once through controller.agent.harnessTemplateDefaults.nestedVirtualization, and granted per machine. The controller forwards the ask to the owner's runner only on an install that lets runners nest, leaves every other machine of that runner without it, and tells the owner on the NestedVirtualization condition whether the machine got it.

func nestingAgent() *apiv1.Agent {
	agent := vmAgentCR()
	agent.Spec.Backend = &apiv1.Backend{Type: "vm", VM: &apiv1.VMBackend{NestedVirtualization: true}}
	return agent
}

// TEST_SCENARIO: an install that does not let runners nest never sends the ask on, so a runner it rendered without the nesting flag is never asked for what it cannot give. The owner who asked still hears why the machine boots without it.
func TestAnAgentAskingToNestOnAnInstallThatForbidsItIsToldWhy(t *testing.T) {
	agent := nestingAgent()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(context.Background(), agent))

	assert.False(t, node.spec("my-agent").NestedVirtualization)
	cond := getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization)
	require.NotNil(t, cond)
	assert.Equal(t, metav1.ConditionFalse, cond.Status)
	assert.Equal(t, "NotAllowedByInstall", cond.Reason)
}

// TEST_SCENARIO: on an install that lets runners nest, the Agent's ask reaches its machine, and the condition follows what the runner reports: not yet while the machine has not booted with it, Enabled once it has, and NodeCannotNest when the runner booted it without, because the node's KVM does not allow nesting.
func TestAnAgentAskingToNestGetsItWhereTheRunnerGrantsIt(t *testing.T) {
	agent := nestingAgent()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.NestedVirtualization = true
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.True(t, node.spec("my-agent").NestedVirtualization)

	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true, Nested: true})
	require.NoError(t, r.Reconcile(context.Background(), agent))
	cond := getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization)
	require.NotNil(t, cond)
	assert.Equal(t, metav1.ConditionTrue, cond.Status)
	assert.Equal(t, "Enabled", cond.Reason)

	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true})
	require.NoError(t, r.Reconcile(context.Background(), agent))
	cond = getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization)
	assert.Equal(t, metav1.ConditionFalse, cond.Status)
	assert.Equal(t, "NodeCannotNest", cond.Reason)
}

// TEST_SCENARIO: an Agent that does not ask gets no nesting even on an install that allows it, so its siblings' choice never reaches its machine, and it carries no NestedVirtualization condition at all. One that stops asking loses the condition with the nesting.
func TestAnAgentThatDoesNotAskNeitherNestsNorCarriesTheCondition(t *testing.T) {
	agent := nestingAgent()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.NestedVirtualization = true
	require.NoError(t, r.Reconcile(context.Background(), agent))
	require.NotNil(t, getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization))

	agent.Spec.Backend.VM = nil
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.False(t, node.spec("my-agent").NestedVirtualization)
	assert.Nil(t, getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization))
}

// TEST_SCENARIO: an install that turns nesting on in harnessTemplateDefaults asks for it on every vm agent, so an Agent that never set the field still gets it on its machine, and its owner sees the condition like one who asked.
func TestTheTemplateDefaultAsksToNestForAnAgentThatDoesNotSetIt(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.NestedVirtualization = true
	r.config.HarnessTemplateDefaults.NestedVirtualization = true
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.True(t, node.spec("my-agent").NestedVirtualization)

	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true, Nested: true})
	require.NoError(t, r.Reconcile(context.Background(), agent))
	cond := getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization)
	require.NotNil(t, cond)
	assert.Equal(t, "Enabled", cond.Reason)
}

// TEST_SCENARIO: the template default is only an ask, so on an install whose runners may not nest it reaches no machine, and every vm agent is told why instead.
func TestTheTemplateDefaultOnAnInstallThatForbidsNestingIsToldWhy(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.HarnessTemplateDefaults.NestedVirtualization = true
	require.NoError(t, r.Reconcile(context.Background(), agent))

	assert.False(t, node.spec("my-agent").NestedVirtualization)
	cond := getCondition(t, r, "my-agent", apiv1.ConditionNestedVirtualization)
	require.NotNil(t, cond)
	assert.Equal(t, "NotAllowedByInstall", cond.Reason)
}
