package reconciler

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	metadatafake "k8s.io/client-go/metadata/fake"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
	"sigs.k8s.io/yaml"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

// UNIT_BOUNDARY_DESCRIPTION: the controller's log, taken whole so a test asserts on what an operator would read there rather than on a return value alone. A record keeps its message and its attributes: a test matches and counts messages, and a failure shows the whole line, message and attributes, so it names the owner, the runner and the list the record is about. The controller logs from several goroutines at once, so the records are guarded.
type capturedLog struct {
	mu      sync.Mutex
	records []slog.Record
}

func captureLog(t *testing.T) *capturedLog {
	t.Helper()
	captured := &capturedLog{}
	previous := slog.Default()
	slog.SetDefault(slog.New(captured))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return captured
}

func (l *capturedLog) Enabled(context.Context, slog.Level) bool { return true }

func (l *capturedLog) Handle(_ context.Context, record slog.Record) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.records = append(l.records, record)
	return nil
}

func (l *capturedLog) WithAttrs([]slog.Attr) slog.Handler { return l }

func (l *capturedLog) WithGroup(string) slog.Handler { return l }

// UNIT_BOUNDARY_DESCRIPTION: every record the controller logged, in the order it logged them, so a test reads one record's message and attributes or counts them.
func (l *capturedLog) all() []slog.Record {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]slog.Record(nil), l.records...)
}

