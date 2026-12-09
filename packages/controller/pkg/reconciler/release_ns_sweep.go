package reconciler

import (
	"cmp"
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	sigsyaml "sigs.k8s.io/yaml"
)

// UNIT_BOUNDARY_DESCRIPTION: an AuthorizationPolicy this release rendered for an Agent's ext-authz Service
// UNIT_BOUNDARY_DESCRIPTION: before gateways dialled the release's own Service. Nothing enforces it, and no gateway
// UNIT_BOUNDARY_DESCRIPTION: gets a new one, so every one found is removed at once rather than waited out.
const retiredExtAuthzPolicySuffix = "-extauthz-allow"

// UNIT_BOUNDARY_DESCRIPTION: how long after this process started a per-agent ext-authz Service may be retired. A label
// UNIT_BOUNDARY_DESCRIPTION: says what the controller that set a pod's template rendered; it does not say what the pod
// UNIT_BOUNDARY_DESCRIPTION: mounted. After a rollback to the release before this one and a roll forward, an owner
// UNIT_BOUNDARY_DESCRIPTION: gateway pod can carry the label while its files Secret still holds the per-agent clusters
// UNIT_BOUNDARY_DESCRIPTION: that release wrote, until this controller's owner rollout sweep rewrites the Secret and the
// UNIT_BOUNDARY_DESCRIPTION: kubelet syncs it into the pod; a previous leader's last writes can land after this process
// UNIT_BOUNDARY_DESCRIPTION: starts for the same reason. Both are minutes, and a Service nothing dials costs nothing
// UNIT_BOUNDARY_DESCRIPTION: meanwhile, so the wait is free. The pass still lists and logs what it would retire.
const extAuthzRetireHold = 15 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: how long an owner gateway's cluster file must have been seen clean before its Agents' per-agent
// UNIT_BOUNDARY_DESCRIPTION: Services go. A pod reads a rewritten files Secret on the kubelet's next sync, which a projected
// UNIT_BOUNDARY_DESCRIPTION: volume documents as up to a minute and a half, and this waits longer, so the last pod that
// UNIT_BOUNDARY_DESCRIPTION: read the file dialling the shared host is the one serving.
const extAuthzOwnerFilesSyncWait = 5 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: the label the old builder set on a per-agent ext-authz Service, and nothing else does, so a Service
// UNIT_BOUNDARY_DESCRIPTION: carrying it is the controller's to retire. `app.kubernetes.io/managed-by`, not the platform's own
// UNIT_BOUNDARY_DESCRIPTION: `agent-platform.ai/managed-by` that other objects carry.
const extAuthzServiceManagedBy = "app.kubernetes.io/managed-by"

