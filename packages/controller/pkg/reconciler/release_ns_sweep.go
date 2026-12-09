package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"log/slog"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// UNIT_BOUNDARY_DESCRIPTION: an AuthorizationPolicy this release rendered for an Agent's ext-authz Service
// UNIT_BOUNDARY_DESCRIPTION: before gateways dialled the release's own Service. Nothing enforces it, and no gateway
// UNIT_BOUNDARY_DESCRIPTION: gets a new one, so every one found is removed at once rather than waited out.
const retiredExtAuthzPolicySuffix = "-extauthz-allow"

// UNIT_BOUNDARY_DESCRIPTION: the release-namespace half of the delete protocol: an Agent's ext-authz Service
// UNIT_BOUNDARY_DESCRIPTION: and its AuthorizationPolicies live beside the api-server, where an owner
// UNIT_BOUNDARY_DESCRIPTION: reference in the Agent namespace cannot reach them. The delete queue names them
// UNIT_BOUNDARY_DESCRIPTION: explicitly, and this sweep is the backstop for a delete that gave up or for an
// UNIT_BOUNDARY_DESCRIPTION: anchor removed out of band. A candidate whose row is still there is left alone,
// UNIT_BOUNDARY_DESCRIPTION: and one whose row is gone waits the same grace an anchor does, because a read that
// UNIT_BOUNDARY_DESCRIPTION: comes back empty is not proof the Agent is gone.
func (r *AgentReconciler) ReconcileOrphanReleaseNsResources(ctx context.Context) error {
	if !r.anchors {
		return nil
	}
	if err := r.assertStoreAbsorbed(ctx); err != nil {
		return err
	}
	agents, err := r.incarnationsOf(ctx)
	if err != nil {
		return fmt.Errorf("listing Agents for the release-namespace sweep: %w", err)
	}

	type candidate struct {
		key   string
		name  string
		agent string
		kind  string
	}
	var candidates []candidate
	var retired []string

	services, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).List(ctx, metav1.ListOptions{
		LabelSelector: LabelAgent,
	})
	if err != nil {
		return fmt.Errorf("listing per-agent Services in the release namespace: %w", err)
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

	policies, err := r.dynamic.Resource(authzPolicyGVR).Namespace(r.config.ReleaseNamespace).
		List(ctx, metav1.ListOptions{LabelSelector: LabelAgent})
	if err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("listing per-agent AuthorizationPolicies in the release namespace: %w", err)
	}
	if policies != nil {
		for i := range policies.Items {
			policy := &policies.Items[i]
			if strings.HasSuffix(policy.GetName(), retiredExtAuthzPolicySuffix) {
				retired = append(retired, policy.GetName())
				continue
			}
			candidates = append(candidates, candidate{
				key:   "authorizationpolicy/" + policy.GetName(),
				name:  policy.GetName(),
				agent: policy.GetLabels()[LabelAgent],
				kind:  "AuthorizationPolicy",
			})
		}
	}

	var errs []error
	for _, name := range retired {
		if err := r.deleteReleaseNsObject(ctx, "AuthorizationPolicy", name); err != nil {
			errs = append(errs, err)
			continue
		}
		slog.Info("release-namespace sweep: removed a retired per-agent ext-authz policy", "name", name)
	}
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
		if err := r.dynamic.Resource(authzPolicyGVR).Namespace(r.config.ReleaseNamespace).
			Delete(ctx, name, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
			return fmt.Errorf("deleting per-agent AuthorizationPolicy %s: %w", name, err)
		}
		return nil
	}
}
