package reconciler

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	metadatafake "k8s.io/client-go/metadata/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// TEST_OVERVIEW: the shared-host gateway config lives under names that only controllers rendering gateways for the shared ext-authz Service write. A controller older than that, rolled back to and forward again, writes the legacy names, so it can never replace the files a labelled pod mounts. The legacy objects are mirrored or deleted by this controller, never mounted by a labelled pod.

// TEST_SCENARIO: an agent's own gateway mounts the bootstrap ConfigMap under the new name, and the ConfigMap the controller writes carries that name, so an older controller's writes under the legacy name never reach a labelled pod.
func TestGatewayNames_OwnGatewayMountsTheNewBootstrapName(t *testing.T) {
	require.NotEqual(t, EnvoyBootstrapName("my-instance"), legacyEnvoyBootstrapName("my-instance"))
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	var mounted []string
	for _, v := range ss.Spec.Template.Spec.Volumes {
		if v.ConfigMap != nil {
			mounted = append(mounted, v.ConfigMap.Name)
		}
	}
	assert.Equal(t, []string{EnvoyBootstrapName("my-instance")}, mounted)

	cm, err := BuildEnvoyBootstrapConfigMap("my-instance", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NoError(t, err)
	assert.Equal(t, EnvoyBootstrapName("my-instance"), cm.Name)
}

// TEST_SCENARIO: the move to the owner gateway deletes the agent's own bootstrap under both names, so the one an older controller wrote is not left behind.
func TestGatewayNames_TheMoveToTheOwnerGatewayDeletesBothBootstraps(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	_, err := r.client.CoreV1().ConfigMaps(ns).Create(ctx, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: legacyEnvoyBootstrapName("my-agent"), Namespace: ns, Labels: map[string]string{LabelAgent: "my-agent"}}}, metav1.CreateOptions{})
	require.NoError(t, err)
	serveOwnerGateway(t, r)
	for range 3 {
		require.NoError(t, r.Reconcile(ctx, agent))
	}
	require.Equal(t, "true", getService(t, r, GatewayName("my-agent")).Annotations[annOwnerGatewayServed])
	for _, name := range []string{EnvoyBootstrapName("my-agent"), legacyEnvoyBootstrapName("my-agent")} {
		_, err := r.client.CoreV1().ConfigMaps(ns).Get(ctx, name, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s is deleted", name)
	}
}

// TEST_SCENARIO: an operator's ConfigMap under the legacy bootstrap name carries none of the agent's label, so the move to the owner gateway leaves it as it was; the labelled one an older controller wrote is deleted by the test above.
func TestGatewayNames_TheMoveLeavesAForeignConfigMapAtTheLegacyBootstrapName(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	foreign := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: legacyEnvoyBootstrapName("my-agent"), Namespace: ns, Labels: map[string]string{"app.kubernetes.io/name": "operator"}},
		Data:       map[string]string{"envoy.yaml": "the operator's own"},
	}
	_, err := r.client.CoreV1().ConfigMaps(ns).Create(ctx, foreign, metav1.CreateOptions{})
	require.NoError(t, err)
	serveOwnerGateway(t, r)
	for range 3 {
		require.NoError(t, r.Reconcile(ctx, agent))
	}
	require.Equal(t, "true", getService(t, r, GatewayName("my-agent")).Annotations[annOwnerGatewayServed])
	kept, err := r.client.CoreV1().ConfigMaps(ns).Get(ctx, legacyEnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "an operator's ConfigMap under the legacy bootstrap name survives")
	assert.Equal(t, foreign.Data, kept.Data)
}

// TEST_SCENARIO: the owner gateway's Deployment mounts its files, and the resolver's one file, from the Secret under the new name and from no other.
func TestGatewayNames_TheOwnerDeploymentMountsTheNewFilesName(t *testing.T) {
	dep := buildOwnerGatewayDeployment(testOwner, testConfig, nil, 1)
	files := ownerGatewayFilesName(testConfig.ReleaseName, testOwner)
	require.NotEqual(t, files, ownerGatewayName(testConfig.ReleaseName, testOwner))
	var mounted []string
	for _, v := range dep.Spec.Template.Spec.Volumes {
		if v.Secret != nil && v.Secret.SecretName != ownerGatewayName(testConfig.ReleaseName, testOwner)+ownerGatewayLeafSuffix {
			mounted = append(mounted, v.Secret.SecretName)
		}
	}
	assert.Equal(t, []string{files, files}, mounted)
	assert.Equal(t, files, buildOwnerGatewaySecret(testOwner, testConfig, ownerGatewayConfig{}, "", nil, nil).Name)
}

