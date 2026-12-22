package reconciler

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/tools/cache"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// TEST_OVERVIEW: a sub-agent's gateway sends, for a connection it holds through its parent, exactly what the parent's own grant of it names, read from the parent's Agent at each render. Builder is the parent and tester its sub-agent; both belong to owner-1 and hold a GitHub sign-in, tester through builder, and tester holds the platform connection with its own key. Nothing tester's own spec says about a held connection's credential is used, and every way the parent can fail to hold the connection sends nothing.

const heldOwner = "owner-1"

func builderWith(granted []string, derived []apiv1.DerivedCredential) *apiv1.Agent {
	return &apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{Name: "builder", Labels: map[string]string{envoyOwnerLabel: heldOwner}},
		Spec:       apiv1.AgentSpec{GrantedConnectionIDs: granted, DerivedCredentials: derived},
	}
}

func testerSpec() *apiv1.AgentSpec {
	return &apiv1.AgentSpec{
		GrantedConnectionIDs: []string{"conn-github", "conn-dam"},
		DerivedCredentials: []apiv1.DerivedCredential{
			{ConnectionID: "conn-github", Key: "held-through-parent"},
			{ConnectionID: "conn-dam", Key: "agent-tester"},
		},
		HeldThroughParent: &apiv1.HeldThroughParent{Parent: "builder", ConnectionIDs: []string{"conn-github"}},
	}
}

// TEST_SCENARIO: builder's grant of the sign-in is narrowed to one repository's token. Tester's gateway sends that token, whatever key tester's own spec names for the sign-in.
func TestCredentialGrantsOf_AHeldConnectionSendsTheParentsCredential(t *testing.T) {
	builder := builderWith([]string{"conn-github"}, derivedFor("conn-github", "github-abc123"))
	granted, derived := credentialGrantsOf(testerSpec(), heldOwner, builder)
	assert.Equal(t, []string{"conn-github", "conn-dam"}, granted)
	assert.Equal(t, []apiv1.DerivedCredential{
		{ConnectionID: "conn-dam", Key: "agent-tester"},
		{ConnectionID: "conn-github", Key: "github-abc123"},
	}, derived)
}

// TEST_SCENARIO: builder's grant names no derived credential, so builder's gateway sends the connection's own Secret. Tester's sends the same, and not the token its own spec names.
func TestCredentialGrantsOf_AHeldConnectionSendsWhatTheParentSendsWhenItNamesNoKey(t *testing.T) {
	granted, derived := credentialGrantsOf(testerSpec(), heldOwner, builderWith([]string{"conn-github"}, nil))
	assert.Equal(t, []string{"conn-github", "conn-dam"}, granted)
	assert.Equal(t, derivedFor("conn-dam", "agent-tester"), derived)
}

// TEST_SCENARIO: every way builder can fail to hold the sign-in itself. Tester's gateway sends nothing for it, and keeps the platform connection it holds with its own key.
func TestCredentialGrantsOf_AHeldConnectionSendsNothingWithoutTheParentsOwnGrant(t *testing.T) {
	throughItsOwnParent := builderWith([]string{"conn-github"}, nil)
	throughItsOwnParent.Spec.HeldThroughParent = &apiv1.HeldThroughParent{Parent: "root", ConnectionIDs: []string{"conn-github"}}
	otherOwner := builderWith([]string{"conn-github"}, nil)
	otherOwner.Labels[envoyOwnerLabel] = "owner-2"
	otherName := builderWith([]string{"conn-github"}, nil)
	otherName.Name = "someone-else"
	for name, parent := range map[string]*apiv1.Agent{
		"the parent is gone":                     nil,
		"the parent is not granted it":           builderWith([]string{"conn-notion"}, nil),
		"the parent holds it through its parent": throughItsOwnParent,
		"the parent belongs to another owner":    otherOwner,
		"the Agent read is not the parent named": otherName,
	} {
		t.Run(name, func(t *testing.T) {
			granted, derived := credentialGrantsOf(testerSpec(), heldOwner, parent)
			assert.Equal(t, []string{"conn-dam"}, granted)
			assert.Equal(t, derivedFor("conn-dam", "agent-tester"), derived)
		})
	}
}

