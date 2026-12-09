// TEST_OVERVIEW: a machine takes only its owner's Secrets, loses a Secret whose ref was refused, and names the kill when its runner was OOM-killed; its Secrets are read in two rounds so the list is one call.
package reconciler

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes/fake"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_SCENARIO: a secretRef names a Secret by name alone, in the namespace that holds every owner's credentials and every runner's token, and all of its keys land in the guest's environment. A Secret labelled with the Agent's own owner is honoured; one with another owner's label, with no owner label at all, or one the platform manages is refused: the machine is still ensured, without any of its values, and the reconcile reports the refusal.
func TestAVMAgentTakesOnlyItsOwnersSecret(t *testing.T) {
	for name, labels := range map[string]map[string]string{
		"theirs":    {envoyOwnerLabel: "someone-else"},
		"unlabeled": nil,
		"managed":   {envoyOwnerLabel: testOwner, envoyManagedByLabel: "api-server"},
		"runner":    {envoyOwnerLabel: testOwner, "app.kubernetes.io/component": vmRunnerComponent},
		"gateway":   {envoyOwnerLabel: testOwner, "app.kubernetes.io/component": ownerGatewayComponent, LabelRole: RoleGateway},
		"emptyBy":   {envoyOwnerLabel: testOwner, envoyManagedByLabel: ""},
	} {
		t.Run(name, func(t *testing.T) {
			agent := vmAgentCR()
			agent.Spec.SecretRef = name
			r, node, _ := setupVMReconciler(t, agent)
			envSecret(t, r, name, labels)
			err := r.Reconcile(context.Background(), agent)
			require.Error(t, err)
			assert.Contains(t, err.Error(), "secretRef "+name)
			assert.NotContains(t, err.Error(), "s3cr3t-value", "the refusal names the Secret, never its contents")
			assert.NotEmpty(t, node.spec("my-agent").Image, "the machine is still ensured, only without the refused Secret")
			for _, v := range node.spec("my-agent").Env {
				assert.NotEqual(t, "s3cr3t-value", v)
			}
		})
	}
}

// TEST_SCENARIO: an agent already ran with a Secret its owner does not hold — written before the check existed. Refusing the reconcile alone would leave that environment on the workload; the refusal must take it off. A machine ensured with the Secret is ensured again without it.
func TestARefusedSecretRefIsTakenOffAMachineThatHadIt(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.SecretRef = "theirs"
	r, node, _ := setupVMReconciler(t, agent)
	envSecret(t, r, "theirs", map[string]string{envoyOwnerLabel: testOwner})
	require.NoError(t, r.Reconcile(context.Background(), agent))
	require.Equal(t, "s3cr3t-value", node.spec("my-agent").Env["SECRET_TOKEN"])

	sec := getSecret(t, r, "theirs")
	sec.Labels[envoyOwnerLabel] = "someone-else"
	_, err := r.client.CoreV1().Secrets("test-agents").Update(context.Background(), sec, metav1.UpdateOptions{})
	require.NoError(t, err)

	err = r.Reconcile(context.Background(), agent)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "secretRef theirs")
	assert.NotContains(t, node.spec("my-agent").Env, "SECRET_TOKEN")
}