// TEST_SCENARIO: while the owner's roll waits for a place in the roll budget, its old pod still mounts the legacy files Secret, so a grant revoked meanwhile reaches that Secret with the bytes of the new one, and the Secret stays. After the roll, with no pod of the owner without the shared ext-authz label left, the legacy Secret is deleted and never written again. A pod without the label, even one that is already terminating, keeps it.
func TestGatewayNames_TheLegacyFilesFollowTheNewOnesUntilTheRollSettles(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	secret := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	secret.Namespace = ns
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &secret, metav1.CreateOptions{})
	require.NoError(t, err)
	grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	files := getSecret(t, r, filesName)
	require.Contains(t, files.Data, "platform-conn-cos.aws-credentials")
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.True(t, k8serrors.IsNotFound(err), "a gateway with no legacy Secret is not given one")

	// TEST_SCENARIO: the old controller's Secret is what the old pod mounts, and the roll onto the new template waits behind another owner that is mid-roll.
	legacy := files.DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	r.ownerLegacyFilesGone.Delete(testOwner)
	r.config.VM.Runner.Rollout.MaxConcurrent = 1
	other := buildOwnerGatewayDeployment("owner-b", r.config, nil, 1)
	other.Annotations = map[string]string{annRunnerRolledAt: time.Now().UTC().Format(time.RFC3339)}
	_, err = r.client.AppsV1().Deployments(ns).Create(ctx, other, metav1.CreateOptions{})
	require.NoError(t, err)
	oldImage := r.config.EnvoyImage
	r.config.EnvoyImage = "envoy:next"

	revokeGrants(t, r)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, oldImage, dep.Spec.Template.Spec.Containers[0].Image, "the roll is blocked by the budget")
	revoked, now := getSecret(t, r, filesName), getSecret(t, r, legacyName)
	require.NotContains(t, revoked.Data, "platform-conn-cos.aws-credentials")
	assert.Equal(t, revoked.Data, now.Data, "the revoked grant reaches the Secret the old pod mounts")
	assert.Equal(t, revoked.Annotations, now.Annotations)

	// TEST_SCENARIO: the roll goes ahead and finishes, but the old pod is still there, terminating.
	require.NoError(t, r.client.AppsV1().Deployments(ns).Delete(ctx, "platform-gateway-"+runnerSuffix("owner-b"), metav1.DeleteOptions{}))
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	dep, err = r.client.AppsV1().Deployments(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, "envoy:next", dep.Spec.Template.Spec.Containers[0].Image, "the template rolled")
	rolledOut := func(status appsv1.DeploymentStatus) {
		dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, legacyName, metav1.GetOptions{})
		require.NoError(t, err)
		status.ObservedGeneration = dep.Generation
		dep.Status = status
		_, err = r.client.AppsV1().Deployments(ns).UpdateStatus(ctx, dep, metav1.UpdateOptions{})
		require.NoError(t, err)
	}
	rolledOut(appsv1.DeploymentStatus{Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1})
	pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	deleting := metav1.NewTime(time.Now())
	pod.DeletionTimestamp = &deleting
	_, err = r.client.CoreV1().Pods(ns).Update(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err, "a pod without the label still mounts it, terminating or not")

	// TEST_SCENARIO: the pod is gone and the new one carries the label.
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	fresh := ownerGatewayPod("10.42.0.10")
	fresh.Name = "owner-gw-2"
	fresh.Labels[labelExtAuthzShared] = "shared"
	_, err = r.client.CoreV1().Pods(ns).Create(ctx, fresh, metav1.CreateOptions{})
	require.NoError(t, err)
	rolledOut(appsv1.DeploymentStatus{Replicas: 2, UpdatedReplicas: 1, ReadyReplicas: 1})
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err, "the Deployment has not rolled out yet")
	rolledOut(appsv1.DeploymentStatus{Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1})
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "once nothing mounts it, the legacy Secret is deleted")
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, filesName, metav1.GetOptions{})
	assert.NoError(t, err)

	// TEST_SCENARIO: it is not written again.
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
}

// TEST_SCENARIO: removing an owner gateway removes its files under both names.
func TestGatewayNames_OwnerDeleteRemovesBothFilesSecrets(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, filesName).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)

	_, complete := r.deleteOwnerGateway(ctx, testOwner)
	require.True(t, complete)
	for _, name := range []string{filesName, legacyName} {
		_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s is deleted", name)
	}
}

// TEST_SCENARIO: the NetworkPolicies left name an unfinished teardown to the rollout sweep, so they stay while the legacy files Secret, a copy of the owner's credentials, could not be deleted.
func TestGatewayNames_OwnerPoliciesStayWhileTheLegacySecretDoes(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	legacyName := ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	refuse := true
	r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if refuse && action.(k8stesting.DeleteAction).GetName() == legacyName {
			return true, nil, k8serrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, legacyName, errors.New("the delete is refused"))
		}
		return false, nil, nil
	})

	_, complete := r.deleteOwnerGateway(ctx, testOwner)
	assert.False(t, complete)
	_, err = r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, legacyName+"-gateway-policy", metav1.GetOptions{})
	require.NoError(t, err, "the policy waits for the legacy Secret")

	refuse = false
	_, complete = r.deleteOwnerGateway(ctx, testOwner)
	assert.True(t, complete)
	_, err = r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, legacyName+"-gateway-policy", metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
}

