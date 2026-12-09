package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"slices"
	"strings"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/util/retry"
)

// UNIT_BOUNDARY_DESCRIPTION: hands an Agent's existing children to its anchor at the switch. The
// UNIT_BOUNDARY_DESCRIPTION: reconcile adopts a child it renders, but a reconcile can fail before it reaches
// UNIT_BOUNDARY_DESCRIPTION: one — a machine on an unreachable runner is enough — and the anchor pass is the only
// UNIT_BOUNDARY_DESCRIPTION: step the api-server's barrier waits for. So the pass itself lists what the anchor
// UNIT_BOUNDARY_DESCRIPTION: owns and converges the owner references, whatever the fleet is doing: a child left
// UNIT_BOUNDARY_DESCRIPTION: owned by a custom resource that the contract release deletes would be garbage-collected
// UNIT_BOUNDARY_DESCRIPTION: with it, taking a live machine.
type childKind struct {
	kind   string
	list   func(ctx context.Context) ([]metav1.Object, error)
	get    func(ctx context.Context, name string) (metav1.Object, error)
	update func(ctx context.Context, object metav1.Object) error
}

type listedChild struct {
	childKind
	object metav1.Object
}

// UNIT_BOUNDARY_DESCRIPTION: errAnchorReplaced marks an Agent whose anchor is no longer the one the pass
// UNIT_BOUNDARY_DESCRIPTION: listed: the Agent was deleted, and maybe created again, while the pass ran. Writing
// UNIT_BOUNDARY_DESCRIPTION: the listed anchor into a child would hand it to an anchor that is gone, and garbage
// UNIT_BOUNDARY_DESCRIPTION: collection would delete it, so nothing more is written for that Agent this round.
var errAnchorReplaced = stderrors.New("the anchor is no longer the one the pass listed")

// UNIT_BOUNDARY_DESCRIPTION: adopt moves one child under the anchor. A conflict means a reconcile wrote the same
// UNIT_BOUNDARY_DESCRIPTION: object meanwhile, so that one child is read again and the pass stops as soon as the
// UNIT_BOUNDARY_DESCRIPTION: write it lost no longer changes anything. A child that names another anchor is
// UNIT_BOUNDARY_DESCRIPTION: taken from it only once confirmAnchor shows the pass's anchor is still the current one.
func (c childKind) adopt(ctx context.Context, object metav1.Object, owner metav1.OwnerReference, confirmAnchor func() error) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		if !needsAdoption(object.GetOwnerReferences(), owner) {
			return nil
		}
		if namesAnotherAnchor(object.GetOwnerReferences(), owner) {
			if err := confirmAnchor(); err != nil {
				return err
			}
		}
		object.SetOwnerReferences(adoptOwnerRefs(object.GetOwnerReferences(), owner))
		err := c.update(ctx, object)
		if apierrors.IsNotFound(err) {
			return nil
		}
		if !apierrors.IsConflict(err) {
			return err
		}
		fresh, getErr := c.get(ctx, object.GetName())
		if apierrors.IsNotFound(getErr) {
			return nil
		}
		if getErr != nil {
			return getErr
		}
		object = fresh
		return err
	})
}

func namesAnotherAnchor(refs []metav1.OwnerReference, owner metav1.OwnerReference) bool {
	return slices.ContainsFunc(refs, func(ref metav1.OwnerReference) bool {
		return isAnchorRef(ref) && ref.UID != owner.UID
	})
}

func isAgentRef(ref metav1.OwnerReference) bool {
	gv, err := schema.ParseGroupVersion(ref.APIVersion)
	return err == nil && gv.Group == agentGVK.Group && ref.Kind == agentGVK.Kind
}

func isAnchorRef(ref metav1.OwnerReference) bool {
	return ref.APIVersion == "v1" && ref.Kind == "ConfigMap" && strings.HasSuffix(ref.Name, anchorSuffix)
}

// UNIT_BOUNDARY_DESCRIPTION: childAgent names the Agent a listed object belongs to. The label is how the
// UNIT_BOUNDARY_DESCRIPTION: reconcile marks what it renders, but cert-manager issues the envoy leaf Secret
// UNIT_BOUNDARY_DESCRIPTION: without it, and that Secret names the custom resource as its owner until it is
// UNIT_BOUNDARY_DESCRIPTION: adopted. An object without the label counts only through an owner reference to this
// UNIT_BOUNDARY_DESCRIPTION: platform's Agent group whose UID is the incarnation the store holds for that name, so
// UNIT_BOUNDARY_DESCRIPTION: another product's Agent of the same name, or any other owner, is never touched.
func childAgent(object metav1.Object, incarnations map[string]types.UID) string {
	if name := object.GetLabels()[LabelAgent]; name != "" {
		return name
	}
	for _, ref := range object.GetOwnerReferences() {
		if isAgentRef(ref) && ref.UID != "" && incarnations[ref.Name] == ref.UID {
			return ref.Name
		}
	}
	return ""
}