// TEST_SCENARIO: the OOM kill of an owner's runner was reported only on the agents whose runner reason happened to be MachineNotReady, so an agent the restarted runner refused room, or one carrying a reason of its own, told its owner about that consequence and never about the kill — and the OOM notice and the Slack alert read nothing else. Every agent whose machine was running when the kill happened now names it for the episode that follows, from the runner pod's last termination and the state the agent was last published in; a reason the runner gives for this machine alone — its boot, its image, the kernel's kill of its VMM — still outranks the pod's, since the pod's kill is no account of what this machine did afterwards.
func TestEveryAgentOfAnOOMKilledRunnerNamesTheKill(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	killed := time.Now().Add(-time.Minute).Truncate(time.Second)
	// TEST_SCENARIO: the agent's machine was up when the kill landed, so its start and its condition both predate it.
	require.NoError(t, patchAgentAnnotations(ctx, r.dynamic, "test-agents", agent.Name, map[string]*string{
		annMachineUp: new(killed.Add(-time.Hour).UTC().Format(time.RFC3339Nano)),
	}))
	require.NoError(t, updateAgentStatus(ctx, r.dynamic, "test-agents", agent.Name, func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionAgentPodReady, true, "PodReady", "", "", agent.Generation)
		setConditionTime(s, apiv1.ConditionAgentPodReady, killed.Add(-time.Hour))
	}))
	killTheRunnerForMemory(t, r, killed)

	reason := func() string { return getCondition(t, r, agent.Name, apiv1.ConditionAgentPodReady).Reason }
	// TEST_SCENARIO: each publish reads the condition the last one wrote, as a reconciler working from the API would.
	publish := func(st vmrunner.MachineStatus) {
		require.NoError(t, r.publishVMReadiness(ctx, getAgent(t, r, agent.Name), st, true))
	}

	publish(vmrunner.MachineStatus{State: vmrunner.StateStopped, Reason: vmrunner.ReasonOutOfCapacity, Message: "room for one of two machines"})
	assert.Equal(t, apiv1.ReasonRunnerOutOfMemory, reason(), "an agent refused room after the kill")

	// TEST_SCENARIO: the running machine's own death is a finer answer than the pod's kill, so the pod's does not replace it.
	publish(vmrunner.MachineStatus{State: vmrunner.StateStarting, Reason: vmrunner.ReasonOOMKilled, Message: "the kernel killed the machine's VMM"})
	assert.Equal(t, vmrunner.ReasonOOMKilled, reason(), "a machine the kernel killed on its own")

	publish(vmrunner.MachineStatus{State: vmrunner.StateRunning, Ready: true})
	assert.Equal(t, "PodReady", reason(), "an agent that is up again: the notice reads a reason published while it is down")
	// TEST_SCENARIO: the agent answered after the kill, so the episode it opened is over for it: a failure that follows is its own.
	publish(vmrunner.MachineStatus{State: vmrunner.StateStopped, Reason: vmrunner.ReasonSeccompKilled, Message: "the machine's VMM made a call its seccomp filter forbids"})
	assert.Equal(t, vmrunner.ReasonSeccompKilled, reason(), "a seccomp kill after the agent had been up since the kill")
}

// TEST_SCENARIO: every reconcile of a waking vm agent prepares its owner's runner before it sends the machine spec, and both read Secrets: the runner's token and certificate, and the agent's leaf. Read one after another they were four serial reads; the token and certificate are read side by side, and the leaf beside the runner, so the API server's latency is paid twice.
func TestAMachinesSecretsAreReadInTwoRounds(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))
	const delay = 200 * time.Millisecond
	r.client = slowSecretsClient{r.client.(*fake.Clientset), delay}

	started := time.Now()
	_, reached, _, err := r.reconcileVMAgent(ctx, agent, agentOwnerRef(agent), "10.96.42.42", true, nil)
	elapsed := time.Since(started)

	require.NoError(t, err)
	assert.True(t, reached)
	assert.Equal(t, "MITM-CA", node.spec("my-agent").CACert)
	assert.Less(t, elapsed, 3*delay, "the Secrets were read in more than two rounds")
}

// TEST_SCENARIO: a sleeping agent whose owner's runner is scaled to zero still validates its secretRef and publishes Reconciled=False/ReconcileError on a refusal, without waking the runner.
func TestASleepingVMAgentWithScaledDownRunnerStillRefusesUnownedSecretRef(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	agent.Spec.SecretRef = "theirs"
	agent.Annotations[annStopRequested] = time.Now().UTC().Format(time.RFC3339)
	r, _, _ := setupVMReconciler(t, agent)
	envSecret(t, r, "theirs", map[string]string{envoyOwnerLabel: "someone-else"})
	scaleRunnerToZero(t, r)

	err := r.Reconcile(ctx, agent)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "secretRef theirs")
	assert.Equal(t, int32(0), runnerReplicas(t, r), "refusing a sleeping agent's secretRef must not wake the runner")

	reconciled := getCondition(t, r, agent.Name, apiv1.ConditionReconciled)
	require.NotNil(t, reconciled)
	assert.Equal(t, metav1.ConditionFalse, reconciled.Status)
	assert.Equal(t, "ReconcileError", reconciled.Reason)
}

