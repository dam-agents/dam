package reconciler

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// TEST_OVERVIEW: The anchor pass hands every child of every Agent to its anchor,
// TEST_OVERVIEW: whatever the fleet is doing. A reconcile adopts what it renders, but one
// TEST_OVERVIEW: that fails before reaching a child — a machine on an unreachable runner is
// TEST_OVERVIEW: enough — must not leave that child owned by a custom resource the contract
// TEST_OVERVIEW: release deletes.

// TEST_SCENARIO: A live Agent's gateway NetworkPolicy still names the custom resource, and
// TEST_SCENARIO: the startup pass is the only step that runs: the policy must end up owned
// TEST_SCENARIO: by the anchor, with no reference to the custom resource left.
func TestTheAnchorPassHandsChildrenToTheAnchor(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, client := setupReconciler(t, agent)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)

	ctx := context.Background()
	_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Create(ctx, &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{
			Name:            "my-agent-gateway-ingress",
			Namespace:       r.config.Namespace,
			Labels:          map[string]string{LabelAgent: "my-agent"},
			OwnerReferences: agentChildRefs(agent),
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)

	anchor, err := client.CoreV1().ConfigMaps(r.config.Namespace).Get(ctx, anchorName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	policy, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Get(ctx, "my-agent-gateway-ingress", metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, policy.OwnerReferences, 1)
	assert.Equal(t, anchor.UID, policy.OwnerReferences[0].UID, "the gateway NetworkPolicy was left owned by the custom resource")
}