// TEST_SCENARIO: an operator's Secret under the legacy files name carries none of the owner gateway's labels, so removing the owner gateway leaves it as it was; the labelled Secret an older controller wrote is deleted, at the UID and resource version it was read at.
func TestGatewayNames_OwnerDeleteKeepsAForeignSecretAtTheLegacyName(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	legacyName := ownerGatewayName("platform", testOwner)
	foreign := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: legacyName, Namespace: ns, Labels: map[string]string{"app.kubernetes.io/name": "operator"}},
		Data:       map[string][]byte{"keep": []byte("me")},
	}
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, foreign, metav1.CreateOptions{})
	require.NoError(t, err)

	_, complete := r.deleteOwnerGateway(ctx, testOwner)
	require.True(t, complete)
	kept, err := r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err, "an operator's Secret under the legacy name survives")
	assert.Equal(t, foreign.Data, kept.Data)

	kept.Labels = ownerGatewayLabels("platform", testOwner)
	_, err = r.client.CoreV1().Secrets(ns).Update(ctx, kept, metav1.UpdateOptions{})
	require.NoError(t, err)
	found, complete := r.deleteOwnerGateway(ctx, testOwner)
	require.True(t, complete)
	assert.True(t, found, "the labelled legacy Secret is deleted")
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.True(t, k8serrors.IsNotFound(err))

	var preconditions *metav1.Preconditions
	for _, action := range r.client.(*fake.Clientset).Actions() {
		if del, ok := action.(k8stesting.DeleteAction); ok && del.GetResource().Resource == "secrets" && del.GetName() == legacyName {
			preconditions = del.GetDeleteOptions().Preconditions
		}
	}
	require.NotNil(t, preconditions, "the delete carries preconditions")
	assert.Equal(t, kept.UID, *preconditions.UID)
	assert.Equal(t, kept.ResourceVersion, *preconditions.ResourceVersion)
}

// TEST_SCENARIO: a delete of the labelled legacy files Secret that meets a conflict is retried at what the next read saw, so the sweep that removes the owner's gateway reports the removal complete instead of leaving the Secret behind.
func TestGatewayNames_ALegacyDeleteRetriesAConflict(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	legacyName := ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)

	conflicted := false
	r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if !conflicted && action.(k8stesting.DeleteAction).GetName() == legacyName {
			conflicted = true
			return true, nil, k8serrors.NewConflict(schema.GroupResource{Resource: "secrets"}, legacyName, errors.New("the object was modified"))
		}
		return false, nil, nil
	})

	found, complete := r.deleteOwnerGateway(ctx, testOwner)
	assert.True(t, conflicted, "the first delete met a conflict")
	assert.True(t, complete, "the conflict is retried, not reported as unfinished")
	assert.True(t, found)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "the retry deletes the Secret")
}

// TEST_SCENARIO: the pass that creates the owner gateway's Deployment writes its files before the Deployment exists, which leaves them with the runner ServiceAccount's reference until the next pass; the Deployment applied in the same pass hands them the reference that collects them, so no window leaves a copy of the owner's credentials with nothing to remove it.
func TestGatewayNames_TheFirstPassOwnsTheFilesWithTheirDeployment(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.client.(*fake.Clientset).PrependReactor("create", "deployments", func(action k8stesting.Action) (bool, runtime.Object, error) {
		dep, ok := action.(k8stesting.CreateAction).GetObject().(*appsv1.Deployment)
		if ok && dep.Name == ownerGatewayName("platform", testOwner) {
			dep.UID = "dep-uid"
		}
		return false, nil, nil
	})
	serveOwnerGateway(t, r)
	require.NoError(t, r.Reconcile(ctx, agent))

	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	require.Len(t, files.OwnerReferences, 1)
	assert.Equal(t, "Deployment", files.OwnerReferences[0].Kind)
	assert.Equal(t, dep.UID, files.OwnerReferences[0].UID)
}

// TEST_SCENARIO: leaves the owner gateway's files as the only thing left of it: its NetworkPolicies would name the owner to the rollout sweep, which then finishes the whole teardown with no grace.
func dropOwnerGatewayWorkload(t *testing.T, r *AgentReconciler) {
	t.Helper()
	ctx, ns, name := context.Background(), "test-agents", ownerGatewayName("platform", testOwner)
	require.NoError(t, r.client.AppsV1().Deployments(ns).Delete(ctx, name, metav1.DeleteOptions{}))
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	require.NoError(t, r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, name+"-gateway-policy", metav1.DeleteOptions{}))
}

