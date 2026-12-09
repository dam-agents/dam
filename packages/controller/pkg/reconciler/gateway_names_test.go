package reconciler

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"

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

	cm, err := BuildEnvoyBootstrapConfigMap("my-instance", "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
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

// TEST_SCENARIO: the owner gateway's Deployment mounts its files, and the resolver's one file, from the Secret under the new name and from no other.
func TestGatewayNames_TheOwnerDeploymentMountsTheNewFilesName(t *testing.T) {
	dep := buildOwnerGatewayDeployment(testOwner, testConfig, nil)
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
	other := buildOwnerGatewayDeployment("owner-b", r.config, nil)
	other.Annotations = map[string]string{annRunnerRolledAt: time.Now().UTC().Format(time.RFC3339)}
	_, err = r.client.AppsV1().Deployments(ns).Create(ctx, other, metav1.CreateOptions{})
	require.NoError(t, err)
	oldImage := r.config.EnvoyImage
	r.config.EnvoyImage = "envoy:next"

	live, err := r.dynamic.Resource(AgentsGVR).Namespace(ns).Get(ctx, "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	granted, err := FromCacheObject[apiv1.Agent](live)
	require.NoError(t, err)
	granted.Spec.GrantedConnectionIDs = nil
	revokedAgent, err := agentToUnstructured(granted)
	require.NoError(t, err)
	_, err = r.dynamic.Resource(AgentsGVR).Namespace(ns).Update(ctx, revokedAgent, metav1.UpdateOptions{})
	require.NoError(t, err)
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
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: legacyName, Namespace: ns}}, metav1.CreateOptions{})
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
