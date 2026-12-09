package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"log/slog"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// UNIT_BOUNDARY_DESCRIPTION: an AuthorizationPolicy this release rendered for an Agent's ext-authz Service
// UNIT_BOUNDARY_DESCRIPTION: before gateways dialled the release's own Service. Nothing enforces it, and no gateway
// UNIT_BOUNDARY_DESCRIPTION: gets a new one, so every one found is removed at once rather than waited out.
const retiredExtAuthzPolicySuffix = "-extauthz-allow"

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
	retireErr := r.retireExtAuthzPolicies(ctx)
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