// UNIT_BOUNDARY_DESCRIPTION: the per-agent ext-authz Services an earlier release wrote are retired here, from the sweep that
// UNIT_BOUNDARY_DESCRIPTION: already runs over the release namespace, and only on evidence a sweeping release can trust: the pod templates and
// UNIT_BOUNDARY_DESCRIPTION: workloads that make gateways, the pods that exist, and an owner gateway's own cluster file each say what is
// UNIT_BOUNDARY_DESCRIPTION: dialled, and any one of them naming the per-agent host holds its Agent's Service back. A pod counts whether it is
// UNIT_BOUNDARY_DESCRIPTION: starting, serving or terminating, and a template counts while it lacks the shared label, so a pod made after it was
// UNIT_BOUNDARY_DESCRIPTION: read is still caught. A labelled pod is asked about its bootstrap too: its ConfigMap must dial the shared host, hash to the digest
// UNIT_BOUNDARY_DESCRIPTION: the pod's template carries, and be older by a whole second than the pod.
// UNIT_BOUNDARY_DESCRIPTION: the holds are per owner wherever a gateway serves an owner: an owner gateway renders every machine of its owner, so
// UNIT_BOUNDARY_DESCRIPTION: an Agent whose owner cannot be read waits with every owner whose files are not proven. A read that fails retires
// UNIT_BOUNDARY_DESCRIPTION: nothing this pass, and the next pass is ten minutes later.
func (r *AgentReconciler) retireExtAuthzServices(ctx context.Context) error {
	services, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).List(ctx, metav1.ListOptions{LabelSelector: LabelAgent})
	if err != nil {
		return fmt.Errorf("listing per-agent Services in the release namespace: %w", err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: only what the old builder made is a candidate: the exact name its Agent's Service had, and the label it carried, so a Service someone else named alike stays.
	stale := make(map[string]corev1.Service, len(services.Items))
	for _, svc := range services.Items {
		agent := svc.Labels[LabelAgent]
		if agent == "" || svc.Name != r.config.ExtAuthzServiceName(agent) || svc.Labels[extAuthzServiceManagedBy] != "platform-controller" {
			continue
		}
		stale[agent] = svc
	}
	if len(stale) == 0 {
		return nil
	}
	candidates, err := r.candidateOwners(ctx, stale)
	if err != nil {
		return err
	}
	held := map[string]string{}
	if err := r.gatewayWorkloadHolds(ctx, candidates, held); err != nil {
		return err
	}
	bootstrapWrites, err := r.envoyBootstrapWrites(ctx)
	if err != nil {
		return err
	}
	proven, err := r.ownerFilesHolds(ctx, candidates, held)
	if err != nil {
		return err
	}
	// UNIT_BOUNDARY_DESCRIPTION: the pods are read after everything that makes them and after the files they mount: an old StatefulSet,
	// UNIT_BOUNDARY_DESCRIPTION: Deployment or ReplicaSet that starts a pod during this pass is caught by its template above, and a pod it started before
	// UNIT_BOUNDARY_DESCRIPTION: this read is in the list below. The ConfigMaps of the labelled pods in that list are read live right after it, because
	// UNIT_BOUNDARY_DESCRIPTION: they are about pods already seen: a pod that reads them later reads the same bytes or newer ones, and a write between
	// UNIT_BOUNDARY_DESCRIPTION: the two reads changes the write time the listed ConfigMap carried, which holds the Agent back.
	if err := r.gatewayPodHolds(ctx, candidates, bootstrapWrites, proven, held); err != nil {
		return err
	}
	// UNIT_BOUNDARY_DESCRIPTION: nothing is retired before this controller has run long enough to have rewritten every gateway's files, because a label is what a pod's template says and not what its mounted Secret holds: see extAuthzRetireHold. The pass still lists and says how much waits.
	if uptime := r.clockNow().Sub(r.startedAt); uptime < extAuthzRetireHold {
		slog.Info("release-namespace sweep: per-agent ext-authz Services wait out this controller's start",
			"candidates", len(stale), "heldBack", len(held), "uptime", uptime.Round(time.Second))
		return nil
	}
	var errs []error
	retired := 0
	for agent, svc := range stale {
		if _, waiting := held[agent]; waiting {
			continue
		}
		uid, version := svc.UID, svc.ResourceVersion
		err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Delete(ctx, svc.Name,
			metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version}})
		switch {
		case apierrors.IsNotFound(err) || apierrors.IsConflict(err):
			// UNIT_BOUNDARY_DESCRIPTION: a Service replaced or changed since the list is not the one judged here; the next pass judges it again.
			continue
		case err != nil:
			errs = append(errs, fmt.Errorf("retiring per-agent ext-authz Service %s: %w", svc.Name, err))
			continue
		}
		retired++
	}
	if retired > 0 || len(held) > 0 {
		slog.Info("release-namespace sweep: per-agent ext-authz Services", "retired", retired, "heldBack", len(held), "heldBy", heldBackSample(held))
	}
	return stderrors.Join(errs...)
}

// UNIT_BOUNDARY_DESCRIPTION: the candidates by owner, and the ones the fleet read does not place kept aside: a gateway of an owner
// UNIT_BOUNDARY_DESCRIPTION: holds back every candidate of that owner, and one it cannot place may be that owner's too, so it waits
// UNIT_BOUNDARY_DESCRIPTION: with them. One fleet list pays for every hold that is per owner, and it is read here rather than from the
// UNIT_BOUNDARY_DESCRIPTION: sweep's own list, which runs after the anchors gate and only on the anchors side.
type candidateAgents struct {
	all      map[string]bool
	byOwner  map[string][]string
	unplaced []string
}