func (r *AgentReconciler) childKinds() []childKind {
	namespace := r.config.Namespace
	kinds := []childKind{
		typedChildKind[*appsv1.StatefulSet, *appsv1.StatefulSetList]("StatefulSet", r.client.AppsV1().StatefulSets(namespace)),
		typedChildKind[*corev1.Service, *corev1.ServiceList]("Service", r.client.CoreV1().Services(namespace)),
		typedChildKind[*corev1.ServiceAccount, *corev1.ServiceAccountList]("ServiceAccount", r.client.CoreV1().ServiceAccounts(namespace)),
		typedChildKind[*corev1.ConfigMap, *corev1.ConfigMapList]("ConfigMap", r.client.CoreV1().ConfigMaps(namespace)),
		typedChildKind[*networkingv1.NetworkPolicy, *networkingv1.NetworkPolicyList]("NetworkPolicy", r.client.NetworkingV1().NetworkPolicies(namespace)),
		typedChildKind[*corev1.Secret, *corev1.SecretList]("Secret", r.client.CoreV1().Secrets(namespace)),
	}
	for _, gvr := range []schema.GroupVersionResource{CertificateGVR, authzPolicyGVR} {
		kinds = append(kinds, dynamicChildKind(gvr.Resource, r.dynamic.Resource(gvr).Namespace(namespace)))
	}
	return kinds
}

type typedChildClient[PT metav1.Object, L runtime.Object] interface {
	List(ctx context.Context, opts metav1.ListOptions) (L, error)
	Get(ctx context.Context, name string, opts metav1.GetOptions) (PT, error)
	Update(ctx context.Context, object PT, opts metav1.UpdateOptions) (PT, error)
}

func typedChildKind[PT metav1.Object, L runtime.Object](kind string, client typedChildClient[PT, L]) childKind {
	return childKind{
		kind: kind,
		list: func(ctx context.Context) ([]metav1.Object, error) {
			typedList, err := client.List(ctx, metav1.ListOptions{})
			if err != nil {
				return nil, err
			}
			items, err := meta.ExtractList(typedList)
			if err != nil {
				return nil, err
			}
			objects := make([]metav1.Object, 0, len(items))
			for _, item := range items {
				object, err := meta.Accessor(item)
				if err != nil {
					return nil, err
				}
				objects = append(objects, object)
			}
			return objects, nil
		},
		get: func(ctx context.Context, name string) (metav1.Object, error) {
			object, err := client.Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return nil, err
			}
			return object, nil
		},
		update: func(ctx context.Context, object metav1.Object) error {
			typed, ok := object.(PT)
			if !ok {
				return fmt.Errorf("a %s that is a %T", kind, object)
			}
			_, err := client.Update(ctx, typed, metav1.UpdateOptions{})
			return err
		},
	}
}

func dynamicChildKind(kind string, client dynamic.ResourceInterface) childKind {
	return childKind{
		kind: kind,
		list: func(ctx context.Context) ([]metav1.Object, error) {
			list, err := client.List(ctx, metav1.ListOptions{})
			if err != nil {
				if isNoMatch(err) {
					return nil, nil
				}
				return nil, err
			}
			objects := make([]metav1.Object, 0, len(list.Items))
			for i := range list.Items {
				objects = append(objects, list.Items[i].DeepCopy())
			}
			return objects, nil
		},
		get: func(ctx context.Context, name string) (metav1.Object, error) {
			return client.Get(ctx, name, metav1.GetOptions{})
		},
		update: func(ctx context.Context, object metav1.Object) error {
			u, ok := object.(*unstructured.Unstructured)
			if !ok {
				return fmt.Errorf("an unstructured object, not a %T", object)
			}
			_, err := client.Update(ctx, u, metav1.UpdateOptions{})
			return err
		},
	}
}

func needsAdoption(existing []metav1.OwnerReference, owner metav1.OwnerReference) bool {
	hasOwner := false
	for _, ref := range existing {
		if ref.UID == owner.UID {
			hasOwner = true
			continue
		}
		if isAgentRef(ref) || isAnchorRef(ref) {
			return true
		}
	}
	return !hasOwner
}

func isNoMatch(err error) bool {
	return apierrors.IsNotFound(err) || strings.Contains(err.Error(), "no matches for kind")
}
