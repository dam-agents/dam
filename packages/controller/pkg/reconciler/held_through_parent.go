package reconciler

import (
	"slices"

	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/tools/cache"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// UNIT_BOUNDARY_DESCRIPTION: the connections an Agent's gateway sends credentials for, and the derived credential each names. A connection the Agent holds through its parent is sent exactly as the parent's own grant of it says, read from the parent's Agent at this render: the parent's derived credential, or the connection's own Secret when the parent's grant names none. It is sent nothing when the parent is gone, has another owner, is not granted it, or holds it through a parent of its own, the one level the api-server's read of grants resolves too. A derived credential the Agent's own spec names for such a connection is never used, so no copy of a parent's credential can outlive a change of the parent's grant.
func credentialGrantsOf(spec *apiv1.AgentSpec, owner string, parent *apiv1.Agent) ([]string, []apiv1.DerivedCredential) {
	held := map[string]bool{}
	if spec.HeldThroughParent != nil {
		for _, id := range spec.HeldThroughParent.ConnectionIDs {
			held[id] = true
		}
	}
	var granted []string
	var derived []apiv1.DerivedCredential
	for _, d := range spec.DerivedCredentials {
		if !held[d.ConnectionID] {
			derived = append(derived, d)
		}
	}
	for _, id := range spec.GrantedConnectionIDs {
		if !held[id] {
			granted = append(granted, id)
			continue
		}
		if !parentHoldsItself(parent, spec.HeldThroughParent.Parent, owner, id) {
			continue
		}
		granted = append(granted, id)
		for _, d := range parent.Spec.DerivedCredentials {
			if d.ConnectionID == id {
				derived = append(derived, d)
			}
		}
	}
	return granted, derived
}

// UNIT_BOUNDARY_DESCRIPTION: whether the named parent holds a grant of its own of a connection: it is the Agent named, of the same owner, granted the connection, and not holding it through a parent of its own.
func parentHoldsItself(parent *apiv1.Agent, name, owner, connectionID string) bool {
	if parent == nil || parent.Name != name || AgentOwner(parent.Labels) != owner {
		return false
	}
	if !slices.Contains(parent.Spec.GrantedConnectionIDs, connectionID) {
		return false
	}
	return parent.Spec.HeldThroughParent == nil || !slices.Contains(parent.Spec.HeldThroughParent.ConnectionIDs, connectionID)
}

// UNIT_BOUNDARY_DESCRIPTION: the parent an Agent holds connections through, read from the Agent cache; nil when the spec names none or the parent is gone. With no cache, as on a controller whose Agents come from the database, which name none, it answers nil, so a connection held through a parent is sent nothing. A read that fails otherwise fails the render, which is retried.
func (r *AgentReconciler) heldThroughParentOf(spec *apiv1.AgentSpec) (*apiv1.Agent, error) {
	if spec.HeldThroughParent == nil || r.agentCache == nil {
		return nil, nil
	}
	obj, err := r.agentCache.ByNamespace(r.config.Namespace).Get(spec.HeldThroughParent.Parent)
	if k8serrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return FromCacheObject[apiv1.Agent](obj)
}

// UNIT_BOUNDARY_DESCRIPTION: the name of the Agent cache's index from a parent to the Agents that hold connections through it.
const HeldThroughParentIndex = "heldThroughParent"

// UNIT_BOUNDARY_DESCRIPTION: indexes an Agent by the parent its spec holds connections through, so a change of that parent finds the Agents whose gateways send its credentials.
func HeldThroughParentIndexFunc(obj interface{}) ([]string, error) {
	u, ok := obj.(*unstructured.Unstructured)
	if !ok {
		return nil, nil
	}
	parent, found, err := unstructured.NestedString(u.Object, "spec", "heldThroughParent", "parent")
	if err != nil || !found || parent == "" {
		return nil, nil
	}
	return []string{parent}, nil
}

// UNIT_BOUNDARY_DESCRIPTION: the Agents that hold connections through this one. Each renders its gateway from this Agent's grants, so each is reconciled again whenever this Agent changes, is created or goes; the drift pass reconciles them too, should an event be missed.
func AgentsHeldThrough(indexer cache.Indexer, parent string) []string {
	objs, err := indexer.ByIndex(HeldThroughParentIndex, parent)
	if err != nil {
		return nil
	}
	names := make([]string, 0, len(objs))
	for _, obj := range objs {
		if u, ok := obj.(*unstructured.Unstructured); ok {
			names = append(names, u.GetName())
		}
	}
	slices.Sort(names)
	return names
}
