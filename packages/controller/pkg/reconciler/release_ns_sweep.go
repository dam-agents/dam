package reconciler

import (
	"cmp"
	"context"
	stderrors "errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"time"

	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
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

// UNIT_BOUNDARY_DESCRIPTION: the per-agent ext-authz Services an earlier release wrote are retired here, from the
// UNIT_BOUNDARY_DESCRIPTION: sweep that already runs over the release namespace, and on evidence a sweeping release
// UNIT_BOUNDARY_DESCRIPTION: can trust: a gateway pod holds back the Service of the Agent it serves until its pod
// UNIT_BOUNDARY_DESCRIPTION: template carries labelExtAuthzShared, which the controller sets only beside the
// UNIT_BOUNDARY_DESCRIPTION: configuration that dials the shared host. An unlabelled pod may still dial the per-agent
// UNIT_BOUNDARY_DESCRIPTION: host, and one of them counts as unlabelled while it is pending or terminating.
// UNIT_BOUNDARY_DESCRIPTION: an unlabelled owner gateway pod holds back every Service of its owner, since its files
// UNIT_BOUNDARY_DESCRIPTION: render every machine of that owner: the owner comes from the Agent, so a fleet list is
// UNIT_BOUNDARY_DESCRIPTION: paid only while such a pod lives. An owner a read cannot resolve is held back too, and a
// UNIT_BOUNDARY_DESCRIPTION: read that fails retires nothing this pass, which is the one state where waiting is free:
// UNIT_BOUNDARY_DESCRIPTION: the next pass is ten minutes later, and a Service nothing dials costs nothing meanwhile.
func (r *AgentReconciler) retireExtAuthzServices(ctx context.Context) error {
	services, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).List(ctx, metav1.ListOptions{LabelSelector: LabelAgent})
	if err != nil {
		return fmt.Errorf("listing per-agent Services in the release namespace: %w", err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: only what the old builder made is a candidate: the exact name its Agent's Service had, and the label it carried, so a Service someone else named alike stays.
	stale := make(map[string]corev1.Service, len(services.Items))
	for _, svc := range services.Items {
		agent := svc.Labels[LabelAgent]
		if agent == "" || svc.Name != r.config.ExtAuthzServiceName(agent) || svc.Labels[discoveryv1.LabelManagedBy] != "platform-controller" {
			continue
		}
		stale[agent] = svc
	}
	if len(stale) == 0 {
		return nil
	}
	unlabelled, err := r.gatewayPodsOnThePerAgentHost(ctx)
	if err != nil {
		return err
	}
	held := map[string]string{}
	var ownerPods []*metav1.PartialObjectMetadata
	for i := range unlabelled {
		pod := &unlabelled[i]
		if pod.Labels["app.kubernetes.io/component"] == ownerGatewayComponent {
			ownerPods = append(ownerPods, pod)
			continue
		}
		if agent := cmp.Or(pod.Labels[LabelPair], pod.Labels[LabelAgent]); agent != "" {
			if _, waiting := stale[agent]; waiting {
				held[agent] = pod.Name
			}
		}
	}
	if len(ownerPods) > 0 {
		heldByOwner, err := r.holdBackOwnerGatewayServices(ctx, stale, ownerPods)
		if err != nil {
			return err
		}
		maps.Copy(held, heldByOwner)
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

// UNIT_BOUNDARY_DESCRIPTION: the gateway pods this release cannot vouch for, as partial objects: the sweep asks about
// UNIT_BOUNDARY_DESCRIPTION: labels alone, so the pod specs the agent namespace holds stay out of it.
func (r *AgentReconciler) gatewayPodsOnThePerAgentHost(ctx context.Context) ([]metav1.PartialObjectMetadata, error) {
	listed, err := r.meta.Resource(podsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{
		LabelSelector: LabelRole + "=" + RoleGateway + "," + labelExtAuthzShared + " notin (shared)",
	})
	if err != nil {
		return nil, fmt.Errorf("listing gateway pods without the shared ext-authz label: %w", err)
	}
	return listed.Items, nil
}

// UNIT_BOUNDARY_DESCRIPTION: which of the waiting Services an unlabelled owner gateway pod holds back: those of every
// UNIT_BOUNDARY_DESCRIPTION: Agent whose owner it names, and those of Agents the fleet read does not place, since an
// UNIT_BOUNDARY_DESCRIPTION: owner it cannot read is one that pod may be. The fleet is read here and not from the
// UNIT_BOUNDARY_DESCRIPTION: sweep's own list, which runs after the anchors gate and only on the anchors side.
func (r *AgentReconciler) holdBackOwnerGatewayServices(ctx context.Context, stale map[string]corev1.Service, ownerPods []*metav1.PartialObjectMetadata) (map[string]string, error) {
	agents, err := r.backend.List(ctx, labels.Everything())
	if err != nil {
		return nil, fmt.Errorf("listing Agents to place an owner gateway's pods: %w", err)
	}
	owners := make(map[string]string, len(agents))
	for i := range agents {
		owners[agents[i].GetName()] = agents[i].GetLabels()[envoyOwnerLabel]
	}
	held := map[string]string{}
	for agent := range stale {
		owner := owners[agent]
		for _, pod := range ownerPods {
			if owner == "" || pod.Labels[envoyOwnerLabel] == owner {
				held[agent] = pod.Name
				break
			}
		}
	}
	return held, nil
}

// UNIT_BOUNDARY_DESCRIPTION: a few of what the pass held back and which pod held it, so an operator reading one log line
// UNIT_BOUNDARY_DESCRIPTION: sees a gateway that has not rolled yet rather than a sweep that stopped working.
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