func (r *AgentReconciler) candidateOwners(ctx context.Context, stale map[string]corev1.Service) (candidateAgents, error) {
	agents, err := r.backend.List(ctx, labels.Everything())
	if err != nil {
		return candidateAgents{}, fmt.Errorf("listing Agents to place a gateway: %w", err)
	}
	owners := make(map[string]string, len(agents))
	for i := range agents {
		owners[agents[i].GetName()] = agents[i].GetLabels()[envoyOwnerLabel]
	}
	out := candidateAgents{all: make(map[string]bool, len(stale)), byOwner: map[string][]string{}}
	for agent := range stale {
		out.all[agent] = true
		if owner := owners[agent]; owner != "" {
			out.byOwner[owner] = append(out.byOwner[owner], agent)
			continue
		}
		out.unplaced = append(out.unplaced, agent)
	}
	return out, nil
}

func (c candidateAgents) holdBack(held map[string]string, owner, by string) {
	for _, agent := range c.byOwner[owner] {
		held[agent] = by
	}
	for _, agent := range c.unplaced {
		held[agent] = by
	}
}

// UNIT_BOUNDARY_DESCRIPTION: what holds a Service back through the workloads that make gateway pods: an Agent's own StatefulSet and an
// UNIT_BOUNDARY_DESCRIPTION: owner's Deployment whose pod template lacks the shared label, and a ReplicaSet an owner gateway left with a
// UNIT_BOUNDARY_DESCRIPTION: replica, or a reported one, that an older template made. A pod made right after a list would be past it, so the
// UNIT_BOUNDARY_DESCRIPTION: templates are read as well as the pods. A ReplicaSet scaled to zero creates nothing and holds nothing back.
func (r *AgentReconciler) gatewayWorkloadHolds(ctx context.Context, candidates candidateAgents, held map[string]string) error {
	statefulSets, err := r.client.AppsV1().StatefulSets(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelRole + "=" + RoleGateway})
	if err != nil {
		return fmt.Errorf("listing gateway StatefulSets: %w", err)
	}
	for i := range statefulSets.Items {
		sts := &statefulSets.Items[i]
		if sts.Spec.Template.Labels[labelExtAuthzShared] == "shared" {
			continue
		}
		if agent := cmp.Or(sts.Labels[LabelPair], sts.Labels[LabelAgent]); candidates.all[agent] {
			held[agent] = sts.Name
		}
	}
	ownerSelector := metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent}
	replicaSets, err := r.client.AppsV1().ReplicaSets(r.config.Namespace).List(ctx, ownerSelector)
	if err != nil {
		return fmt.Errorf("listing owner gateway ReplicaSets: %w", err)
	}
	for i := range replicaSets.Items {
		rs := &replicaSets.Items[i]
		if rs.Spec.Template.Labels[labelExtAuthzShared] == "shared" || (rs.Spec.Replicas == nil || *rs.Spec.Replicas == 0) && rs.Status.Replicas == 0 {
			continue
		}
		candidates.holdBack(held, rs.Labels[envoyOwnerLabel], rs.Name)
	}
	deployments, err := r.client.AppsV1().Deployments(r.config.Namespace).List(ctx, ownerSelector)
	if err != nil {
		return fmt.Errorf("listing owner gateways: %w", err)
	}
	for i := range deployments.Items {
		dep := &deployments.Items[i]
		if dep.Spec.Template.Labels[labelExtAuthzShared] == "shared" {
			continue
		}
		candidates.holdBack(held, dep.Labels[envoyOwnerLabel], dep.Name)
	}
	return nil
}