// TEST_SCENARIO: an owner gateway's files outlive their Deployment — a runner collected without the gateway cleanup, or a pass that died before the files were reparented — and no reconcile is left for an owner whose last Agent is gone, so the rollout sweep removes both names once the owner has had no Agent for the grace.
func TestGatewayNames_TheRolloutSweepRemovesOwnerFilesNothingCollects(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, filesName).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	dropOwnerGatewayWorkload(t, r)
	deleteAgent(t, r, "my-agent")

	r.rollOwnerGateways(ctx)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, filesName, metav1.GetOptions{})
	require.NoError(t, err, "the files wait the grace")
	now = now.Add(orphanGrace + time.Minute)
	r.rollOwnerGateways(ctx)

	for _, name := range []string{filesName, legacyName} {
		_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s is removed", name)
	}
}

// TEST_SCENARIO: an owner gateway whose Deployment was removed out of band while its owner still has an Agent keeps its files however long the sweep runs: the next reconcile or the Deployment's return collects them, and a sweep that guessed otherwise would delete the credentials of a live owner.
func TestGatewayNames_TheRolloutSweepKeepsOwnerFilesWhileTheOwnerHasAnAgent(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, filesName).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	dropOwnerGatewayWorkload(t, r)

	r.rollOwnerGateways(ctx)
	now = now.Add(orphanGrace + time.Minute)
	r.rollOwnerGateways(ctx)

	for _, name := range []string{filesName, legacyName} {
		_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays while the owner has an Agent", name)
	}
}

// TEST_SCENARIO: an operator's Secret under one of an owner gateway's names carries none of the controller's labels, so the sweep leaves it alone even while it removes its own copy beside it.
func TestGatewayNames_TheRolloutSweepKeepsAForeignSecretAtTheOwnerFilesName(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, filesName).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.client.CoreV1().Secrets(ns).Delete(ctx, filesName, metav1.DeleteOptions{}))
	foreign := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: filesName, Namespace: ns, Labels: map[string]string{"app.kubernetes.io/name": "operator"}},
		Data:       map[string][]byte{"keep": []byte("me")},
	}
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, foreign, metav1.CreateOptions{})
	require.NoError(t, err)
	dropOwnerGatewayWorkload(t, r)
	deleteAgent(t, r, "my-agent")

	r.rollOwnerGateways(ctx)
	now = now.Add(orphanGrace + time.Minute)
	r.rollOwnerGateways(ctx)

	kept, err := r.client.CoreV1().Secrets(ns).Get(ctx, filesName, metav1.GetOptions{})
	require.NoError(t, err, "an operator's Secret under the files name survives")
	assert.Equal(t, foreign.Data, kept.Data)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "the controller's own legacy files are removed beside it")
}

// TEST_SCENARIO: an owner that comes back between the sweep's list and its delete — a reconcile of one of its agents creating the Deployment, or the Agent itself — keeps its files: the pass holds the owner's lock and reads both again under it, so what it deletes is what it checked.
func TestGatewayNames_TheOrphanFilesSweepKeepsFilesOfAnOwnerThatCameBack(t *testing.T) {
	for _, arrival := range []string{"deployment", "agent"} {
		t.Run(arrival, func(t *testing.T) {
			ctx, ns := context.Background(), "test-agents"
			r, _, _ := servedVMReconciler(t)
			now := time.Now()
			r.clock = func() time.Time { return now }
			filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
			legacy := getSecret(t, r, filesName).DeepCopy()
			legacy.Name, legacy.ResourceVersion = legacyName, ""
			_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
			require.NoError(t, err)
			dropOwnerGatewayWorkload(t, r)
			deleteAgent(t, r, "my-agent")
			r.rollOwnerGateways(ctx)
			now = now.Add(orphanGrace + time.Minute)

			appeared := false
			r.meta.(*metadatafake.FakeMetadataClient).PrependReactor("list", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
				if !appeared {
					appeared = true
					switch arrival {
					case "deployment":
						_, err := r.client.AppsV1().Deployments(ns).Create(ctx, buildOwnerGatewayDeployment(testOwner, r.config, nil, 1), metav1.CreateOptions{})
						require.NoError(t, err)
					case "agent":
						agent := vmAgentCR()
						agent.Labels = map[string]string{envoyOwnerLabel: testOwner}
						createAgents(t, r, agent)
					}
				}
				return false, nil, nil
			})
			r.rollOwnerGateways(ctx)
			require.True(t, appeared, "the owner came back after the sweep listed its Secrets")

			for _, name := range []string{filesName, legacyName} {
				_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
				assert.NoError(t, err, "%s stays: the owner came back before the delete", name)
			}
		})
	}
}

