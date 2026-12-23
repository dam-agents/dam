package reconciler

import (
	"cmp"
	"context"
	stderrors "errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// UNIT_BOUNDARY_DESCRIPTION: an AuthorizationPolicy this release rendered for an Agent's ext-authz Service
// UNIT_BOUNDARY_DESCRIPTION: before gateways dialled the release's own Service. Nothing enforces it, and no gateway
// UNIT_BOUNDARY_DESCRIPTION: gets a new one, so every one found is removed at once rather than waited out.
const retiredExtAuthzPolicySuffix = "-extauthz-allow"

// UNIT_BOUNDARY_DESCRIPTION: how long after this process started a per-agent ext-authz Service may be retired. A pod's label says what the
// UNIT_BOUNDARY_DESCRIPTION: controller that set its template rendered, and a previous leader's last writes can still land after this process
// UNIT_BOUNDARY_DESCRIPTION: starts. A Service nothing dials costs nothing meanwhile, so the wait is free. The pass still lists and logs what it
// UNIT_BOUNDARY_DESCRIPTION: would retire.
const extAuthzRetireHold = 15 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: the label the old builder set on a per-agent ext-authz Service, and nothing else does, so a Service
// UNIT_BOUNDARY_DESCRIPTION: carrying it is the controller's to retire. `app.kubernetes.io/managed-by`, not the platform's own
// UNIT_BOUNDARY_DESCRIPTION: `agent-platform.ai/managed-by` that other objects carry.
const extAuthzServiceManagedBy = "app.kubernetes.io/managed-by"

// UNIT_BOUNDARY_DESCRIPTION: the per-agent ext-authz Services and legacy bootstrap ConfigMaps an earlier release wrote are retired here, from the sweep
// UNIT_BOUNDARY_DESCRIPTION: that already runs over the release namespace. A labelled gateway pod mounts only config that dials the shared host, so
// UNIT_BOUNDARY_DESCRIPTION: only a pod without the label can still need either. An Agent's own gateway holds back that Agent alone: its StatefulSet, or
// UNIT_BOUNDARY_DESCRIPTION: a pod of it, without the label. An owner gateway holds back every candidate: an Agent recreated under another owner can still
// UNIT_BOUNDARY_DESCRIPTION: be served by its old owner's gateway, so no map from Agent to owner is safe, and one Deployment, ReplicaSet or pod without the
// UNIT_BOUNDARY_DESCRIPTION: label, of any owner, waits the whole pass. That over-hold lasts only while the owner gateways roll after the release that
// UNIT_BOUNDARY_DESCRIPTION: labels them. The producers are read before the pods, so a pod an old workload makes after the pod read is caught by its
// UNIT_BOUNDARY_DESCRIPTION: template. A read that fails retires nothing this pass, and the next pass is ten minutes later.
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
	legacyBootstraps, err := r.legacyBootstrapConfigMaps(ctx)
	if err != nil {
		return err
	}
	if len(stale) == 0 && len(legacyBootstraps) == 0 {
		return nil
	}
	agents := make(map[string]bool, len(stale)+len(legacyBootstraps))
	for agent := range stale {
		agents[agent] = true
	}
	for agent := range legacyBootstraps {
		agents[agent] = true
	}
	// UNIT_BOUNDARY_DESCRIPTION: what makes pods is read parent-first and the pods last: a StatefulSet, and an owner's Deployment, then its ReplicaSets, then the pods. A pod
	// UNIT_BOUNDARY_DESCRIPTION: an unlabelled template creates after its parent was read is caught by that template or its unobserved generation, one a ReplicaSet creates
	// UNIT_BOUNDARY_DESCRIPTION: after the Deployment was read is caught by the ReplicaSet read next, and one created before the pod list is in it.
	held := map[string]string{}
	ownerHold, err := r.gatewayWorkloadHolds(ctx, agents, held)
	if err != nil {
		return err
	}
	podOwnerHold, err := r.gatewayPodHolds(ctx, agents, held)
	if err != nil {
		return err
	}
	if ownerHold = cmp.Or(ownerHold, podOwnerHold); ownerHold != "" {
		for agent := range agents {
			held[agent] = ownerHold
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: nothing is retired before this controller has run long enough for a previous leader's last writes to have landed: see extAuthzRetireHold. The pass still lists and says how much waits.
	if uptime := r.clockNow().Sub(r.startedAt); uptime < extAuthzRetireHold {
		slog.Info("release-namespace sweep: per-agent ext-authz Services wait out this controller's start",
			"candidates", len(agents), "heldBack", len(held), "uptime", uptime.Round(time.Second))
		return nil
	}
	var errs []error
	retired, retiredBootstraps := 0, 0
	for agent := range agents {
		if _, waiting := held[agent]; waiting {
			continue
		}
		if svc, ok := stale[agent]; ok {
			uid, version := svc.UID, svc.ResourceVersion
			err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Delete(ctx, svc.Name,
				metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version}})
			switch {
			case apierrors.IsNotFound(err) || apierrors.IsConflict(err):
				// UNIT_BOUNDARY_DESCRIPTION: a Service replaced or changed since the list is not the one judged here; the next pass judges it again.
			case err != nil:
				errs = append(errs, fmt.Errorf("retiring per-agent ext-authz Service %s: %w", svc.Name, err))
			default:
				retired++
			}
		}
		if cm, ok := legacyBootstraps[agent]; ok {
			uid, version := cm.UID, cm.ResourceVersion
			err := r.client.CoreV1().ConfigMaps(r.config.Namespace).Delete(ctx, legacyEnvoyBootstrapName(agent),
				metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version}})
			switch {
			case apierrors.IsNotFound(err) || apierrors.IsConflict(err):
				// UNIT_BOUNDARY_DESCRIPTION: a ConfigMap replaced or changed since the list is not the one judged here; the next pass judges it again.
			case err != nil:
				errs = append(errs, fmt.Errorf("retiring legacy bootstrap ConfigMap of %s: %w", agent, err))
			default:
				retiredBootstraps++
			}
		}
	}
	if retired > 0 || retiredBootstraps > 0 || len(held) > 0 {
		slog.Info("release-namespace sweep: per-agent ext-authz Services", "retired", retired, "retiredBootstraps", retiredBootstraps,
			"heldBack", len(held), "heldBy", heldBackSample(held))
	}
	return stderrors.Join(errs...)
}