// UNIT_BOUNDARY_DESCRIPTION: what holds a Service back through the gateway pods that exist, read after everything that makes them. A pod
// UNIT_BOUNDARY_DESCRIPTION: without the shared label may still dial its Agent's own ext-authz Service, whether it is starting, serving or
// UNIT_BOUNDARY_DESCRIPTION: terminating; a labelled one holds back its Agent too unless its ConfigMap proves what it started on, as
// UNIT_BOUNDARY_DESCRIPTION: bootstrapProvesPod tells. An owner gateway's pod holds back every Service of its owner, since an owner gateway
// UNIT_BOUNDARY_DESCRIPTION: renders every machine of that owner, and a labelled one is no proof either: it reads its files again on the kubelet's
// UNIT_BOUNDARY_DESCRIPTION: sync, so it holds its owner's Services back until those files are proven, and an owner whose files cannot be read at
// UNIT_BOUNDARY_DESCRIPTION: all stays held while a pod of it lives.
func (r *AgentReconciler) gatewayPodHolds(ctx context.Context, candidates candidateAgents, bootstrapWrites map[string]time.Time, proven provenOwners, held map[string]string) error {
	pods, err := r.metadataPods(ctx, LabelRole+"="+RoleGateway)
	if err != nil {
		return fmt.Errorf("listing gateway pods: %w", err)
	}
	liveBootstraps := map[string]*corev1.ConfigMap{}
	for i := range pods {
		pod := &pods[i]
		owner := pod.Labels[envoyOwnerLabel]
		if pod.Labels["app.kubernetes.io/component"] == ownerGatewayComponent {
			switch {
			case pod.Labels[labelExtAuthzShared] != "shared":
				candidates.holdBack(held, owner, pod.Name)
			case !proven.has(owner):
				candidates.holdBack(held, owner, "files of "+owner)
			}
			continue
		}
		agent := cmp.Or(pod.Labels[LabelPair], pod.Labels[LabelAgent])
		if !candidates.all[agent] {
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: Envoy reads its bootstrap once, at start, and a pod's start time says nothing of what was written: a rollback
		// UNIT_BOUNDARY_DESCRIPTION: writes the legacy bytes and a still-labelled StatefulSet starts a pod on them before a roll forward repairs them. So a
		// UNIT_BOUNDARY_DESCRIPTION: labelled pod counts only when it started in a later second than the last write of its ConfigMap, and that ConfigMap
		// UNIT_BOUNDARY_DESCRIPTION: now dials the shared host and hashes to the digest the pod's template carries. A pod with no ConfigMap, or one whose
		// UNIT_BOUNDARY_DESCRIPTION: write time no manager recorded, is proven by nothing.
		written, found := bootstrapWrites[agent]
		if pod.Labels[labelExtAuthzShared] != "shared" || !found || pod.CreationTimestamp.Unix() <= written.Unix() {
			held[agent] = pod.Name
			continue
		}
		cm, seen := liveBootstraps[agent]
		if !seen {
			cm, err = r.client.CoreV1().ConfigMaps(r.config.Namespace).Get(ctx, EnvoyBootstrapName(agent), metav1.GetOptions{})
			if apierrors.IsNotFound(err) {
				cm, err = nil, nil
			}
			if err != nil {
				return fmt.Errorf("reading the envoy bootstrap of %s: %w", agent, err)
			}
			liveBootstraps[agent] = cm
		}
		if !r.bootstrapProvesPod(cm, written, pod.Annotations[annGatewayBootstrapRev]) {
			held[agent] = pod.Name
		}
	}
	return nil
}

// UNIT_BOUNDARY_DESCRIPTION: when a manager last wrote an object, from its managed fields, and whether any manager recorded a time at all: an object
// UNIT_BOUNDARY_DESCRIPTION: with none says nothing of when its bytes changed, and its creation is not a stand-in.
func lastManagedWrite(fields []metav1.ManagedFieldsEntry) (time.Time, bool) {
	var written time.Time
	for _, manager := range fields {
		if manager.Time != nil && manager.Time.Time.After(written) {
			written = manager.Time.Time
		}
	}
	return written, !written.IsZero()
}

// UNIT_BOUNDARY_DESCRIPTION: when each Agent's envoy bootstrap was last written, from the managed fields of its ConfigMap and none of its bytes. An
// UNIT_BOUNDARY_DESCRIPTION: Agent whose ConfigMap no manager timestamped is left out.
func (r *AgentReconciler) envoyBootstrapWrites(ctx context.Context) (map[string]time.Time, error) {
	listed, err := r.meta.Resource(configMapsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelAgent})
	if err != nil {
		return nil, fmt.Errorf("listing envoy bootstrap ConfigMaps: %w", err)
	}
	writes := make(map[string]time.Time, len(listed.Items))
	for i := range listed.Items {
		cm := &listed.Items[i]
		agent := cm.Labels[LabelAgent]
		if agent == "" || cm.Name != EnvoyBootstrapName(agent) {
			continue
		}
		if written, ok := lastManagedWrite(cm.ManagedFields); ok {
			writes[agent] = written
		}
	}
	return writes, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether a live bootstrap ConfigMap is evidence for a labelled pod: it was not written again since the listed write the pod
// UNIT_BOUNDARY_DESCRIPTION: was judged against, its ext-authz clusters dial the shared host and no per-agent one, and its bytes hash to the digest the
// UNIT_BOUNDARY_DESCRIPTION: pod's template carries, so the pod started on these bytes and not on others.
func (r *AgentReconciler) bootstrapProvesPod(cm *corev1.ConfigMap, listedWrite time.Time, podRev string) bool {
	if cm == nil || podRev == "" || podRev != bootstrapRev(cm) {
		return false
	}
	if written, ok := lastManagedWrite(cm.ManagedFields); !ok || !written.Equal(listedWrite) {
		return false
	}
	return bootstrapDialsOnly(cm.Data["envoy.yaml"], r.config.ExtAuthzHost())
}

// UNIT_BOUNDARY_DESCRIPTION: whether every ext-authz cluster of a rendered bootstrap dials the given host. A bootstrap that does not parse, or has no
// UNIT_BOUNDARY_DESCRIPTION: such cluster, proves nothing. The listener names the per-agent host as the gRPC authority on purpose, so only the cluster
// UNIT_BOUNDARY_DESCRIPTION: addresses are asked.
func bootstrapDialsOnly(envoyYAML, host string) bool {
	var file struct {
		StaticResources struct {
			Clusters []struct {
				Name           string `json:"name"`
				LoadAssignment struct {
					Endpoints []struct {
						LBEndpoints []struct {
							Endpoint struct {
								Address struct {
									SocketAddress struct {
										Address string `json:"address"`
									} `json:"socket_address"`
								} `json:"address"`
							} `json:"endpoint"`
						} `json:"lb_endpoints"`
					} `json:"endpoints"`
				} `json:"load_assignment"`
			} `json:"clusters"`
		} `json:"static_resources"`
	}
	if sigsyaml.Unmarshal([]byte(envoyYAML), &file) != nil {
		return false
	}
	dials := 0
	for _, cluster := range file.StaticResources.Clusters {
		if !strings.HasPrefix(cluster.Name, "ext_authz_cluster") {
			continue
		}
		for _, endpoint := range cluster.LoadAssignment.Endpoints {
			for _, lb := range endpoint.LBEndpoints {
				if lb.Endpoint.Address.SocketAddress.Address != host {
					return false
				}
				dials++
			}
		}
	}
	return dials > 0
}

// UNIT_BOUNDARY_DESCRIPTION: the owners whose files were proven this pass: the ones whose Agents may be retired, and the ones whose pods stop
// UNIT_BOUNDARY_DESCRIPTION: holding their Agents back.
type provenOwners map[string]bool

func (p provenOwners) has(owner string) bool { return p[owner] }

// UNIT_BOUNDARY_DESCRIPTION: proves the owners whose files dial the shared ext-authz Service, and holds back those whose files do not or whose
// UNIT_BOUNDARY_DESCRIPTION: pods are still to read them. Every owner that has such a file is read, and every owner whose Agents have a candidate
// UNIT_BOUNDARY_DESCRIPTION: too: a file that names a per-agent host proves nothing, and a clean one counts only once the kubelet has had the sync
// UNIT_BOUNDARY_DESCRIPTION: wait to carry it into the pods. An owner with no file is left out of the reads, since a file that is not there proves
// UNIT_BOUNDARY_DESCRIPTION: nothing either; a pod of that owner is what holds its Agents back, and a labelled one cannot run without its files.
func (r *AgentReconciler) ownerFilesHolds(ctx context.Context, candidates candidateAgents, held map[string]string) (provenOwners, error) {
	files, err := r.ownerGatewayFiles(ctx)
	if err != nil {
		return nil, err
	}
	perAgentHost := r.config.ReleaseName + "-extauthz-"
	proven := provenOwners{}
	owners := make(map[string]bool, len(files)+len(candidates.byOwner))
	for owner := range files {
		owners[owner] = true
	}
	for owner := range candidates.byOwner {
		owners[owner] = true
	}
	for _, owner := range slices.Sorted(maps.Keys(owners)) {
		name := ownerGatewayName(r.config.ReleaseName, owner)
		secret, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
		if apierrors.IsNotFound(err) {
			r.ownerFilesClean.Delete(owner)
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("reading the owner gateway's files of %s: %w", owner, err)
		}
		if ownerFilesDialPerAgentHost(secret.Data[ownerGatewayCDSKey], perAgentHost) {
			r.ownerFilesClean.Delete(owner)
			candidates.holdBack(held, owner, "files "+name)
			continue
		}
		first, seen := r.ownerFilesClean.LoadOrStore(owner, r.clockNow())
		if !seen || r.clockNow().Sub(first.(time.Time)) < extAuthzOwnerFilesSyncWait {
			candidates.holdBack(held, owner, "files "+name)
			continue
		}
		proven[owner] = true
	}
	return proven, nil
}

// UNIT_BOUNDARY_DESCRIPTION: the owners that have owner gateway files, from the labels and names of their Secrets and none of their contents:
// UNIT_BOUNDARY_DESCRIPTION: an owner gateway's files are one Secret beside its leaf, and both carry the same labels, so only the one named after
// UNIT_BOUNDARY_DESCRIPTION: its owner is its files.
func (r *AgentReconciler) ownerGatewayFiles(ctx context.Context) (map[string]bool, error) {
	listed, err := r.meta.Resource(secretsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{
		LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + LabelRole + "=" + RoleGateway,
	})
	if err != nil {
		return nil, fmt.Errorf("listing owner gateway files: %w", err)
	}
	owners := make(map[string]bool, len(listed.Items))
	for i := range listed.Items {
		secret := &listed.Items[i]
		if owner := secret.Labels[envoyOwnerLabel]; owner != "" && secret.Name == ownerGatewayName(r.config.ReleaseName, owner) {
			owners[owner] = true
		}
	}
	return owners, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether an owner gateway's cluster file still names a per-agent ext-authz host, read from the addresses of
// UNIT_BOUNDARY_DESCRIPTION: its clusters rather than from the text: the listener file names the per-agent host on purpose, as the gRPC
// UNIT_BOUNDARY_DESCRIPTION: authority the api-server reads its Agent from, so only clusters are asked. A file this release cannot parse
// UNIT_BOUNDARY_DESCRIPTION: reads as dialling it, since nothing then proves what the pod has.
func ownerFilesDialPerAgentHost(cds []byte, perAgentHost string) bool {
	var file struct {
		Resources []struct {
			LoadAssignment struct {
				Endpoints []struct {
					LBEndpoints []struct {
						Endpoint struct {
							Address struct {
								SocketAddress struct {
									Address string `json:"address"`
								} `json:"socket_address"`
							} `json:"address"`
						} `json:"endpoint"`
					} `json:"lb_endpoints"`
				} `json:"endpoints"`
			} `json:"load_assignment"`
		} `json:"resources"`
	}
	if json.Unmarshal(cds, &file) != nil {
		return true
	}
	for _, resource := range file.Resources {
		for _, endpoint := range resource.LoadAssignment.Endpoints {
			for _, lb := range endpoint.LBEndpoints {
				if strings.HasPrefix(lb.Endpoint.Address.SocketAddress.Address, perAgentHost) {
					return true
				}
			}
		}
	}
	return false
}

// UNIT_BOUNDARY_DESCRIPTION: gateway pods as partial objects, so the pod specs the agent namespace holds stay out of a pass that asks about labels
// UNIT_BOUNDARY_DESCRIPTION: alone.
func (r *AgentReconciler) metadataPods(ctx context.Context, selector string) ([]metav1.PartialObjectMetadata, error) {
	listed, err := r.meta.Resource(podsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return nil, err
	}
	return listed.Items, nil
}

// UNIT_BOUNDARY_DESCRIPTION: a few of what the pass held back and which gateway held it — a pod, a workload's template, or an
// UNIT_BOUNDARY_DESCRIPTION: owner's files — so an operator reading one log line sees a gateway that has not rolled yet rather
// UNIT_BOUNDARY_DESCRIPTION: than a sweep that stopped working.
func heldBackSample(held map[string]string) []string {
	sample := make([]string, 0, len(held))
	for agent, pod := range held {
		sample = append(sample, agent+" by "+pod)
	}
	slices.Sort(sample)
	if len(sample) > heldBackSampleSize {
		sample = sample[:heldBackSampleSize]
	}
	return sample
}

const heldBackSampleSize = 5

// UNIT_BOUNDARY_DESCRIPTION: removes the retired ext-authz policies in either Agent store, the custom resources
// UNIT_BOUNDARY_DESCRIPTION: included, where the orphan sweep below does not run. A policy is removed only when
// UNIT_BOUNDARY_DESCRIPTION: the controller made it: its name is its labelled Agent's plus the suffix, and it carries
// UNIT_BOUNDARY_DESCRIPTION: the controller's managed-by label, so a policy someone else named alike stays.
func (r *AgentReconciler) retireExtAuthzPolicies(ctx context.Context) error {
	policies, err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).
		List(ctx, metav1.ListOptions{LabelSelector: envoyManagedByLabel + "=platform-controller," + LabelAgent})
	if err != nil {
		if apierrors.IsNotFound(err) {
			return nil
		}
		return fmt.Errorf("listing retired ext-authz AuthorizationPolicies: %w", err)
	}
	var errs []error
	for i := range policies.Items {
		policy := &policies.Items[i]
		name := policy.GetName()
		if name != policy.GetLabels()[LabelAgent]+retiredExtAuthzPolicySuffix {
			continue
		}
		uid, version := policy.GetUID(), policy.GetResourceVersion()
		err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).Delete(ctx, name,
			metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version}})
		switch {
		case apierrors.IsNotFound(err) || apierrors.IsConflict(err):
			// UNIT_BOUNDARY_DESCRIPTION: a policy replaced or changed since the list is not the one judged here; the next pass judges it again.
			continue
		case err != nil:
			errs = append(errs, fmt.Errorf("deleting retired ext-authz AuthorizationPolicy %s: %w", name, err))
			continue
		}
		slog.Info("release-namespace sweep: removed a retired per-agent ext-authz policy", "name", name)
	}
	return stderrors.Join(errs...)
}