// TEST_SCENARIO: an owner seen again — its gateway Deployment, or an Agent — ends its grace, so an absence, a return and a second absence waits a whole grace from the second one: the first absence's timestamp must not let the sweep delete at once.
func TestGatewayNames_TheOrphanFilesGraceRestartsWithTheOwnersReturn(t *testing.T) {
	for _, arrival := range []string{"deployment", "agent"} {
		t.Run(arrival, func(t *testing.T) {
			ctx, ns := context.Background(), "test-agents"
			r, _, _ := servedVMReconciler(t)
			now := time.Now()
			r.clock = func() time.Time { return now }
			filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
			legacy := getSecret(t, r, filesName).DeepCopy()
			legacy.Name, legacy.ResourceVersion = legacyName, ""
			_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
			require.NoError(t, err)
			dropOwnerGatewayWorkload(t, r)
			deleteAgent(t, r, "my-agent")

			r.rollOwnerGateways(ctx)
			now = now.Add(orphanGrace + time.Minute)
			switch arrival {
			case "deployment":
				seen := false
				r.client.(*fake.Clientset).PrependReactor("get", "deployments", func(action k8stesting.Action) (bool, runtime.Object, error) {
					if !seen && action.(k8stesting.GetAction).GetName() == legacyName {
						seen = true
						return true, buildOwnerGatewayDeployment(testOwner, r.config, nil, 1), nil
					}
					return false, nil, nil
				})
				r.rollOwnerGateways(ctx)
				require.True(t, seen, "the sweep saw the owner's gateway come back")
			case "agent":
				agent := vmAgentCR()
				agent.Labels = map[string]string{envoyOwnerLabel: testOwner}
				createAgents(t, r, agent)
				r.rollOwnerGateways(ctx)
				deleteAgent(t, r, "my-agent")
			}
			for _, name := range []string{filesName, legacyName} {
				_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
				require.NoError(t, err, "%s is kept while the owner is there", name)
			}

			now = now.Add(time.Minute)
			r.rollOwnerGateways(ctx)
			now = now.Add(orphanGrace - time.Minute)
			r.rollOwnerGateways(ctx)
			for _, name := range []string{filesName, legacyName} {
				_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
				require.NoError(t, err, "%s waits the grace the return restarted", name)
			}

			now = now.Add(2 * time.Minute)
			r.rollOwnerGateways(ctx)
			for _, name := range []string{filesName, legacyName} {
				_, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
				assert.True(t, k8serrors.IsNotFound(err), "%s is removed once the second absence outlasts the grace", name)
			}
		})
	}
}

// TEST_SCENARIO: the sweep's own list already says the owner's gateway is there, and that ends the owner's grace just as the live read does: a grace left standing would let the next absence delete at once.
func TestGatewayNames_TheSweepEndsTheGraceOfAnOwnerWhoseGatewayItSees(t *testing.T) {
	r, _, _ := servedVMReconciler(t)
	key := orphanOwnerFilesPrefix + testOwner
	r.orphans.since.Store(key, time.Now().Add(-orphanGrace-time.Minute))

	r.retireOrphanOwnerFiles(context.Background(), []appsv1.Deployment{*buildOwnerGatewayDeployment(testOwner, r.config, nil, 1)})

	_, held := r.orphans.since.Load(key)
	assert.False(t, held, "the grace ends once the owner's gateway is seen")
}

// TEST_SCENARIO: the files a grace times can be collected during it, and their owner stops being a candidate for that pass; when they come back they are timed from that return, not from the absence before it, so nothing is deleted until a full grace has passed since the files were there again.
func TestGatewayNames_TheOrphanFilesGraceFollowsTheCandidate(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, filesName).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	dropOwnerGatewayWorkload(t, r)
	deleteAgent(t, r, "my-agent")
	r.rollOwnerGateways(ctx)

	// TEST_SCENARIO: both are collected during the grace, so the pass that follows finds no candidate of this owner at all.
	now = now.Add(orphanGrace + time.Minute)
	require.NoError(t, r.client.CoreV1().Secrets(ns).Delete(ctx, filesName, metav1.DeleteOptions{}))
	require.NoError(t, r.client.CoreV1().Secrets(ns).Delete(ctx, legacyName, metav1.DeleteOptions{}))
	r.rollOwnerGateways(ctx)

	// TEST_SCENARIO: they come back, and the old absence must not time them: the next pass is already past that grace.
	now = now.Add(time.Minute)
	returned := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: filesName, Namespace: ns, Labels: ownerGatewayLabels("platform", testOwner)},
		Data:       map[string][]byte{"envoy.yaml": []byte("the files that came back")},
	}
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, returned, metav1.CreateOptions{})
	require.NoError(t, err)
	r.rollOwnerGateways(ctx)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, filesName, metav1.GetOptions{})
	require.NoError(t, err, "the returned files are not timed from the absence before them")

	now = now.Add(orphanGrace - time.Minute)
	r.rollOwnerGateways(ctx)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, filesName, metav1.GetOptions{})
	require.NoError(t, err, "they wait the full grace from their return")
	now = now.Add(2 * time.Minute)
	r.rollOwnerGateways(ctx)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, filesName, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "and then go")
}