// UNIT_BOUNDARY_DESCRIPTION: the legacy bootstrap ConfigMaps by Agent with their UIDs and resource versions, read as metadata: only the exact name an earlier release gave an
// UNIT_BOUNDARY_DESCRIPTION: Agent's bootstrap is a candidate, since the label is the new one's too.
func (r *AgentReconciler) legacyBootstrapConfigMaps(ctx context.Context) (map[string]metav1.PartialObjectMetadata, error) {
	listed, err := r.meta.Resource(configMapsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelAgent})
	if err != nil {
		return nil, fmt.Errorf("listing legacy bootstrap ConfigMaps: %w", err)
	}
	out := map[string]metav1.PartialObjectMetadata{}
	for i := range listed.Items {
		cm := &listed.Items[i]
		if agent := cm.Labels[LabelAgent]; agent != "" && cm.Name == legacyEnvoyBootstrapName(agent) {
			out[agent] = *cm
		}
	}
	return out, nil
}

// UNIT_BOUNDARY_DESCRIPTION: what holds a Service back through the workloads that make gateway pods. An Agent's own StatefulSet whose pod template lacks the
// UNIT_BOUNDARY_DESCRIPTION: shared label, or whose controller has not observed its latest generation, holds that Agent back, since a labelled template may be
// UNIT_BOUNDARY_DESCRIPTION: the one a pod creation from the previous generation's unlabelled template is still running ahead of. An owner gateway Deployment
// UNIT_BOUNDARY_DESCRIPTION: held the same way, and a ReplicaSet that is unlabelled and either has a replica or has not observed its generation, hold back every
// UNIT_BOUNDARY_DESCRIPTION: candidate: the name of the first is returned. A ReplicaSet at zero replicas has not settled until its controller observed the scale-down,
// UNIT_BOUNDARY_DESCRIPTION: since a pod creation from before it may still be in admission. A pod made right after a list would be past it, so the templates are read
// UNIT_BOUNDARY_DESCRIPTION: as well as the pods. The owner workloads are read parent-first, Deployments before ReplicaSets.
func (r *AgentReconciler) gatewayWorkloadHolds(ctx context.Context, agents map[string]bool, held map[string]string) (string, error) {
	statefulSets, err := r.client.AppsV1().StatefulSets(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelRole + "=" + RoleGateway})
	if err != nil {
		return "", fmt.Errorf("listing gateway StatefulSets: %w", err)
	}
	for i := range statefulSets.Items {
		sts := &statefulSets.Items[i]
		if sts.Spec.Template.Labels[labelExtAuthzShared] == "shared" && sts.Status.ObservedGeneration >= sts.Generation {
			continue
		}
		if agent := cmp.Or(sts.Labels[LabelPair], sts.Labels[LabelAgent]); agents[agent] {
			held[agent] = sts.Name
		}
	}
	ownerSelector := metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent}
	deployments, err := r.client.AppsV1().Deployments(r.config.Namespace).List(ctx, ownerSelector)
	if err != nil {
		return "", fmt.Errorf("listing owner gateways: %w", err)
	}
	ownerHold := ""
	for i := range deployments.Items {
		dep := &deployments.Items[i]
		if dep.Spec.Template.Labels[labelExtAuthzShared] != "shared" || dep.Status.ObservedGeneration < dep.Generation {
			ownerHold = cmp.Or(ownerHold, dep.Name)
		}
	}
	replicaSets, err := r.client.AppsV1().ReplicaSets(r.config.Namespace).List(ctx, ownerSelector)
	if err != nil {
		return "", fmt.Errorf("listing owner gateway ReplicaSets: %w", err)
	}
	for i := range replicaSets.Items {
		rs := &replicaSets.Items[i]
		settledAtZero := (rs.Spec.Replicas == nil || *rs.Spec.Replicas == 0) && rs.Status.Replicas == 0 && rs.Status.ObservedGeneration >= rs.Generation
		if rs.Spec.Template.Labels[labelExtAuthzShared] != "shared" && !settledAtZero {
			ownerHold = cmp.Or(ownerHold, rs.Name)
		}
	}
	return ownerHold, nil
}

