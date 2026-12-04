package pullauth

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"

	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	corev1client "k8s.io/client-go/kubernetes/typed/core/v1"
)

// UNIT_BOUNDARY_DESCRIPTION: the registry credentials an image is fetched with, one docker config per pull Secret, in the order the container backend lists them on a pod — the Agent's own imagePullSecretRef first, then the install-wide defaults. They are kept apart rather than merged, because the kubelet tries each Secret in turn: when an Agent's own credential for a registry is stale, the install default for that same registry still pulls. A merge would keep only the first credential per registry and lose that fallback, so the runner gets the list and tries it in the same order. The Agent's own Secret is used only when `usable` accepts it, and that check runs on the object decoded here rather than on a read of its own, so the credential handed on is the one that was checked. A Secret that is missing, one the check refuses, or one that holds no docker config it can parse, is skipped with a warning and never fails the reconcile: the kubelet skips a Secret it cannot use as well, and the fetch can still work without it. A refused Agent Secret is not marked as seen, so the same Secret still counts at its place in the defaults, where the install named it. Only an API error is returned, so the reconcile retries rather than fetching with less than it should. The result is empty when no Secret names a registry. Each document holds the credentials themselves, so none goes into a log or an error message; only Secret names do.
func Resolve(ctx context.Context, secrets corev1client.SecretInterface, agentRef string, usable func(*corev1.Secret) bool, defaults []string) ([]string, error) {
	var docs []string
	seen := map[string]bool{}
	for i, name := range append([]string{agentRef}, defaults...) {
		if name == "" || seen[name] {
			continue
		}
		sec, err := secrets.Get(ctx, name, metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			slog.Warn("image pull secret not found, fetching without it", "secret", name)
			seen[name] = true
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("reading image pull secret %s: %w", name, err)
		}
		if i == 0 && usable != nil && !usable(sec) {
			slog.Warn("image pull secret is not this agent's; it is used only where the install lists it", "secret", name)
			continue
		}
		seen[name] = true
		auths, ok := authsOf(sec)
		if !ok || len(auths) == 0 {
			slog.Warn("image pull secret holds no docker config, fetching without it", "secret", name)
			continue
		}
		doc, err := json.Marshal(map[string]any{"auths": auths})
		if err != nil {
			return nil, err
		}
		docs = append(docs, string(doc))
	}
	return docs, nil
}

func authsOf(sec *corev1.Secret) (map[string]json.RawMessage, bool) {
	if raw, ok := sec.Data[corev1.DockerConfigJsonKey]; ok {
		var doc struct {
			Auths map[string]json.RawMessage `json:"auths"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			return nil, false
		}
		return doc.Auths, true
	}
	if raw, ok := sec.Data[corev1.DockerConfigKey]; ok {
		var auths map[string]json.RawMessage
		if json.Unmarshal(raw, &auths) != nil {
			return nil, false
		}
		return auths, true
	}
	return nil, false
}