// TEST_SCENARIO: an owner gateway that renders its files is not an orphan, so the grace an earlier absence left behind ends there rather than timing anything later.
func TestGatewayNames_RenderingTheFilesClearsTheOrphanGrace(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	key := orphanOwnerFilesPrefix + testOwner
	r.orphans.since.Store(key, time.Now().Add(-orphanGrace-time.Minute))

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	_, held := r.orphans.since.Load(key)
	assert.False(t, held, "the grace ends once the owner's files are rendered")
}

// TEST_SCENARIO: the sweep is about to delete an ownerless owner's files while a reconcile holds the owner's lock; it waits, and the Agent that reconcile creates is there by the time it reads, so the files stay.
func TestGatewayNames_TheOrphanFilesSweepWaitsForTheOwnersLock(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	filesName, legacyName := ownerGatewayFilesName("platform", testOwner), ownerGatewayName("platform", testOwner)
	legacy := getSecret(t, r, filesName).DeepCopy()
	legacy.Name, legacy.ResourceVersion = legacyName, ""
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	dropOwnerGatewayWorkload(t, r)
	deleteAgent(t, r, "my-agent")
	r.orphans.since.Store(orphanOwnerFilesPrefix+testOwner, now.Add(-orphanGrace-time.Minute))

	lock := r.ownerLock(testOwner)
	lock.Lock()
	done := make(chan struct{})
	go func() {
		r.rollOwnerGateways(ctx)
		close(done)
	}()
	select {
	case <-done:
		t.Fatal("the sweep went ahead while a reconcile held the owner's lock")
	case <-time.After(50 * time.Millisecond):
	}
	agent := vmAgentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: testOwner}
	createAgents(t, r, agent)
	lock.Unlock()
	<-done

	for _, name := range []string{filesName, legacyName} {
		_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, name, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays: the owner had an Agent under the lock", name)
	}
}

// TEST_SCENARIO: an owner whose files exist only under the legacy name, written by an older controller, resumes its repair state from that Secret's annotation, and the new Secret wins once it exists.
func TestGatewayNames_TheSeedFallsBackToTheLegacyFiles(t *testing.T) {
	ctx := context.Background()
	cfg := bootstrapTestCfg
	key := "platform-conn-cos.aws-credentials"
	annotated := func(name string, arrived int) *corev1.Secret {
		raw := `{"seq":1,"agents":{"my-agent":{"arrived":` + string(rune('0'+arrived)) + `,"repaired":1,"keys":"` + ownerGatewayKeyDigest([]string{key}) + `"}}}`
		return &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: cfg.Namespace, Annotations: map[string]string{annOwnerRegenerated: raw}}}
	}
	held := map[string][]string{"my-agent": {key}}

	r := &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(annotated(ownerGatewayName(cfg.ReleaseName, testOwner), 1))}
	r.seedOwnerGatewayOffers(ctx, testOwner)
	require.True(t, r.ownerGatewaySeeded(testOwner))
	assert.Equal(t, 1, r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now()).arrivedOf("my-agent"), "the legacy Secret's state is taken")

	r = &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(annotated(ownerGatewayName(cfg.ReleaseName, testOwner), 1), annotated(ownerGatewayFilesName(cfg.ReleaseName, testOwner), 2))}
	r.seedOwnerGatewayOffers(ctx, testOwner)
	assert.Equal(t, 2, r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now()).arrivedOf("my-agent"))
}

// TEST_SCENARIO: a Deployment whose template still names the legacy Secret keeps it even when its pods carry the label and it reports rolled out: a pod it creates next would mount the legacy Secret.
func TestGatewayNames_ATemplateThatNamesTheLegacyFilesKeepsThem(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	legacyName := ownerGatewayName("platform", testOwner)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err)
	dep.Spec.Template.Spec.Volumes[0].Secret.SecretName = legacyName
	dep.Status = appsv1.DeploymentStatus{ObservedGeneration: dep.Generation, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1}
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	pod.Labels[labelExtAuthzShared] = "shared"
	_, err = r.client.CoreV1().Pods(ns).Update(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: legacyName, Namespace: ns, Labels: ownerGatewayLabels("platform", testOwner)}}, metav1.CreateOptions{})
	require.NoError(t, err)
	r.ownerLegacyFilesGone.Delete(testOwner)

	r.retireLegacyOwnerFiles(ctx, testOwner)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	assert.NoError(t, err)

	dep, err = r.client.AppsV1().Deployments(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err)
	dep.Spec.Template.Spec.Volumes[0].Secret.SecretName = ownerGatewayFilesName("platform", testOwner)
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	r.retireLegacyOwnerFiles(ctx, testOwner)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
}