// TEST_SCENARIO: an Agent that holds nothing through a parent, as every Agent a database serves, keeps its grants and credentials as its spec names them.
func TestCredentialGrantsOf_AnAgentWithNoParentIsUntouched(t *testing.T) {
	spec := &apiv1.AgentSpec{GrantedConnectionIDs: []string{"conn-github"}, DerivedCredentials: derivedFor("conn-github", "github-abc123")}
	granted, derived := credentialGrantsOf(spec, heldOwner, nil)
	assert.Equal(t, []string{"conn-github"}, granted)
	assert.Equal(t, derivedFor("conn-github", "github-abc123"), derived)
}

// TEST_SCENARIO: the whole render path: the owner's Secrets filtered for tester after builder narrowed its grant. Tester's gateway mounts the one-repository token and never the sign-in's own Secret or the whole-sign-in token.
func TestCredentialGrantsOf_TheGatewayMountsTheParentsTokenOnly(t *testing.T) {
	secrets := []corev1.Secret{
		ownerSecret("conn-github-own", "connection", "conn-github"),
		derivedSecret("github-full-token", "conn-github", "github-full"),
		derivedSecret("github-repo-7-token", "conn-github", "github-abc123"),
		derivedSecret("tester-key", "conn-dam", "agent-tester"),
	}
	granted, derived := credentialGrantsOf(testerSpec(), heldOwner,
		builderWith([]string{"conn-github"}, derivedFor("conn-github", "github-abc123")))
	got := filterByGrants("tester", secrets, nil, granted, derived)
	assert.ElementsMatch(t, []string{"github-repo-7-token", "tester-key"}, names(got))
}

func agentObject(name, parent string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{}}}
	u.SetName(name)
	u.SetNamespace("ns")
	if parent != "" {
		u.Object["spec"] = map[string]any{"heldThroughParent": map[string]any{"parent": parent, "connectionIds": []any{"conn-github"}}}
	}
	return u
}

// TEST_SCENARIO: the Agent cache indexes each Agent by the parent it holds connections through. A change of builder finds tester and checker, and none of builder's own or another parent's sub-agents.
func TestAgentsHeldThrough_FindsTheAgentsThatSendTheParentsCredentials(t *testing.T) {
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{HeldThroughParentIndex: HeldThroughParentIndexFunc})
	for _, obj := range []*unstructured.Unstructured{
		agentObject("builder", ""),
		agentObject("tester", "builder"),
		agentObject("checker", "builder"),
		agentObject("other", "scratch"),
	} {
		require.NoError(t, indexer.Add(obj))
	}
	assert.Equal(t, []string{"checker", "tester"}, AgentsHeldThrough(indexer, "builder"))
	assert.Empty(t, AgentsHeldThrough(indexer, "tester"))
}

// TEST_SCENARIO: every source file of the package, searched for a pick of an Agent's credentials. Each passes the grants credentialGrantsOf answered and never the spec's own lists, so no render can send a connection held through a parent the credential the sub-agent's spec names.
func TestFilterByGrants_EveryRenderTakesTheGrantsThroughTheParent(t *testing.T) {
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	picks := 0
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		src, err := os.ReadFile(file)
		require.NoError(t, err)
		for _, line := range strings.Split(string(src), "\n") {
			if !strings.Contains(line, "filterByGrants(") || strings.HasPrefix(strings.TrimSpace(line), "func ") {
				continue
			}
			picks++
			assert.Contains(t, line, ", granted, derived)", "%s: %s", file, strings.TrimSpace(line))
		}
	}
	assert.Equal(t, 2, picks)
}

// TEST_SCENARIO: a controller that does not read the parent, an older release or one under a CRD that dropped the parent, picks tester's credentials from its spec alone. The key the api-server names for a held connection is on no Secret, so that gateway sends nothing for the sign-in and never its own, wider Secret.
func TestFilterByGrants_AControllerThatDoesNotReadTheParentSendsNothingForAHeldConnection(t *testing.T) {
	secrets := []corev1.Secret{
		ownerSecret("conn-github-own", "connection", "conn-github"),
		derivedSecret("github-full-token", "conn-github", "github-full"),
		derivedSecret("tester-key", "conn-dam", "agent-tester"),
	}
	spec := testerSpec()
	got := filterByGrants("tester", secrets, nil, spec.GrantedConnectionIDs, spec.DerivedCredentials)
	assert.Equal(t, []string{"tester-key"}, names(got))
}