// TEST_SCENARIO: a settled running agent sits out most drift passes, so a change to the Secret its secretRef or imagePullSecretRef names reaches it through the owned-Secret watch instead: the running agents that name the Secret are handed over, a sleeping one and one naming another Secret are not, and an owner gateway's Secret reaches every running agent of its owner.
func TestASecretChangeReachesTheRunningAgentsThatReadIt(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.SecretRef = "my-env"
	r, _, _ := setupVMReconciler(t, agent)
	asleep := agent.DeepCopy()
	asleep.Name = "asleep-agent"
	other := agent.DeepCopy()
	other.Name = "other-agent"
	other.Spec.SecretRef = "other-env"
	pull := agent.DeepCopy()
	pull.Name = "pull-agent"
	pull.Spec.SecretRef = ""
	pull.Spec.ImagePullSecretRef = "my-env"
	createAgents(t, r, asleep, other, pull)
	startAgentCache(t, r)
	r.vmRunning.Store("my-agent", true)
	r.vmRunning.Store("asleep-agent", false)
	r.vmRunning.Store("other-agent", true)
	r.vmRunning.Store("pull-agent", true)

	secret := &metav1.ObjectMeta{Name: "my-env", Labels: map[string]string{envoyOwnerLabel: testOwner}}
	assert.ElementsMatch(t, []string{"my-agent", "pull-agent"}, r.SecretHolders(secret))

	selector, err := labels.Parse(OwnedSecretSelector)
	require.NoError(t, err)
	assert.True(t, selector.Matches(labels.Set(secret.Labels)), "the owned-Secret watch selects a secretRef labelled with its owner")

	// TEST_SCENARIO: a served machine's MITM CA comes from the owner gateway's leaf Secret, labelled by cert-manager from the leaf Certificate's template; that Secret is in the watch's selection and reaches every running agent of the owner.
	leaf := buildOwnerLeafCertificate(testOwner, r.config, nil, nil)
	ca := &metav1.ObjectMeta{Name: leaf.Spec.SecretName, Labels: leaf.Spec.SecretTemplate.Labels}
	assert.True(t, selector.Matches(labels.Set(ca.Labels)), "the owned-Secret watch selects the owner gateway's leaf Secret")
	assert.ElementsMatch(t, []string{"my-agent", "other-agent", "pull-agent"}, r.SecretHolders(ca))
}

// TEST_SCENARIO: a pull Secret may carry no owner label — the chart's per-template ones and the install's defaults do not — and an ownerless Secret is honoured for any agent, so a change to one cannot be found through its owner: it reaches every running agent whose imagePullSecretRef names it, of any owner, and a name the install lists as a default reaches every running agent. A sleeping agent reads its pull Secret when it wakes, and a running one naming another Secret is left alone.
func TestAPullSecretChangeReachesEveryRunningAgentThatReadsIt(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.ImagePullSecretRef = "shared-pull"
	r, _, _ := setupVMReconciler(t, agent)
	otherOwners := agent.DeepCopy()
	otherOwners.Name = "other-agent"
	otherOwners.Labels[envoyOwnerLabel] = "someone-else"
	otherOwners.Spec.ImagePullSecretRef = "own-pull"
	asleep := agent.DeepCopy()
	asleep.Name = "asleep-agent"
	createAgents(t, r, otherOwners, asleep)
	startAgentCache(t, r)
	r.vmRunning.Store("my-agent", true)
	r.vmRunning.Store("other-agent", true)
	r.vmRunning.Store("asleep-agent", false)

	assert.Equal(t, []string{"my-agent"}, r.PullSecretHolders("shared-pull"))
	assert.Equal(t, []string{"other-agent"}, r.PullSecretHolders("own-pull"), "an ownerless pull Secret is honoured for every owner, so another owner's agent naming it is reached too")

	r.config.AgentBase.ImagePullSecrets = []string{"install-pull"}
	assert.ElementsMatch(t, []string{"my-agent", "other-agent"}, r.PullSecretHolders("install-pull"))
	assert.Equal(t, []string{"my-agent"}, r.PullSecretHolders("shared-pull"), "a default the Secret is not leaves the answer as it was")
}