// TEST_SCENARIO: a failed read of the owner gateway's Deployment writes nothing: the files Secret keeps the Deployment's owner reference it already had, and the reconcile reports the error rather than falling back to the runner ServiceAccount.
func TestGatewayNames_AFailedDeploymentReadLeavesTheFilesOwnerReferenceAlone(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	name := ownerGatewayName("platform", testOwner)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	dep.UID = "dep-uid"
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	before := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).OwnerReferences
	require.Len(t, before, 1)
	require.Equal(t, "Deployment", before[0].Kind)

	r.client.(*fake.Clientset).PrependReactor("get", "deployments", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("the apiserver is unavailable")
	})
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.Error(t, err, "the failed read is reported")
	assert.Equal(t, before, getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).OwnerReferences)
}

// TEST_SCENARIO: an operator's Secret that reuses the legacy files name carries none of the owner gateway's labels, so it is neither written with the owner's credentials nor deleted. A Secret that carries them, as the old builder's did, is both, and it is deleted with the UID and resource version it was read at.
func TestGatewayNames_AForeignSecretAtTheLegacyNameIsLeftAlone(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	legacyName, filesName := ownerGatewayName("platform", testOwner), ownerGatewayFilesName("platform", testOwner)
	foreign := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: legacyName, Namespace: ns, Labels: map[string]string{"app.kubernetes.io/name": "operator"}},
		Data:       map[string][]byte{"keep": []byte("me")},
	}
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, foreign, metav1.CreateOptions{})
	require.NoError(t, err)
	r.ownerLegacyFilesGone.Delete(testOwner)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err)
	dep.Status = appsv1.DeploymentStatus{ObservedGeneration: dep.Generation, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1}
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	pod.Labels[labelExtAuthzShared] = "shared"
	_, err = r.client.CoreV1().Pods(ns).Update(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	r.retireLegacyOwnerFiles(ctx, testOwner)
	kept, err := r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.NoError(t, err, "an operator's Secret under the legacy name is not deleted")
	assert.Equal(t, foreign.Data, kept.Data, "and it is not written with the owner's credentials")

	// TEST_SCENARIO: the Secret an older controller left carries the labels, so it is mirrored and then retired.
	kept.Labels = ownerGatewayLabels("platform", testOwner)
	_, err = r.client.CoreV1().Secrets(ns).Update(ctx, kept, metav1.UpdateOptions{})
	require.NoError(t, err)
	files := getSecret(t, r, filesName)
	require.NoError(t, r.mirrorLegacyOwnerFiles(ctx, testOwner, files))
	legacy := getSecret(t, r, legacyName)
	assert.Equal(t, files.Data, legacy.Data)
	r.retireLegacyOwnerFiles(ctx, testOwner)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, legacyName, metav1.GetOptions{})
	require.True(t, k8serrors.IsNotFound(err), "a labelled legacy Secret is retired")

	var preconditions *metav1.Preconditions
	for _, action := range r.client.(*fake.Clientset).Actions() {
		if del, ok := action.(k8stesting.DeleteAction); ok && del.GetResource().Resource == "secrets" && del.GetName() == legacyName {
			preconditions = del.GetDeleteOptions().Preconditions
		}
	}
	require.NotNil(t, preconditions, "the retire deletes with preconditions")
	assert.Equal(t, legacy.UID, *preconditions.UID)
	assert.Equal(t, legacy.ResourceVersion, *preconditions.ResourceVersion)
}

func revokeGrants(t *testing.T, r *AgentReconciler) {
	t.Helper()
	ctx, ns := context.Background(), "test-agents"
	live, err := r.dynamic.Resource(AgentsGVR).Namespace(ns).Get(ctx, "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	granted, err := FromCacheObject[apiv1.Agent](live)
	require.NoError(t, err)
	granted.Spec.GrantedConnectionIDs = nil
	revoked, err := agentToUnstructured(granted)
	require.NoError(t, err)
	_, err = r.dynamic.Resource(AgentsGVR).Namespace(ns).Update(ctx, revoked, metav1.UpdateOptions{})
	require.NoError(t, err)
}

// TEST_SCENARIO: renders an owner that holds one credential, then gives it the legacy Secret an old pod would mount.
func grantedOwnerWithLegacyFiles(t *testing.T) (*AgentReconciler, *corev1.Secret) {
	t.Helper()
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	secret := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	secret.Namespace = ns
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &secret, metav1.CreateOptions{})
	require.NoError(t, err)
	grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	legacy := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).DeepCopy()
	legacy.Name, legacy.ResourceVersion = ownerGatewayName("platform", testOwner), ""
	legacy.OwnerReferences = []metav1.OwnerReference{{APIVersion: "v1", Kind: "ServiceAccount", Name: "runner", UID: "sa-uid"}}
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	r.ownerLegacyFilesGone.Delete(testOwner)
	return r, legacy
}

