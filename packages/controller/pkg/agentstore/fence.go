package agentstore

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const (
	ModeCRD      = "crd"
	ModePostgres = "postgres"
	ModeContract = "contract"
)

// UNIT_BOUNDARY_DESCRIPTION: ReadsPostgres is true from the release that reconciles the rows. An older
// UNIT_BOUNDARY_DESCRIPTION: build that still says false refuses the postgres mode, which is how a
// UNIT_BOUNDARY_DESCRIPTION: rollback target that predates the readers is kept off a switched cluster.
const ReadsPostgres = true

const (
	MarkerKey   = "store"
	KeyAbsorbed = "absorbed-at"
)

func MarkerName(releaseName string) string {
	return releaseName + "-agent-store"
}

func ReadsRows(mode string) bool {
	return mode == ModePostgres || mode == ModeContract
}

func Refusal(mode string, marker map[string]string) string {
	return RefusalFor(mode, marker, ReadsPostgres)
}

func RefusalFor(mode string, marker map[string]string, readsPostgres bool) string {
	marked := marker[MarkerKey]
	switched := marked == ModePostgres

	switch mode {
	case ModeCRD:
		if switched {
			return "the Agent store has switched to Postgres: this build reconciles the custom resources, which nothing writes any more. Deploy the release that reads Postgres."
		}
		if marked != "" && marked != ModeCRD {
			return fmt.Sprintf("the Agent store's marker names %q, which this build does not know: it understands %q and %q only, and a store it cannot read is one it must not serve.", marked, ModeCRD, ModePostgres)
		}
		return ""
	case ModePostgres, ModeContract:
		if !readsPostgres {
			return "this build reconciles the custom resources and carries no Postgres reader, so it refuses the Agent store's Postgres mode whatever the cluster's marker says. Deploy the release that reads Postgres."
		}
		if !switched {
			return "the Agent store is configured as Postgres but the custom resources have not been absorbed into it, so there is nothing to reconcile. Deploy the release that absorbs them first."
		}
		if marker[KeyAbsorbed] == "" {
			return "the Agent store is configured as Postgres but the absorb did not complete: the store's absorbed-at stamp is missing from its marker."
		}
		return ""
	default:
		return fmt.Sprintf("unknown Agent store mode %q: expected %q, %q or %q", mode, ModeCRD, ModePostgres, ModeContract)
	}
}

func ReadMarker(ctx context.Context, client kubernetes.Interface, namespace, name string) (map[string]string, error) {
	marker, err := client.CoreV1().ConfigMaps(namespace).Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the Agent store marker: %w", err)
	}
	if marker.Data == nil {
		return nil, nil
	}
	return marker.Data, nil
}

// UNIT_BOUNDARY_DESCRIPTION: WaitForAbsorb holds the controller's startup until the switch has absorbed the
// UNIT_BOUNDARY_DESCRIPTION: custom resources, because the switch rolls the api-server and the controller
// UNIT_BOUNDARY_DESCRIPTION: independently and an exit hands the restart to Kubernetes' backoff. Only that refusal
// UNIT_BOUNDARY_DESCRIPTION: waits. The bound covers the reads too, so a marker read that hangs ends at the bound,
// UNIT_BOUNDARY_DESCRIPTION: inside the startup probe's deadline: with the last marker read, which the caller
// UNIT_BOUNDARY_DESCRIPTION: refuses with today's message, or with the read's error when no read answered.
func WaitForAbsorb(ctx context.Context, client kubernetes.Interface, namespace, name, mode string, bound, interval time.Duration) (map[string]string, error) {
	waitCtx, cancel := context.WithTimeout(ctx, bound)
	defer cancel()
	var last map[string]string
	for attempt := 0; ; attempt++ {
		marker, err := ReadMarker(waitCtx, client, namespace, name)
		if err != nil {
			if attempt > 0 && ctx.Err() == nil && waitCtx.Err() != nil {
				return last, nil
			}
			return nil, err
		}
		last = marker
		if !ReadsRows(mode) || !ReadsPostgres || marker[MarkerKey] == ModePostgres {
			return marker, nil
		}
		if attempt == 0 {
			slog.Info("waiting for the switch to absorb the custom resources", "marker", name, "bound", bound)
		}
		select {
		case <-waitCtx.Done():
			return last, ctx.Err()
		case <-time.After(interval):
		}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: proves the write fence instead of assuming it. Once the rows own the fleet,
// UNIT_BOUNDARY_DESCRIPTION: the controller's identity must not be able to write an Agent or its status: the
// UNIT_BOUNDARY_DESCRIPTION: status subresource was the structural guarantee, and a ServiceAccount that still
// UNIT_BOUNDARY_DESCRIPTION: holds the verb could overwrite what the api-server wrote. The check asks the API
// UNIT_BOUNDARY_DESCRIPTION: server what this pod may do, so a chart that forgot the narrower Role stops the
// UNIT_BOUNDARY_DESCRIPTION: controller rather than leaving two writers.
func VerifyWriteFence(ctx context.Context, client kubernetes.Interface, namespace string) error {
	checks := []struct{ group, resource, verb string }{
		{"agent-platform.ai", "agents", "create"},
		{"agent-platform.ai", "agents", "update"},
		{"agent-platform.ai", "agents", "patch"},
		{"agent-platform.ai", "agents", "delete"},
		{"agent-platform.ai", "agents", "deletecollection"},
		{"agent-platform.ai", "agents/status", "update"},
		{"agent-platform.ai", "agents/status", "patch"},
	}
	for _, check := range checks {
		review, err := client.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{
			Spec: authorizationv1.SelfSubjectAccessReviewSpec{
				ResourceAttributes: &authorizationv1.ResourceAttributes{
					Namespace: namespace,
					Verb:      check.verb,
					Group:     check.group,
					Resource:  check.resource,
				},
			},
		}, metav1.CreateOptions{})
		if err != nil {
			return fmt.Errorf("asking whether this identity may still %s %s: %w", check.verb, check.resource, err)
		}
		if review.Status.Allowed {
			return fmt.Errorf("this controller's ServiceAccount can still %s %s in %s: the rows own the fleet, so the release that reads them must not keep the custom resource's write grants", check.verb, check.resource, namespace)
		}
	}
	return nil
}