// UNIT_BOUNDARY_DESCRIPTION: every record's message in order, without its attributes, so a test counts how often one thing was said.
func (l *capturedLog) messages() []string {
	out := []string{}
	for _, record := range l.all() {
		out = append(out, record.Message)
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: the lines whose message is exactly this one, message and attributes together, so an assertion that none was said fails with what each said.
func (l *capturedLog) lines(message string) []string {
	out := []string{}
	for _, record := range l.all() {
		if record.Message != message {
			continue
		}
		var attrs []string
		record.Attrs(func(attr slog.Attr) bool {
			attrs = append(attrs, attr.Key+"="+attr.Value.String())
			return true
		})
		out = append(out, strings.Join(append([]string{record.Message}, attrs...), " "))
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: the value a record carries under this key, and a zero value for a record that carries none.
func logAttr(record slog.Record, key string) slog.Value {
	var found slog.Value
	record.Attrs(func(attr slog.Attr) bool {
		if attr.Key == key {
			found = attr.Value
			return false
		}
		return true
	})
	return found
}

var testConfig = &config.Config{
	Namespace:          "test-agents",
	ReleaseNamespace:   "default",
	ReleaseName:        "platform",
	HarnessServerPort:  4001,
	ExtAuthzPort:       4002,
	EnvoyImage:         "mirror.gcr.io/envoyproxy/envoy:distroless-v1.40.2",
	EnvoyPort:          10000,
	IstioTrustDomain:   "cluster.local",
	IstioWaypointName:  "apiserver-waypoint",
	IstioHostProbeSNAT: []string{"169.254.7.127/32", "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"},
	AgentBase: config.AgentBase{
		VMIdleTimeout: config.Duration(5 * time.Minute),
	},
	HarnessTemplateDefaults: config.HarnessTemplateDefaults{
		StorageSize: "10Gi",
	},
}

var testAgent = &apiv1.AgentSpec{
	Backend: &apiv1.Backend{Type: "vm"},
	Image:   "ghcr.io/myorg/agent:latest",
	Mounts: []apiv1.Mount{
		{Path: "/home/agent", Persist: true},
		{Path: "/tmp", Persist: false},
	},
	Init: "#!/bin/bash\necho hello",
	Env:  []apiv1.EnvVar{{Name: "ACP_PORT", Value: "8080"}},
	Resources: apiv1.ResourceSpec{
		Requests: map[string]string{"cpu": "250m", "memory": "512Mi"},
		Limits:   map[string]string{"cpu": "1", "memory": "2Gi"},
	},
}

var testOwnerCM = &corev1.ConfigMap{
	ObjectMeta: metav1.ObjectMeta{
		Name:      "my-instance",
		Namespace: "test-agents",
		UID:       "cm-uid-123",
	},
}

func credSecret(name, host string) corev1.Secret {
	ann := map[string]string{
		"agent-platform.ai/injection-hosts": `[{"host":"` + host +
			`","headerName":"Authorization","valueFormat":"Bearer {value}","sdsKey":"` +
			sdsFileKeyForHost(host) + `"}]`,
	}
	return corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:        name,
			Annotations: ann,
			Labels: map[string]string{
				"agent-platform.ai/owner":       "owner-1",
				"agent-platform.ai/managed-by":  "api-server",
				"agent-platform.ai/secret-type": "connection",
				"agent-platform.ai/connection":  name,
			},
		},
		Data: map[string][]byte{sdsFileKeyForHost(host): []byte("resources: []")},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: projects PartialObjectMetadata live from the same trackers as the typed and dynamic test fakes, so every create, update, or delete through either client is seen immediately with no second inventory to drift.
func newFakeMetadata(client *fake.Clientset, dyn *dynfake.FakeDynamicClient) *metadatafake.FakeMetadataClient {
	scheme := metadatafake.NewTestScheme()
	metav1.AddMetaToScheme(scheme)
	mc := metadatafake.NewSimpleMetadataClient(scheme)

	lookup := func(gvr schema.GroupVersionResource) (k8stesting.ObjectTracker, schema.GroupVersionKind, error) {
		switch gvr {
		case secretsGVR:
			if client != nil {
				return client.Tracker(), corev1.SchemeGroupVersion.WithKind("Secret"), nil
			}
		case podsGVR:
			if client != nil {
				return client.Tracker(), corev1.SchemeGroupVersion.WithKind("Pod"), nil
			}
		case configMapsGVR:
			if client != nil {
				return client.Tracker(), corev1.SchemeGroupVersion.WithKind("ConfigMap"), nil
			}
		case servicesGVR:
			if client != nil {
				return client.Tracker(), corev1.SchemeGroupVersion.WithKind("Service"), nil
			}
		case pvcsGVR:
			if client != nil {
				return client.Tracker(), corev1.SchemeGroupVersion.WithKind("PersistentVolumeClaim"), nil
			}
		case networkPoliciesGVR:
			if client != nil {
				return client.Tracker(), networkingv1.SchemeGroupVersion.WithKind("NetworkPolicy"), nil
			}
		case CertificateGVR:
			if dyn != nil {
				return dyn.Tracker(), CertificateGVR.GroupVersion().WithKind("Certificate"), nil
			}
		}
		return nil, schema.GroupVersionKind{}, fmt.Errorf("fake metadata: unsupported resource %v", gvr)
	}

	toPartial := func(obj runtime.Object) (*metav1.PartialObjectMetadata, error) {
		acc, err := apimeta.Accessor(obj)
		if err != nil {
			return nil, err
		}
		return apimeta.AsPartialObjectMetadata(acc).DeepCopy(), nil
	}

	mc.PrependReactor("get", "*", func(action k8stesting.Action) (bool, runtime.Object, error) {
		get := action.(k8stesting.GetAction)
		tracker, _, err := lookup(get.GetResource())
		if err != nil {
			return true, nil, err
		}
		obj, err := tracker.Get(get.GetResource(), get.GetNamespace(), get.GetName())
		if err != nil {
			return true, nil, err
		}
		meta, err := toPartial(obj)
		return true, meta, err
	})

	mc.PrependReactor("list", "*", func(action k8stesting.Action) (bool, runtime.Object, error) {
		listAction := action.(k8stesting.ListAction)
		tracker, gvk, err := lookup(listAction.GetResource())
		if err != nil {
			return true, nil, err
		}
		raw, err := tracker.List(listAction.GetResource(), gvk, listAction.GetNamespace())
		if err != nil {
			return true, nil, err
		}
		out := &metav1.List{}
		fs := listAction.GetListRestrictions().Fields
		err = apimeta.EachListItem(raw, func(item runtime.Object) error {
			if fs != nil && !fs.Empty() {
				if sec, ok := item.(*corev1.Secret); ok && !fs.Matches(fields.Set{"type": string(sec.Type)}) {
					return nil
				}
			}
			m, err := toPartial(item)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, runtime.RawExtension{Object: m})
			return nil
		})
		return true, out, err
	})

	return mc
}

func envToMap(envs []corev1.EnvVar) map[string]string {
	out := map[string]string{}
	for _, e := range envs {
		out[e.Name] = e.Value
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: a fleet on the custom-resource side of the backend, so a test removes one Agent and a list and a live read answer the same way about it.
func createAgents(t *testing.T, r *AgentReconciler, agents ...*apiv1.Agent) {
	t.Helper()
	for _, agent := range agents {
		u, err := agentToUnstructured(agent)
		require.NoError(t, err)
		_, err = r.dynamic.Resource(AgentsGVR).Namespace(r.config.Namespace).Create(context.Background(), u, metav1.CreateOptions{})
		require.NoError(t, err)
	}
}

func agentSSReplicas(t *testing.T, r *AgentReconciler, name string) int32 {
	t.Helper()
	return ssReplicas(t, r.client, name)
}

func ssReplicas(t *testing.T, client kubernetes.Interface, name string) int32 {
	t.Helper()
	ss, err := client.AppsV1().StatefulSets("test-agents").Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, ss.Spec.Replicas)
	return *ss.Spec.Replicas
}

func configMapOwnerRef(cm *corev1.ConfigMap) metav1.OwnerReference {
	return *metav1.NewControllerRef(cm, corev1.SchemeGroupVersion.WithKind("ConfigMap"))
}

func cloneTestConfig(mutates ...func(*config.Config)) *config.Config {
	cfg := *testConfig
	cfg.IstioHostProbeSNAT = append([]string(nil), testConfig.IstioHostProbeSNAT...)
	for _, fn := range mutates {
		fn(&cfg)
	}
	return &cfg
}

func rfc3339Ago(d time.Duration) string {
	return time.Now().UTC().Add(-d).Format(time.RFC3339)
}

func getAgentFrom(t *testing.T, dyn dynamic.Interface, name string) *apiv1.Agent {
	t.Helper()
	obj, err := dyn.Resource(AgentsGVR).Namespace("test-agents").Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	a, err := FromCacheObject[apiv1.Agent](obj)
	require.NoError(t, err)
	return a
}

func getAgent(t *testing.T, r *AgentReconciler, name string) *apiv1.Agent {
	t.Helper()
	return getAgentFrom(t, r.dynamic, name)
}

func getCondition(t *testing.T, r *AgentReconciler, name, condType string) *metav1.Condition {
	t.Helper()
	var found *metav1.Condition
	conds := getAgent(t, r, name).Status.Conditions
	for i := range conds {
		if conds[i].Type == condType {
			require.Nil(t, found, "duplicate %s condition on %s", condType, name)
			found = &conds[i]
		}
	}
	return found
}

func requireCondition(t *testing.T, r *AgentReconciler, name, condType string) *metav1.Condition {
	t.Helper()
	cond := getCondition(t, r, name, condType)
	require.NotNil(t, cond, "condition %s missing on %s", condType, name)
	return cond
}

func readyCondition(t *testing.T, r *AgentReconciler, name string) *metav1.Condition {
	t.Helper()
	return getCondition(t, r, name, apiv1.ConditionReady)
}

func deleteAgent(t *testing.T, r *AgentReconciler, name string) {
	t.Helper()
	require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace(r.config.Namespace).Delete(context.Background(), name, metav1.DeleteOptions{}))
}

func editAgent(t *testing.T, dyn dynamic.Interface, name string, edit func(*unstructured.Unstructured)) {
	t.Helper()
	cli := dyn.Resource(AgentsGVR).Namespace("test-agents")
	u, err := cli.Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	edit(u)
	_, err = cli.Update(context.Background(), u, metav1.UpdateOptions{})
	require.NoError(t, err)
}

func patchAgentAnn(t *testing.T, r *AgentReconciler, name string, ann map[string]any) {
	t.Helper()
	body, err := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": ann}})
	require.NoError(t, err)
	_, err = r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Patch(
		context.Background(), name, types.MergePatchType, body, metav1.PatchOptions{},
	)
	require.NoError(t, err)
}

func setAgentActivity(t *testing.T, r *AgentReconciler, name string, ago time.Duration) {
	t.Helper()
	editAgent(t, r.dynamic, name, func(u *unstructured.Unstructured) {
		ann := u.GetAnnotations()
		if ann == nil {
			ann = map[string]string{}
		}
		ann[annLastActivity] = rfc3339Ago(ago)
		u.SetAnnotations(ann)
	})
}

func runnerDep(t *testing.T, r *AgentReconciler, owner string) *appsv1.Deployment {
	t.Helper()
	dep, err := r.client.AppsV1().Deployments("test-agents").Get(context.Background(), r.runnerName(owner), metav1.GetOptions{})
	require.NoError(t, err)
	return dep
}

func editRunnerDep(t *testing.T, r *AgentReconciler, owner string, edit func(*appsv1.Deployment)) *appsv1.Deployment {
	t.Helper()
	dep := runnerDep(t, r, owner)
	edit(dep)
	updated, err := r.client.AppsV1().Deployments("test-agents").Update(context.Background(), dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	return updated
}

func editRunnerDepStatus(t *testing.T, r *AgentReconciler, owner string, edit func(*appsv1.Deployment)) {
	t.Helper()
	dep := runnerDep(t, r, owner)
	edit(dep)
	_, err := r.client.AppsV1().Deployments("test-agents").UpdateStatus(context.Background(), dep, metav1.UpdateOptions{})
	require.NoError(t, err)
}

func getService(t *testing.T, r *AgentReconciler, name string) *corev1.Service {
	t.Helper()
	svc, err := r.client.CoreV1().Services("test-agents").Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	return svc
}

func updateService(t *testing.T, r *AgentReconciler, name string, edit func(*corev1.Service)) {
	t.Helper()
	svc := getService(t, r, name)
	edit(svc)
	_, err := r.client.CoreV1().Services("test-agents").Update(context.Background(), svc, metav1.UpdateOptions{})
	require.NoError(t, err)
}

func getSecret(t *testing.T, r *AgentReconciler, name string) *corev1.Secret {
	t.Helper()
	sec, err := r.client.CoreV1().Secrets("test-agents").Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	return sec
}

func getStatefulSet(t *testing.T, r *AgentReconciler, name string) *appsv1.StatefulSet {
	t.Helper()
	ss, err := r.client.AppsV1().StatefulSets("test-agents").Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	return ss
}

func countActions(actions []k8stesting.Action, verb, resource string) int {
	n := 0
	for _, a := range actions {
		if (verb == "" || a.GetVerb() == verb) && (resource == "" || a.GetResource().Resource == resource) {
			n++
		}
	}
	return n
}

func clientActions(r *AgentReconciler, verb, resource string) int {
	return countActions(r.client.(*fake.Clientset).Actions(), verb, resource)
}

func renderBootstrap(t *testing.T, instance string, cfg *config.Config, chains ...envoyHostChain) string {
	t.Helper()
	got, err := renderEnvoyBootstrap(instance, cfg, chains, false)
	require.NoError(t, err)
	return got
}

func mustParseBootstrap(t *testing.T, s string) map[string]any {
	t.Helper()
	var doc map[string]any
	require.NoError(t, yaml.Unmarshal([]byte(s), &doc), "rendered bootstrap must be valid YAML")
	return doc
}

func bootstrapClusters(t *testing.T, doc map[string]any) []map[string]any {
	t.Helper()
	sr, ok := doc["static_resources"].(map[string]any)
	require.True(t, ok, "static_resources missing from bootstrap")
	raw, ok := sr["clusters"].([]any)
	require.True(t, ok, "static_resources.clusters missing or not a slice")
	out := make([]map[string]any, 0, len(raw))
	for i, c := range raw {
		m, ok := c.(map[string]any)
		require.True(t, ok, "static_resources.clusters[%d] is not a map", i)
		out = append(out, m)
	}
	return out
}

func clusterNamed(t *testing.T, doc map[string]any, name string) map[string]any {
	t.Helper()
	for _, c := range bootstrapClusters(t, doc) {
		if c["name"] == name {
			return c
		}
	}
	return nil
}

func internalFilterChains(t *testing.T, doc map[string]any) []map[string]any {
	t.Helper()
	sr, _ := doc["static_resources"].(map[string]any)
	listeners, _ := sr["listeners"].([]any)
	for _, l := range listeners {
		lm, _ := l.(map[string]any)
		if lm["name"] != "tls_inspect_internal" {
			continue
		}
		raw, _ := lm["filter_chains"].([]any)
		out := make([]map[string]any, 0, len(raw))
		for _, c := range raw {
			if m, ok := c.(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out
	}
	return nil
}

func filterChainNamed(t *testing.T, doc map[string]any, name string) map[string]any {
	t.Helper()
	for _, c := range internalFilterChains(t, doc) {
		if c["name"] == name {
			return c
		}
	}
	return nil
}

func hcmForHost(t *testing.T, doc map[string]any, host string) map[string]any {
	t.Helper()
	for _, fc := range internalFilterChains(t, doc) {
		match, _ := fc["filter_chain_match"].(map[string]any)
		serverNames, _ := match["server_names"].([]any)
		if len(serverNames) != 1 || serverNames[0] != host {
			continue
		}
		filters, _ := fc["filters"].([]any)
		require.NotEmpty(t, filters)
		hcm, _ := filters[0].(map[string]any)["typed_config"].(map[string]any)
		return hcm
	}
	require.FailNow(t, "no terminating chain for "+host)
	return nil
}

func httpFiltersForHost(t *testing.T, doc map[string]any, host string) []map[string]any {
	t.Helper()
	httpFilters, _ := hcmForHost(t, doc, host)["http_filters"].([]any)
	out := make([]map[string]any, 0, len(httpFilters))
	for _, f := range httpFilters {
		out = append(out, f.(map[string]any))
	}
	return out
}

func httpFilterNamesForHost(t *testing.T, doc map[string]any, host string) []string {
	t.Helper()
	filters := httpFiltersForHost(t, doc, host)
	names := make([]string, 0, len(filters))
	for _, f := range filters {
		names = append(names, f["name"].(string))
	}
	return names
}

func vhostForHost(t *testing.T, doc map[string]any, host string) map[string]any {
	t.Helper()
	vhosts, ok := hcmForHost(t, doc, host)["route_config"].(map[string]any)["virtual_hosts"].([]any)
	require.True(t, ok && len(vhosts) > 0, "the chain for "+host+" routes")
	return vhosts[0].(map[string]any)
}

func vhostHeadersRemoved(t *testing.T, doc map[string]any, host string) []any {
	t.Helper()
	raw, _ := vhostForHost(t, doc, host)["request_headers_to_remove"].([]any)
	return raw
}

func chainRoutesForHost(t *testing.T, doc map[string]any, host string) []map[string]any {
	t.Helper()
	raw, ok := vhostForHost(t, doc, host)["routes"].([]any)
	require.True(t, ok, "routes missing or not a slice for "+host)
	out := make([]map[string]any, 0, len(raw))
	for i, r := range raw {
		m, ok := r.(map[string]any)
		require.True(t, ok, "routes[%d] for %s is not a map", i, host)
		out = append(out, m)
	}
	return out
}

func agentRestartStatus(t *testing.T, r *AgentReconciler, name string) (int64, string) {
	t.Helper()
	u, err := r.dynamic.Resource(AgentsGVR).Namespace("test-agents").
		Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	restarts, _, _ := unstructured.NestedInt64(u.Object, "status", "agentPodRestarts")
	reason, _, _ := unstructured.NestedString(u.Object, "status", "agentPodRestartReason")
	return restarts, reason
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent informer main.go runs on the custom resources, wired into the reconciler.
func startAgentCache(t *testing.T, r *AgentReconciler) {
	t.Helper()
	factory := dynamicinformer.NewFilteredDynamicSharedInformerFactory(r.dynamic, 0, "test-agents", nil)
	agents := factory.ForResource(AgentsGVR)
	r.WithAgentCache(agents.Lister()).WithAgentCacheSynced(agents.Informer().HasSynced)
	factory.Start(t.Context().Done())
	require.True(t, cache.WaitForCacheSync(t.Context().Done(), agents.Informer().HasSynced))
}

func createdBeforeTheNetworkPolicyDeletes(t *testing.T, client *fake.Clientset, merged string) bool {
	t.Helper()
	created := -1
	for i, action := range client.Actions() {
		if action.GetVerb() == "create" && action.GetResource().Resource == "networkpolicies" &&
			action.(k8stesting.CreateAction).GetObject().(*networkingv1.NetworkPolicy).Name == merged {
			created = i
		}
		if del, ok := action.(k8stesting.DeleteAction); ok && del.GetResource().Resource == "networkpolicies" {
			require.NotEqual(t, -1, created, "%s went before %s was created", del.GetName(), merged)
			assert.Less(t, created, i, "%s went before %s was created", del.GetName(), merged)
		}
	}
	return created != -1
}