// UNIT_BOUNDARY_DESCRIPTION: the release-namespace half of the delete protocol: an Agent's ext-authz Service
// UNIT_BOUNDARY_DESCRIPTION: and its AuthorizationPolicies live beside the api-server, where an owner
// UNIT_BOUNDARY_DESCRIPTION: reference in the Agent namespace cannot reach them. The delete queue names them
// UNIT_BOUNDARY_DESCRIPTION: explicitly, and this sweep is the backstop for a delete that gave up or for an
// UNIT_BOUNDARY_DESCRIPTION: anchor removed out of band. A candidate whose row is still there is left alone,
// UNIT_BOUNDARY_DESCRIPTION: and one whose row is gone waits the same grace an anchor does, because a read that
// UNIT_BOUNDARY_DESCRIPTION: comes back empty is not proof the Agent is gone.
func (r *AgentReconciler) ReconcileOrphanReleaseNsResources(ctx context.Context) error {
	retireErr := stderrors.Join(r.retireExtAuthzPolicies(ctx), r.retireExtAuthzServices(ctx))
	if !r.anchors {
		return retireErr
	}
	if err := r.assertStoreAbsorbed(ctx); err != nil {
		return stderrors.Join(retireErr, err)
	}
	agents, err := r.incarnationsOf(ctx)
	if err != nil {
		return stderrors.Join(retireErr, fmt.Errorf("listing Agents for the release-namespace sweep: %w", err))
	}

	type candidate struct {
		key   string
		name  string
		agent string
		kind  string
	}
	var candidates []candidate

	services, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).List(ctx, metav1.ListOptions{
		LabelSelector: LabelAgent,
	})
	if err != nil {
		return stderrors.Join(retireErr, fmt.Errorf("listing per-agent Services in the release namespace: %w", err))
	}
	for i := range services.Items {
		svc := &services.Items[i]
		candidates = append(candidates, candidate{
			key:   "service/" + svc.Name,
			name:  svc.Name,
			agent: svc.Labels[LabelAgent],
			kind:  "Service",
		})
	}

	policies, err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).
		List(ctx, metav1.ListOptions{LabelSelector: LabelAgent})
	if err != nil && !apierrors.IsNotFound(err) {
		return stderrors.Join(retireErr, fmt.Errorf("listing per-agent AuthorizationPolicies in the release namespace: %w", err))
	}
	if policies != nil {
		for i := range policies.Items {
			policy := &policies.Items[i]
			candidates = append(candidates, candidate{
				key:   "authorizationpolicy/" + policy.GetName(),
				name:  policy.GetName(),
				agent: policy.GetLabels()[LabelAgent],
				kind:  "AuthorizationPolicy",
			})
		}
	}

	errs := []error{retireErr}
	for _, one := range candidates {
		if one.agent == "" {
			continue
		}
		key := orphanReleasePrefix + one.key
		if _, live := agents[one.agent]; live {
			r.orphans.clear(key)
			continue
		}
		live, err := r.backend.Get(ctx, one.agent)
		switch {
		case err == nil && live != nil:
			r.orphans.clear(key)
			continue
		case err != nil && !apierrors.IsNotFound(err):
			slog.Warn("release-namespace sweep: reading an Agent failed", "agent", one.agent, "error", err)
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: the grace is measured from the read that confirmed the Agent gone, not from the pass's start, so a slow fleet read cannot shorten it.
		_, first, expired := r.orphans.check(key, r.clockNow(), orphanGrace)
		if first {
			slog.Info("release-namespace sweep: an object's Agent is gone; it is removed if that lasts",
				"kind", one.kind, "name", one.name, "grace", orphanGrace)
			continue
		}
		if !expired {
			continue
		}
		if err := r.deleteReleaseNsObject(ctx, one.kind, one.name); err != nil {
			errs = append(errs, err)
			continue
		}
		r.orphans.clear(key)
		slog.Info("release-namespace sweep: removed an orphan", "kind", one.kind, "name", one.name, "agent", one.agent)
	}
	return stderrors.Join(errs...)
}

func (r *AgentReconciler) deleteReleaseNsObject(ctx context.Context, kind, name string) error {
	switch kind {
	case "Service":
		if err := r.client.CoreV1().Services(r.config.ReleaseNamespace).
			Delete(ctx, name, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
			return fmt.Errorf("deleting per-agent Service %s: %w", name, err)
		}
		return nil
	default:
		if err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).
			Delete(ctx, name, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
			return fmt.Errorf("deleting per-agent AuthorizationPolicy %s: %w", name, err)
		}
		r.forgotChild(r.config.ReleaseNamespace, "AuthorizationPolicy", name)
		return nil
	}
}