// TEST_SCENARIO: a refused create of the new files Secret (a Secret-count quota) still updates the legacy Secret the old pod mounts, so a revocation reaches it, and the reconcile reports the refusal. The legacy Secret keeps the owner reference it had.
func TestGatewayNames_ARefusedNewFilesWriteStillMirrorsIntoTheLegacyFiles(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, legacy := grantedOwnerWithLegacyFiles(t)
	filesName := ownerGatewayFilesName("platform", testOwner)
	require.NoError(t, r.client.CoreV1().Secrets(ns).Delete(ctx, filesName, metav1.DeleteOptions{}))
	r.client.(*fake.Clientset).PrependReactor("create", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.CreateAction).GetObject().(*corev1.Secret).Name == filesName {
			return true, nil, k8serrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, filesName, errors.New("exceeded quota"))
		}
		return false, nil, nil
	})
	revokeGrants(t, r)

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.Error(t, err, "the refusal is reported")
	assert.Contains(t, err.Error(), "quota")
	now := getSecret(t, r, legacy.Name)
	assert.NotContains(t, now.Data, "platform-conn-cos.aws-credentials", "the revoked credential is gone from the old pod's Secret")
	assert.Equal(t, legacy.OwnerReferences, now.OwnerReferences)
}

// TEST_SCENARIO: a legacy Secret that comes back after the controller found none is mirrored again once a rollout sweep pass has gone by, while the reconciles before it read nothing.
func TestGatewayNames_ARecreatedLegacySecretIsMirroredAgainAfterASweepPass(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	_, gone := r.ownerLegacyFilesGone.Load(testOwner)
	require.True(t, gone, "the controller found no legacy Secret")
	legacy := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).DeepCopy()
	legacy.Name, legacy.ResourceVersion = ownerGatewayName("platform", testOwner), ""
	legacy.Data = map[string][]byte{"stale": []byte("old")}
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, legacy, metav1.CreateOptions{})
	require.NoError(t, err)
	r.config.GatewayUpstreamTrustBundle = "bundle"

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Contains(t, getSecret(t, r, legacy.Name).Data, "stale", "a steady reconcile does not look")

	r.rollOwnerGateways(ctx)
	_, gone = r.ownerLegacyFilesGone.Load(testOwner)
	assert.False(t, gone, "the sweep pass forgot it")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).Data, getSecret(t, r, legacy.Name).Data)
}

// TEST_SCENARIO: once the owner gateway's Deployment exists, the files Secret is owned by it alone, so a controller from before the rename that deletes the Deployment leaves the files collectable. Until it exists the Secret keeps the reference it was given.
func TestGatewayNames_TheFilesGoWithTheOwnerDeployment(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	name := ownerGatewayName("platform", testOwner)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	dep.UID = "dep-uid"
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.NoError(t, r.client.AppsV1().Deployments(ns).Delete(ctx, name, metav1.DeleteOptions{}))
	refs := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).OwnerReferences
	require.Len(t, refs, 1, "owned by nothing else, so the Deployment's deletion collects it")
	assert.Equal(t, "Deployment", refs[0].Kind)
	assert.Equal(t, name, refs[0].Name)
	assert.Equal(t, types.UID("dep-uid"), refs[0].UID)

	runner := []metav1.OwnerReference{{APIVersion: "v1", Kind: "ServiceAccount", Name: "runner", UID: "sa-uid"}}
	refs, err = r.ownerGatewayFilesRefs(ctx, testOwner, runner)
	require.NoError(t, err)
	assert.Equal(t, runner, refs, "with no Deployment the given reference stays")
}

// TEST_SCENARIO: a terminating Deployment keeps the files Secret's reference where it is: the fallback to the runner ServiceAccount would take the Deployment's reference away before the garbage collector has found the Secret, so the files would outlive their owner.
func TestGatewayNames_ATerminatingDeploymentKeepsTheFilesItOwns(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	name := ownerGatewayName("platform", testOwner)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	dep.UID = "dep-uid"
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	owned := getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).OwnerReferences
	require.Len(t, owned, 1)
	require.Equal(t, "Deployment", owned[0].Kind)

	deleting := metav1.NewTime(time.Now())
	dep.DeletionTimestamp = &deleting
	_, err = r.client.AppsV1().Deployments(ns).Update(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, owned, getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).OwnerReferences)
}
