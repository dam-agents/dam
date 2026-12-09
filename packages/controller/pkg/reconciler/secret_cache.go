package reconciler

import (
	"context"
	"slices"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/tools/cache"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

const (
	// UNIT_BOUNDARY_DESCRIPTION: the label cert-manager copies from an Agent's leaf Certificate onto the Secret it issues, so this selector finds exactly the leaves and nothing else.
	LeafSecretSelector = labelEnvoyLeaf
	// UNIT_BOUNDARY_DESCRIPTION: the label every object of an owner's runner carries, its token and its serving certificate included, so this selector finds the runner's Secrets and nothing else.
	RunnerSecretSelector = "app.kubernetes.io/component=" + vmRunnerComponent
)

// UNIT_BOUNDARY_DESCRIPTION: the running agents a change to a Secret reaches, so a rotated, revoked or relabelled Secret reaches a running machine on its own event rather than on the drift pass, which a settled running agent sits out. It is every running agent — the machine's own decision in vmRunning, so a sleeping agent is only read when it wakes — that reads this Secret: it names the agent's secretRef or imagePullSecretRef, or it is one of the install's image pull defaults, or it is the owner gateway's and the agent belongs to that owner. The Secret's own owner label is not what selects its readers: a secretRef is honoured only while the Secret carries it and an ownerless pull Secret is honoured for everyone, so the match is on the name and the secret as it is now, which is also what reaches the agents of the owner a relabelled Secret left. KNOWN CEILING: every Secret write in the namespace — the api-server's credential writes included, which watches of their own already answer — costs one pass over the running agents. Upgrade an index from Secret name to its readers if a fleet ever makes that pass too costly.
func (r *AgentReconciler) SecretReaders(secret metav1.Object) []string {
	if r.agentCache == nil {
		return nil
	}
	name := secret.GetName()
	gatewayOwner := ""
	if secret.GetLabels()["app.kubernetes.io/component"] == ownerGatewayComponent {
		gatewayOwner = AgentOwner(secret.GetLabels())
	}
	installDefault := slices.Contains(r.config.AgentBase.ImagePullSecrets, name)
	var names []string
	r.vmRunning.Range(func(key, value any) bool {
		agentName, ok := key.(string)
		running, _ := value.(bool)
		if !ok || !running {
			return true
		}
		obj, err := r.agentCache.ByNamespace(r.config.Namespace).Get(agentName)
		if err != nil {
			return true
		}
		agent, err := FromCacheObject[apiv1.Agent](obj)
		if err != nil {
			return true
		}
		if installDefault || agent.Spec.SecretRef == name || agent.Spec.ImagePullSecretRef == name ||
			(gatewayOwner != "" && AgentOwner(agent.Labels) == gatewayOwner) {
			names = append(names, agentName)
		}
		return true
	})
	return names
}

// UNIT_BOUNDARY_DESCRIPTION: a steady reconcile of a running machine read three Secrets live — the agent's leaf for the machine's MITM CA, the runner's token and the runner's serving certificate — and used one key of each. The watches keep the metadata a reconcile decides with and no payload at all: no key, no token, and no annotation, one of which can carry a whole manifest written by kubectl apply. The key a live read takes is remembered under the version the read returned, and served again only while the watch still reports that version. A Secret written since, a key never read, and a Secret the watch does not hold all read live.
func StripAgentSecret(obj interface{}) (interface{}, error) {
	s, ok := obj.(*corev1.Secret)
	if !ok {
		return obj, nil
	}
	s.Data, s.StringData, s.Annotations = nil, nil, nil
	return s, nil
}

// UNIT_BOUNDARY_DESCRIPTION: what a Secret is remembered by: the one key a read took and the version it was read at, or that the Secret is gone — deleted here or found deleted — which no watched copy may answer for until the watch drops it. A stamp of the controller's own keeps no key, since the read it was built from is not the read the key came from.
type secretMemoEntry struct {
	key, resourceVersion string
	value                []byte
	gone                 bool
}

// UNIT_BOUNDARY_DESCRIPTION: the two Secret watches main.go runs — the agents' leaves and their owners' runners' — each holding metadata alone. A write is never sent from either: they answer whether a Secret is already owned and what one key of it is, and whatever they cannot answer is read live, which is what every write is then built from. A reconciler built without them — the tests — reads live, and so does one whose watches have not listed yet, since an empty store answers nothing.
func (r *AgentReconciler) WithSecretCaches(leaves, runners cache.SharedIndexInformer) *AgentReconciler {
	r.leafSecretCache, r.runnerSecretCache = readsOwnWrites(leaves), readsOwnWrites(runners)
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: which watch holds a Secret, and what it holds of it: the metadata, and nothing of the payload.
func (r *AgentReconciler) watchingSecret(name string) (cache.MutationCache, *corev1.Secret) {
	for _, c := range []cache.MutationCache{r.leafSecretCache, r.runnerSecretCache} {
		if c == nil {
			continue
		}
		if obj, ok, err := c.GetByKey(r.config.Namespace + "/" + name); err == nil && ok {
			return c, obj.(*corev1.Secret)
		}
	}
	return nil, nil
}

// UNIT_BOUNDARY_DESCRIPTION: the metadata of a Secret the watches still hold, unless it is one the controller deleted or read as gone: the watch keeps a deleted Secret until it delivers the delete, and a leaf served from there would be the MITM CA of a gateway the agent has left.
func (r *AgentReconciler) cachedSecret(name string) (*corev1.Secret, bool) {
	if entry, ok := r.secretMemo.Load(name); ok && entry.(secretMemoEntry).gone {
		return nil, false
	}
	if _, sec := r.watchingSecret(name); sec != nil {
		return sec.DeepCopy(), true
	}
	return nil, false
}

// UNIT_BOUNDARY_DESCRIPTION: one key of a Secret, served from the payload a live read took while the watch still reports the version that read returned. Anything else answers nothing and the caller reads live.
func (r *AgentReconciler) cachedSecretKey(name, key string) (*corev1.Secret, bool) {
	cached, ok := r.cachedSecret(name)
	if !ok {
		return nil, false
	}
	entry, ok := r.secretMemo.Load(name)
	if !ok || entry.(secretMemoEntry).gone || entry.(secretMemoEntry).key != key || entry.(secretMemoEntry).resourceVersion != cached.ResourceVersion {
		return nil, false
	}
	cached.Data = map[string][]byte{key: entry.(secretMemoEntry).value}
	return cached, true
}

// UNIT_BOUNDARY_DESCRIPTION: remembers the key a live read took of a Secret, under the version that read returned, so the next reconcile is served from it until the Secret is written again. One key per Secret, so a read of another key of the same Secret misses and reads live. Only a Secret a watch selects is remembered: that watch's delete is what evicts the entry, and an entry for a Secret no watch delivers is one nothing would ever take back — one that lost the label is forgotten here and read live each time. A read is remembered only while the watch holds the same Secret: a read that started before a delete can finish after the watch delivered it and evicted what was remembered, and storing it then would put the revoked value back for good, as would storing a value of one incarnation under the name of the next. KNOWN CEILING: an entry outlives its Secret until a watch reports it gone or that name is read again, one entry per Secret however long it lives; a sweep of the remembered names against the watches is the upgrade if that ever adds up.
func (r *AgentReconciler) rememberSecretKey(sec *corev1.Secret, key string) {
	if r.leafSecretCache == nil && r.runnerSecretCache == nil {
		return
	}
	_, leaf := sec.Labels[labelEnvoyLeaf]
	if !leaf && sec.Labels["app.kubernetes.io/component"] != vmRunnerComponent {
		r.secretMemo.Delete(sec.Name)
		return
	}
	_, watched := r.watchingSecret(sec.Name)
	if watched == nil || watched.UID != "" && sec.UID != "" && watched.UID != sec.UID {
		return
	}
	r.secretMemo.Store(sec.Name, secretMemoEntry{key: key, resourceVersion: sec.ResourceVersion, value: sec.Data[key]})
}

// UNIT_BOUNDARY_DESCRIPTION: a Secret read as gone is answered for by nothing until a live read finds it again: the watch may still hold it, and a remembered key under the version it holds would outlive the Secret it was taken from.
func (r *AgentReconciler) forgetSecretKey(name string) {
	if _, ok := r.secretMemo.Load(name); ok {
		r.secretMemo.Store(name, secretMemoEntry{gone: true})
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the controller's own delete of a Secret, which takes the remembered key with it: the watch keeps a deleted Secret until it delivers the delete, and the agent's leaf must fall back to its owner gateway's leaf at once rather than on that delivery.
func (r *AgentReconciler) deleteSecret(ctx context.Context, name string, opts metav1.DeleteOptions) error {
	r.forgetSecretKey(name)
	return r.client.CoreV1().Secrets(r.config.Namespace).Delete(ctx, name, opts)
}

// UNIT_BOUNDARY_DESCRIPTION: nothing of a Secret the watch reports deleted is remembered: the watch holds no copy to serve, and a runner token whose owner and agents are all gone would otherwise sit in this process for as long as it runs.
func (r *AgentReconciler) ForgetSecret(name string) {
	r.secretMemo.Delete(name)
}