// UNIT_BOUNDARY_DESCRIPTION: what holds an Agent back through the gateway pods that exist, read after everything that makes them. A pod without the
// UNIT_BOUNDARY_DESCRIPTION: shared label may still mount the Agent's per-agent config, whether it is starting, serving or terminating. An own gateway's pod
// UNIT_BOUNDARY_DESCRIPTION: holds back its Agent alone; the name of the first owner gateway pod without the label is returned, for the caller to hold back every candidate.
func (r *AgentReconciler) gatewayPodHolds(ctx context.Context, agents map[string]bool, held map[string]string) (string, error) {
	pods, err := r.metadataPods(ctx, LabelRole+"="+RoleGateway)
	if err != nil {
		return "", fmt.Errorf("listing gateway pods: %w", err)
	}
	ownerHold := ""
	for i := range pods {
		pod := &pods[i]
		if pod.Labels[labelExtAuthzShared] == "shared" {
			continue
		}
		if pod.Labels["app.kubernetes.io/component"] == ownerGatewayComponent {
			ownerHold = cmp.Or(ownerHold, pod.Name)
			continue
		}
		if agent := cmp.Or(pod.Labels[LabelPair], pod.Labels[LabelAgent]); agents[agent] {
			held[agent] = pod.Name
		}
	}
	return ownerHold, nil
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
