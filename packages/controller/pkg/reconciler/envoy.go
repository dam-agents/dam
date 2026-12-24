package reconciler

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes"
	corelisters "k8s.io/client-go/listers/core/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

const (
	envoyOwnerLabel             = apiv1.LabelOwner
	envoyManagedByLabel         = "agent-platform.ai/managed-by"
	envoySecretTypeLabel        = "agent-platform.ai/secret-type"
	envoyConnectionLabel        = "agent-platform.ai/connection"
	envoyHostPatternAnn         = "agent-platform.ai/host-pattern"
	envoyHeaderNameAnn          = "agent-platform.ai/injection-header-name"
	envoyQueryParamAnn          = "agent-platform.ai/injection-query-param"
	envoyInjectionHTTP2Ann      = "agent-platform.ai/injection-http2"
	envoyInjectionHostsAnn      = "agent-platform.ai/injection-hosts"
	envoySecretPurposeAnn       = "agent-platform.ai/secret-purpose"
	credentialSecretNamePrefix  = "platform-cred-"
	envoyBootstrapVolume        = "envoy-bootstrap"
	envoyBootstrapMount         = "/etc/envoy"
	envoyCredentialsRoot        = "/etc/envoy/credentials"
	envoyCredentialKeySDS       = "sds.yaml"
	envoyCredentialSDSName      = "credential"
	envoyLeafTLSVolume          = "envoy-tls"
	envoyLeafTLSMount           = "/etc/envoy/tls"
	connectionEgressPathSegment = "__platform_conn"
	envoyImageCABundle          = "/etc/ssl/certs/ca-certificates.crt"
	envoyUpstreamCAKey          = "upstream-ca.pem"
	envoyLeafSDSKey             = "leaf-sds.yaml"
)

const (
	connectionEgressPlaceholderPrefix = "platform:conn:"
	connectionAddressHeader           = "x-platform-conn"
)

// UNIT_BOUNDARY_DESCRIPTION: the bootstrap an agent's own gateway mounts. Only a controller that renders gateways dialling the shared ext-authz Service writes this name, so a controller older than that, rolled back to and forward again, never overwrites the config a labelled pod mounts.
func EnvoyBootstrapName(instanceName string) string {
	return instanceName + "-gateway-bootstrap"
}

// UNIT_BOUNDARY_DESCRIPTION: the name controllers before the shared ext-authz Service wrote and mounted. It is only ever deleted now.
func legacyEnvoyBootstrapName(instanceName string) string {
	return instanceName + "-envoy-bootstrap"
}

func gatewayUpstreamTrustedCA(cfg *config.Config) string {
	if cfg.GatewayUpstreamTrustBundle == "" {
		return envoyImageCABundle
	}
	return envoyBootstrapMount + "/" + envoyUpstreamCAKey
}

type envoyCredential struct {
	ConnectionID   string
	Key            string
	TemplateID     string
	SecretName     string
	HeaderName     string
	PathPattern    string
	QueryParamName string
	VolumeName     string
	SDSFileKey     string
}

func (c envoyCredential) FilterName() string {
	return "credential_injector_" + c.SecretName + "_" + shortHash(c.HeaderName+"\n"+c.PathPattern)
}

func (c envoyCredential) QueryParamFilterName() string {
	return "query_param_" + c.SecretName + "_" + shortHash(c.HeaderName+"\n"+c.PathPattern)
}

type envoySigner struct {
	ConnectionID   string
	Key            string
	TemplateID     string
	SecretName     string
	VolumeName     string
	CredentialsKey string
	Region         string
	Service        string
	PathPatterns   []string
}

func (s envoySigner) FilterName() string {
	return "request_signer_" + s.SecretName + "_" + shortHash(s.CredentialsKey)
}

func (s envoySigner) GuardFilterName() string {
	return "signing_guard_" + s.SecretName + "_" + shortHash(s.CredentialsKey)
}

func (s envoySigner) HostWide() bool { return len(s.PathPatterns) == 0 }

const awsCredentialsProfile = "default"

type envoyPathRewrite struct {
	Prefix      string `json:"prefix"`
	Replacement string `json:"replacement"`
}

type envoyHostChain struct {
	// UNIT_BOUNDARY_DESCRIPTION: set on every chain of an agent whose owner turned on web search control. A metered chain then sends each request's whole body to the ext_authz check, which holds a model call that declares a web search tool.
	WebSearchControl bool
	// UNIT_BOUNDARY_DESCRIPTION: set on a chain when a Connection on its host asks for its requests to be checked with their body. The chain then sends each request's whole body to the ext_authz check, whatever the agent's own choices are.
	CheckBody       bool
	ChainID         string
	Host            string
	Credentials     []envoyCredential
	Signers         []envoySigner
	UpstreamCluster string
	HTTP2           bool
	UpstreamPort    int
	Upgrades        bool
	UpstreamCAFile  string
	PathRewrites    []envoyPathRewrite
	// UNIT_BOUNDARY_DESCRIPTION: set on the chain that carries the install's own key: its upstream is the api-server's public Service inside the cluster, pinned by name and port, so the Agent's Host and SNI can never send that key anywhere else.
	InCluster bool
	// UNIT_BOUNDARY_DESCRIPTION: set on the one chain for the environments domain: it carries the Agent's key to the api-server's Environment gate, inside the cluster, instead of to the host the agent named.
	AgentKey *envoyCredential
}

func (c envoyHostChain) UpstreamPortValue() int {
	if c.UpstreamPort == 0 {
		return 443
	}
	return c.UpstreamPort
}

func (c envoyHostChain) HostRewrite() string {
	if p := c.UpstreamPortValue(); p != 443 {
		return fmt.Sprintf("%s:%d", c.Host, p)
	}
	return c.Host
}

func (c envoyHostChain) Credentialed() bool { return len(c.Credentials) > 0 || len(c.Signers) > 0 }

func (c envoyHostChain) ConnectionIDs() []string {
	seen := map[string]bool{}
	var out []string
	add := func(id string) {
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		out = append(out, id)
	}
	for _, cred := range c.Credentials {
		add(cred.ConnectionID)
	}
	for _, signer := range c.Signers {
		add(signer.ConnectionID)
	}
	return out
}

/* UNIT_BOUNDARY_DESCRIPTION: the template of the Connection that drives this install as its owner. Its credential is injected on the install's own host, which no other Connection may name (the api-server refuses one), but a Secret written before that rule, or by another path, could still share the host: a chain carrying this credential therefore takes its upstream port and its upstream CA from this credential alone, never from a peer, so the install's key is only ever sent to the address the install published. */
const damConnectionTemplate = "dam"

var meteredProviderTemplates = []string{"anthropic", "anthropic-oauth", "openai", "ibm-litellm", "curve-bender", "curve-bender-deployment", "bob", "bedrock"}

var liteLLMProviderTemplates = []string{"ibm-litellm", "curve-bender", "curve-bender-deployment"}

func (c envoyHostChain) MeteredConnectionTemplates() map[string]string {
	out := map[string]string{}
	add := func(id, templateID string) {
		if id != "" && slices.Contains(meteredProviderTemplates, templateID) {
			out[id] = templateID
		}
	}
	for _, cred := range c.Credentials {
		add(cred.ConnectionID, cred.TemplateID)
	}
	for _, signer := range c.Signers {
		add(signer.ConnectionID, signer.TemplateID)
	}
	return out
}

func (c envoyHostChain) Metered() bool { return len(c.MeteredConnectionTemplates()) > 0 }

func (c envoyHostChain) Signs(connectionID string) bool {
	return connectionID != "" && slices.ContainsFunc(c.Signers, func(s envoySigner) bool { return s.ConnectionID == connectionID })
}

func injectionScope(pathPattern string) string {
	p := strings.TrimSpace(pathPattern)
	p = strings.TrimSuffix(p, "*")
	if p == "" || p == "/" {
		return "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return p
}

func scopeCovers(scope, route string) bool {
	return strings.HasPrefix(route, scope)
}

// UNIT_BOUNDARY_DESCRIPTION: the HCM settings a router that matches on a path prefix needs. Envoy routes on the raw `:path` unless told otherwise, so a dot segment or a doubled slash steps out of the prefix the route matched into a path that route's credential was kept off, and an escaped slash cannot be resolved at all. Merging the path and refusing an escaped slash happen before any filter or route reads it.
func pathNormalizationHCM() ev {
	return ev{
		"normalize_path":                   true,
		"merge_slashes":                    true,
		"path_with_escaped_slashes_action": "REJECT_REQUEST",
	}
}

// UNIT_BOUNDARY_DESCRIPTION: whether any injected credential on this chain is scoped to a path. Such a chain routes on a path prefix, so the request path must be normalized before it is matched, or a dot segment or an escaped slash steps out of its scope into a path the credential was kept off. A chain of host-wide credentials keeps the raw path, and so does a signer's path scope, since a signed object key may hold an encoded slash anywhere in it.
func (c envoyHostChain) PathScopedCredentials() bool {
	return slices.ContainsFunc(c.Credentials, func(cred envoyCredential) bool {
		return injectionScope(cred.PathPattern) != "/"
	})
}

func (c envoyHostChain) PathScopes() []string {
	seen := map[string]bool{}
	scopes := []string{}
	if !c.InCluster {
		seen["/"] = true
		scopes = append(scopes, "/")
	}
	for _, cred := range c.Credentials {
		s := injectionScope(cred.PathPattern)
		if seen[s] {
			continue
		}
		seen[s] = true
		scopes = append(scopes, s)
	}
	sort.Slice(scopes, func(i, j int) bool {
		if len(scopes[i]) != len(scopes[j]) {
			return len(scopes[i]) > len(scopes[j])
		}
		return scopes[i] < scopes[j]
	})
	return scopes
}

func (c envoyHostChain) credentialsAt(scope string) []envoyCredential {
	var out []envoyCredential
	for _, cred := range c.Credentials {
		if scopeCovers(injectionScope(cred.PathPattern), scope) {
			out = append(out, cred)
		}
	}
	return out
}

func (c envoyHostChain) ScopesOf(connectionID string) []string {
	seen := map[string]bool{}
	var out []string
	if c.Signs(connectionID) && !c.InCluster {
		seen["/"] = true
		out = append(out, "/")
	}
	for _, cred := range c.Credentials {
		if cred.ConnectionID != connectionID {
			continue
		}
		s := injectionScope(cred.PathPattern)
		if seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool {
		if len(out[i]) != len(out[j]) {
			return len(out[i]) > len(out[j])
		}
		return out[i] < out[j]
	})
	return out
}

func (c envoyHostChain) CredentialsDisabledAt(connectionID, scope string) []envoyCredential {
	own := map[string]bool{}
	if connectionID != "" {
		for _, cred := range c.credentialsAt(scope) {
			if cred.ConnectionID == connectionID {
				own[cred.HeaderName] = true
			}
		}
	}
	var out []envoyCredential
	for _, cred := range c.Credentials {
		outOfScope := !scopeCovers(injectionScope(cred.PathPattern), scope)
		shadowed := connectionID != "" && cred.ConnectionID != connectionID && own[cred.HeaderName]
		if outOfScope || shadowed {
			out = append(out, cred)
		}
	}
	return out
}

const envoySecretTypeAllowOnly = "allow-only"

// UNIT_BOUNDARY_DESCRIPTION: the Secret that holds one Agent's Agent Key, written by the api-server while the Agent carries the platform's Environments egress rule. It names its Agent in the agent label, so only that Agent's gateway mounts it, and its host-pattern annotation names the environments domain the key is sent to.
const envoySecretTypeAgentKey = "agent-key"

// UNIT_BOUNDARY_DESCRIPTION: the Secret of a derived credential of a connection: one the connection made for a scope, such as a GitHub token for some repositories or an API key that belongs to one agent. It carries the connection's injection hosts like the connection's own Secret, and a gateway sends it only for an agent whose scoped grant names its key. A controller that does not know the type leaves it out, so a derived credential never reaches an agent through an older controller.
const envoySecretTypeConnectionDerived = "connection-derived"

const envoyDerivedKeyLabel = "agent-platform.ai/derived-key"

// UNIT_BOUNDARY_DESCRIPTION: the header the gateway carries an Agent's key in, to the Environment gate alone; the gate strips it before anything reaches an Environment's app.
const agentKeyHeader = "x-platform-agent-key"

const CredentialSecretSelector = envoyManagedByLabel + "=api-server"

func (r *AgentReconciler) listAgentCredentialSecrets(ctx context.Context, agent, owner string, spec *apiv1.AgentSpec) ([]corev1.Secret, error) {
	var all []corev1.Secret
	var err error
	if r.credentialCache == nil {
		all, err = listOwnerCredentialSecrets(ctx, r.client, r.config.Namespace, owner)
	} else {
		all, err = cachedOwnerCredentialSecrets(r.credentialCache.Secrets(r.config.Namespace), owner)
	}
	if err != nil {
		return nil, err
	}
	return filterByGrants(agent, all, spec.GrantedSecretIDs, spec.GrantedConnectionIDs, spec.DerivedCredentials), nil
}

// UNIT_BOUNDARY_DESCRIPTION: the cache holds no credential bytes: StripCredentialSecret leaves each key with one byte for a value that is set, which is all an agent's gateway render reads of them — which files exist and whether each is empty. The owner gateway copies the bytes themselves, so it lists live.
func cachedOwnerCredentialSecrets(lister corelisters.SecretNamespaceLister, owner string) ([]corev1.Secret, error) {
	if owner == "" {
		return nil, nil
	}
	selector, err := labels.Parse(fmt.Sprintf("%s=%s,%s", envoyOwnerLabel, owner, CredentialSecretSelector))
	if err != nil {
		return nil, err
	}
	cached, err := lister.List(selector)
	if err != nil {
		return nil, fmt.Errorf("listing owner credential secrets: %w", err)
	}
	items := make([]corev1.Secret, 0, len(cached))
	for _, s := range cached {
		items = append(items, *s.DeepCopy())
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

// UNIT_BOUNDARY_DESCRIPTION: what the credential Secret cache keeps of a Secret: every key, its value replaced by one byte when it is set and left empty when it is not, so no credential sits in the controller's memory.
func StripCredentialSecret(obj interface{}) (interface{}, error) {
	s, ok := obj.(*corev1.Secret)
	if !ok {
		return obj, nil
	}
	if s.Data != nil {
		keys := make(map[string][]byte, len(s.Data))
		for k, v := range s.Data {
			keys[k] = []byte{}
			if len(v) > 0 {
				keys[k] = []byte{1}
			}
		}
		s.Data = keys
	}
	s.StringData = nil
	return s, nil
}

type grantKind string

const (
	grantKindSecrets     grantKind = "granted-secret-ids"
	grantKindConnections grantKind = "granted-connection-ids"
)

type unresolvedGrantKey struct {
	agent string
	kind  grantKind
}

type unresolvedGrantReporter struct {
	mu       sync.Mutex
	reported map[unresolvedGrantKey][]string
}

var unresolvedGrants = &unresolvedGrantReporter{}

func (u *unresolvedGrantReporter) takeChange(key unresolvedGrantKey, unresolved []string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if len(unresolved) == 0 {
		delete(u.reported, key)
		return false
	}
	if slices.Equal(u.reported[key], unresolved) {
		return false
	}
	if u.reported == nil {
		u.reported = map[unresolvedGrantKey][]string{}
	}
	u.reported[key] = slices.Clone(unresolved)
	return true
}

func (u *unresolvedGrantReporter) forget(agent string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	for key := range u.reported {
		if key.agent == agent {
			delete(u.reported, key)
		}
	}
}

func (u *unresolvedGrantReporter) warnOnChange(agent string, kind grantKind, message string, unresolved []string) {
	if !u.takeChange(unresolvedGrantKey{agent: agent, kind: kind}, unresolved) {
		return
	}
	slog.Warn(message, "agent", agent, "unresolvedIds", unresolved)
}

// UNIT_BOUNDARY_DESCRIPTION: the Secrets one agent's gateway mounts, out of every credential Secret of its owner. A granted connection contributes exactly one Secret: the derived credential that matches the grant's scope, or, for a grant with no scope, the connection's own. A scoped grant never falls back to the connection's own Secret, so an agent given a narrower credential never carries the wider one, also while the narrower one is not written yet.
func filterByGrants(agent string, secrets []corev1.Secret, grantedSecretIDs, grantedConnectionIDs []string, derived []apiv1.DerivedCredential) []corev1.Secret {
	grantedSecretIds := toGrantSet(grantedSecretIDs)
	grantedConnIds := toGrantSet(grantedConnectionIDs)
	derivedOf := map[string]string{}
	for _, d := range derived {
		if d.ConnectionID != "" && d.Key != "" {
			derivedOf[d.ConnectionID] = d.Key
		}
	}

	resolvedSecrets := map[string]bool{}
	resolvedConns := map[string]bool{}

	out := secrets[:0:0]
	for _, s := range secrets {
		switch s.Labels[envoySecretTypeLabel] {
		case envoySecretTypeAllowOnly:
			out = append(out, s)
		case envoySecretTypeAgentKey:
			if s.Labels[LabelAgent] == agent {
				out = append(out, s)
			}
		case "connection":
			connKey := s.Labels[envoyConnectionLabel]
			if grantedConnIds[connKey] && derivedOf[connKey] == "" {
				resolvedConns[connKey] = true
				out = append(out, s)
			}
		case envoySecretTypeConnectionDerived:
			connKey := s.Labels[envoyConnectionLabel]
			key := s.Labels[envoyDerivedKeyLabel]
			if grantedConnIds[connKey] && key != "" && derivedOf[connKey] == key {
				resolvedConns[connKey] = true
				out = append(out, s)
			}
		default:
			id := strings.TrimPrefix(s.Name, credentialSecretNamePrefix)
			if grantedSecretIds[id] {
				resolvedSecrets[id] = true
				out = append(out, s)
			}
		}
	}

	unresolvedGrants.warnOnChange(agent, grantKindSecrets,
		"granted-secret-ids contains ids with no matching owner Secret; entries contribute nothing",
		unresolvedKeys(grantedSecretIds, resolvedSecrets))
	unresolvedGrants.warnOnChange(agent, grantKindConnections,
		"granted-connection-ids contains ids with no matching owner Secret; entries contribute nothing",
		unresolvedKeys(grantedConnIds, resolvedConns))

	return out
}

func unresolvedKeys(granted, resolved map[string]bool) []string {
	var missing []string
	for id := range granted {
		if !resolved[id] {
			missing = append(missing, id)
		}
	}
	sort.Strings(missing)
	return missing
}

func toGrantSet(ids []string) map[string]bool {
	out := map[string]bool{}
	for _, id := range ids {
		if p := strings.TrimSpace(id); p != "" {
			out[p] = true
		}
	}
	return out
}

func listOwnerCredentialSecrets(ctx context.Context, client kubernetes.Interface, namespace, owner string) ([]corev1.Secret, error) {
	if owner == "" {
		return nil, nil
	}
	selector := fmt.Sprintf("%s=%s,%s", envoyOwnerLabel, owner, CredentialSecretSelector)
	list, err := client.CoreV1().Secrets(namespace).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return nil, fmt.Errorf("listing owner credential secrets: %w", err)
	}
	items := append([]corev1.Secret(nil), list.Items...)
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

type connectionHostInjection struct {
	Host           string             `json:"host"`
	PathPattern    string             `json:"pathPattern,omitempty"`
	PathRewrites   []envoyPathRewrite `json:"pathRewrites,omitempty"`
	HeaderName     string             `json:"headerName,omitempty"`
	ValueFormat    string             `json:"valueFormat,omitempty"`
	Encoding       string             `json:"encoding,omitempty"`
	QueryParamName string             `json:"queryParamName,omitempty"`
	HTTP2          bool               `json:"http2,omitempty"`
	Port           int                `json:"port,omitempty"`
	Upgrades       bool               `json:"upgrades,omitempty"`
	CAKey          string             `json:"caKey,omitempty"`
	SDSKey         string             `json:"sdsKey,omitempty"`
	Signing        *connectionSigning `json:"signing,omitempty"`
	CheckBody      bool               `json:"checkBody,omitempty"`
}

type connectionSigning struct {
	Region         string `json:"region"`
	Service        string `json:"service"`
	CredentialsKey string `json:"credentialsKey"`
}

func unsafeDataKey(key string) bool {
	return strings.ContainsAny(key, "/\\") || strings.Contains(key, "..")
}

func sdsFileKeyForHost(host string) string {
	return "host-" + base64.RawURLEncoding.EncodeToString([]byte(host)) + ".sds.yaml"
}

func validPathRewrites(s corev1.Secret, e connectionHostInjection) []envoyPathRewrite {
	out := make([]envoyPathRewrite, 0, len(e.PathRewrites))
	for _, r := range e.PathRewrites {
		if !anchoredPath(r.Prefix) || !anchoredPath(r.Replacement) {
			slog.Warn("invalid path rewrite in injection-hosts; ignoring",
				"namespace", s.Namespace, "secret", s.Name, "host", e.Host,
				"prefix", r.Prefix, "replacement", r.Replacement)
			continue
		}
		out = append(out, r)
	}
	return out
}

var (
	gatewayServerName = regexp.MustCompile(`^(\*\.)?[a-zA-Z0-9]([-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)*$`)
	httpHeaderToken   = regexp.MustCompile("^[!#$%&'*+\\-.^_`|~0-9A-Za-z]+$")
)

func validServerName(host string) bool {
	return len(host) <= 253 && gatewayServerName.MatchString(host)
}

func anchoredPath(p string) bool {
	if !strings.HasPrefix(p, "/") || !strings.HasSuffix(p, "/") {
		return false
	}
	for _, seg := range strings.Split(strings.Trim(p, "/"), "/") {
		if seg == "." || seg == ".." {
			return false
		}
	}
	return !strings.ContainsAny(p, "?#*%\\ ") && !strings.Contains(p, "//")
}

type hostCredential struct {
	host   string
	opts   chainOpts
	cred   *envoyCredential
	signer *envoySigner
}

type chainOpts struct {
	http2        bool
	port         int
	upgrades     bool
	caFile       string
	pathRewrites []envoyPathRewrite
	checkBody    bool
}

// UNIT_BOUNDARY_DESCRIPTION: the hosts of one Secret whose requests are checked with their body. One entry that asks for it is enough for its host, so an entry that is later skipped as a duplicate or rendered without its credential still turns the check on.
func checkBodyHosts(entries []connectionHostInjection) map[string]bool {
	hosts := map[string]bool{}
	for _, e := range entries {
		if e.CheckBody {
			hosts[e.Host] = true
		}
	}
	return hosts
}

func expandConnectionSecret(s corev1.Secret) []hostCredential {
	entries := parseConnectionHosts(s)
	if len(entries) == 0 {
		return nil
	}
	seen := map[struct{ host, header, scope string }]struct{}{}
	seenSigner := map[struct{ host, key string }]struct{}{}
	checkBody := checkBodyHosts(entries)
	out := make([]hostCredential, 0, len(entries))
	for _, e := range entries {
		if e.Host == "" {
			continue
		}
		opts := chainOpts{
			http2:        e.HTTP2,
			port:         e.Port,
			upgrades:     e.Upgrades,
			caFile:       upstreamCAFile(s, e),
			pathRewrites: validPathRewrites(s, e),
			checkBody:    checkBody[e.Host],
		}
		if e.Signing != nil {
			key := struct{ host, key string }{e.Host, e.Signing.CredentialsKey}
			if _, dup := seenSigner[key]; dup {
				continue
			}
			seenSigner[key] = struct{}{}
			out = append(out, hostCredential{host: e.Host, opts: opts, signer: signerFor(s, entries, e)})
			continue
		}
		header := e.HeaderName
		if header == "" {
			header = "Authorization"
		}
		key := struct{ host, header, scope string }{e.Host, header, injectionScope(e.PathPattern)}
		if _, dup := seen[key]; dup {
			slog.Warn("duplicate (host, header, path scope) in injection-hosts; skipping later entry",
				"namespace", s.Namespace, "secret", s.Name, "host", e.Host,
				"headerName", header, "pathPattern", e.PathPattern)
			continue
		}
		seen[key] = struct{}{}
		out = append(out, hostCredential{
			host: e.Host,
			opts: opts,
			cred: &envoyCredential{
				ConnectionID:   s.Labels[envoyConnectionLabel],
				Key:            derivedKeyOf(s),
				TemplateID:     connectionTemplateID(s),
				SecretName:     s.Name,
				PathPattern:    e.PathPattern,
				HeaderName:     header,
				QueryParamName: e.QueryParamName,
				VolumeName:     "cred-" + s.Name,
				SDSFileKey:     cmp.Or(e.SDSKey, sdsFileKeyForHost(e.Host)),
			},
		})
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: the key a derived credential's Secret carries, which its grant names; empty for a Connection's own Secret.
func derivedKeyOf(s corev1.Secret) string {
	if s.Labels[envoySecretTypeLabel] != envoySecretTypeConnectionDerived {
		return ""
	}
	return s.Labels[envoyDerivedKeyLabel]
}

func connectionTemplateID(s corev1.Secret) string {
	templateID, _ := strings.CutPrefix(s.Annotations[envoySecretPurposeAnn], "connection:")
	return templateID
}

func upstreamCAFile(s corev1.Secret, e connectionHostInjection) string {
	if e.CAKey == "" {
		return ""
	}
	switch {
	case unsafeDataKey(e.CAKey):
		slog.Warn("invalid caKey in injection-hosts; ignoring",
			"namespace", s.Namespace, "secret", s.Name, "host", e.Host, "caKey", e.CAKey)
	case len(s.Data[e.CAKey]) == 0:
		slog.Warn("connection Secret missing CA data key; validating host against system trust instead",
			"namespace", s.Namespace, "secret", s.Name, "host", e.Host, "caKey", e.CAKey)
	default:
		return envoyCredentialsRoot + "/cred-" + s.Name + "/" + e.CAKey
	}
	return ""
}

func hostWidePathPattern(pathPattern string) bool {
	p := strings.TrimSpace(pathPattern)
	return p == "" || p == "*" || p == "/" || p == "/*"
}

func signerPathPatterns(entries []connectionHostInjection, host, credentialsKey string) []string {
	var patterns []string
	for _, e := range entries {
		if e.Signing == nil || e.Host != host || e.Signing.CredentialsKey != credentialsKey {
			continue
		}
		if hostWidePathPattern(e.PathPattern) {
			return nil
		}
		if p := strings.TrimSpace(e.PathPattern); !slices.Contains(patterns, p) {
			patterns = append(patterns, p)
		}
	}
	return patterns
}

func signerFor(s corev1.Secret, entries []connectionHostInjection, e connectionHostInjection) *envoySigner {
	key := e.Signing.CredentialsKey
	switch {
	case key == "" || unsafeDataKey(key):
		slog.Warn("invalid credentialsKey in injection-hosts; rendering host allow-only (no request signing)",
			"namespace", s.Namespace, "secret", s.Name, "host", e.Host, "credentialsKey", key)
		return nil
	case len(s.Data[key]) == 0:
		slog.Warn("connection Secret missing credentials data key; rendering host allow-only (no request signing)",
			"namespace", s.Namespace, "secret", s.Name, "host", e.Host, "credentialsKey", key)
		return nil
	case e.Signing.Region == "" || e.Signing.Service == "":
		slog.Warn("signing entry in injection-hosts names no region or service; rendering host allow-only (no request signing)",
			"namespace", s.Namespace, "secret", s.Name, "host", e.Host)
		return nil
	}
	return &envoySigner{
		ConnectionID:   s.Labels[envoyConnectionLabel],
		Key:            derivedKeyOf(s),
		TemplateID:     connectionTemplateID(s),
		SecretName:     s.Name,
		VolumeName:     "cred-" + s.Name,
		CredentialsKey: key,
		Region:         e.Signing.Region,
		Service:        e.Signing.Service,
		PathPatterns:   signerPathPatterns(entries, e.Host, key),
	}
}

func parseConnectionHosts(s corev1.Secret) []connectionHostInjection {
	raw := s.Annotations[envoyInjectionHostsAnn]
	if raw == "" {
		return nil
	}
	var entries []connectionHostInjection
	if err := json.Unmarshal([]byte(raw), &entries); err != nil {
		slog.Warn("malformed injection-hosts annotation; skipping",
			"namespace", s.Namespace, "secret", s.Name, "error", err)
		return nil
	}
	return entries
}

/* UNIT_BOUNDARY_DESCRIPTION: the install's own Service carries one credential and no other. The api-server refuses a second Connection naming that host, but a Secret written before that rule — or by an operator — could still be mounted here, and a peer's host-wide scope or path rewrite would widen the chain past the API paths or add a credential to it. Such a peer is dropped and reported rather than merged. That chain always takes WebSocket upgrades, whatever its Secret says, so `dam run` and `dam chat` reach the relays from inside an Agent with the key in their upgrade's header. */
func chainsFromSecrets(secrets []corev1.Secret, l7Hosts []string) []envoyHostChain {
	type headerOwner struct{ connectionID, secretName string }
	type bucket struct {
		host            string
		seenHeader      map[string]headerOwner
		rewriteByPrefix map[string]string
		credentials     []envoyCredential
		signers         []envoySigner
		opts            chainOpts
		damOpts         *chainOpts
		first           string
	}
	byHost := map[string]*bucket{}
	order := []string{}

	bucketFor := func(host, secretName string) *bucket {
		b := byHost[host]
		if b == nil {
			b = &bucket{
				host:            host,
				seenHeader:      map[string]headerOwner{},
				rewriteByPrefix: map[string]string{},
				first:           secretName,
			}
			byHost[host] = b
			order = append(order, host)
		}
		return b
	}

	add := func(host, secretName string, cred *envoyCredential, opts chainOpts) *bucket {
		if host == "" {
			return nil
		}
		if !validServerName(host) {
			slog.Warn("host is not a DNS name or *.wildcard Envoy accepts as a server name; skipping its chain",
				"host", host, "secret", secretName)
			return nil
		}
		b := bucketFor(host, secretName)
		if opts.http2 {
			b.opts.http2 = true
		}
		if opts.upgrades {
			b.opts.upgrades = true
		}
		if opts.checkBody {
			b.opts.checkBody = true
		}
		if opts.port != 0 {
			if b.opts.port == 0 {
				b.opts.port = opts.port
			} else if b.opts.port != opts.port {
				slog.Warn("conflicting upstream ports on host; keeping first",
					"host", host, "keptPort", b.opts.port,
					"skippedPort", opts.port, "skippedSecret", secretName)
			}
		}
		if opts.caFile != "" {
			if b.opts.caFile == "" {
				b.opts.caFile = opts.caFile
			} else if b.opts.caFile != opts.caFile {
				slog.Warn("conflicting upstream CA files on host; keeping first",
					"host", host, "keptCA", b.opts.caFile,
					"skippedCA", opts.caFile, "skippedSecret", secretName)
			}
		}
		for _, r := range opts.pathRewrites {
			if kept, dup := b.rewriteByPrefix[r.Prefix]; dup {
				if kept != r.Replacement {
					slog.Warn("conflicting path rewrite on host; keeping first",
						"host", host, "prefix", r.Prefix, "keptReplacement", kept,
						"skippedReplacement", r.Replacement, "skippedSecret", secretName)
				}
				continue
			}
			b.rewriteByPrefix[r.Prefix] = r.Replacement
			b.opts.pathRewrites = append(b.opts.pathRewrites, r)
		}
		if cred == nil {
			return b
		}
		header := cred.HeaderName
		if header == "" {
			header = "Authorization"
		}
		claim := header + "\n" + injectionScope(cred.PathPattern)
		if winner, dup := b.seenHeader[claim]; dup && winner.connectionID == cred.ConnectionID {
			slog.Warn("duplicate injection header and path scope on host within one connection; later credential skipped to avoid credential_injector clobber",
				"host", host, "headerName", header, "pathPattern", cred.PathPattern,
				"winningSecret", winner.secretName, "skippedSecret", secretName)
			return b
		}
		b.seenHeader[claim] = headerOwner{connectionID: cred.ConnectionID, secretName: secretName}
		if cred.TemplateID == damConnectionTemplate {
			own := opts
			b.damOpts = &own
		}
		c := *cred
		c.HeaderName = header
		b.credentials = append(b.credentials, c)
		return b
	}

	addSigner := func(host, secretName string, signer envoySigner, opts chainOpts) {
		if b := add(host, secretName, nil, opts); b != nil {
			b.signers = append(b.signers, signer)
		}
	}

	for _, s := range secrets {
		switch s.Labels[envoySecretTypeLabel] {
		case "connection", envoySecretTypeConnectionDerived:
			for _, hc := range expandConnectionSecret(s) {
				switch {
				case hc.signer != nil:
					addSigner(hc.host, s.Name, *hc.signer, hc.opts)
				case hc.cred == nil:
					add(hc.host, s.Name, nil, hc.opts)
				case !httpHeaderToken.MatchString(hc.cred.HeaderName):
					slog.Warn("connection injects an invalid HTTP header name; rendering host allow-only (no credential injection)",
						"namespace", s.Namespace, "secret", s.Name, "host", hc.host, "headerName", hc.cred.HeaderName)
					add(hc.host, s.Name, nil, hc.opts)
				case len(s.Data[hc.cred.SDSFileKey]) == 0:
					slog.Warn("connection Secret missing SDS data key; rendering host allow-only (no credential injection)",
						"namespace", s.Namespace, "secret", s.Name, "host", hc.host, "sdsKey", hc.cred.SDSFileKey)
					add(hc.host, s.Name, nil, hc.opts)
				default:
					add(hc.host, s.Name, hc.cred, hc.opts)
				}
			}
		case envoySecretTypeAllowOnly:
			add(s.Annotations[envoyHostPatternAnn], s.Name, nil,
				chainOpts{http2: s.Annotations[envoyInjectionHTTP2Ann] == "true"})
		}
	}

	for _, host := range l7Hosts {
		add(host, "l7", nil, chainOpts{})
	}

	keyChain := agentKeyChain(secrets)
	chains := make([]envoyHostChain, 0, len(order)+1)
	for _, host := range order {
		b := byHost[host]
		if keyChain != nil && host == keyChain.Host {
			slog.Warn("a chain claims the environments domain; the Agent Key chain takes it, so the key reaches only the Environment gate",
				"host", host, "secret", b.first)
			continue
		}
		port, caFile := b.opts.port, b.opts.caFile
		inCluster := b.damOpts != nil
		upgrades := b.opts.upgrades || inCluster
		credentials, signers, rewrites := b.credentials, b.signers, b.opts.pathRewrites
		if b.damOpts != nil {
			if port != b.damOpts.port || caFile != b.damOpts.caFile {
				slog.Warn("a peer Connection tried to move the chain that carries the install's own key; keeping the address its Connection published",
					"host", host, "keptPort", b.damOpts.port, "skippedPort", port,
					"keptCA", b.damOpts.caFile, "skippedCA", caFile)
			}
			port, caFile = b.damOpts.port, b.damOpts.caFile
			kept := make([]envoyCredential, 0, 1)
			for _, cred := range b.credentials {
				if cred.TemplateID == damConnectionTemplate {
					kept = append(kept, cred)
					continue
				}
				slog.Warn("a peer Connection claims the install's own Service; the chain carries only the install's key, so the peer is dropped",
					"host", host, "secret", cred.SecretName, "template", cred.TemplateID)
			}
			for _, signer := range b.signers {
				slog.Warn("a peer Connection signs requests to the install's own Service; dropped",
					"host", host, "secret", signer.SecretName, "template", signer.TemplateID)
			}
			if len(b.opts.pathRewrites) > 0 {
				slog.Warn("a peer Connection rewrites paths on the install's own Service; dropped",
					"host", host, "rewrites", len(b.opts.pathRewrites))
			}
			credentials, signers, rewrites = kept, nil, nil
		}
		chains = append(chains, envoyHostChain{
			ChainID:         "chain_" + b.first + "_" + shortHash(host),
			UpstreamCluster: "upstream_" + b.first + "_" + shortHash(host),
			Host:            host,
			Credentials:     credentials,
			Signers:         signers,
			HTTP2:           b.opts.http2,
			CheckBody:       b.opts.checkBody,
			UpstreamPort:    port,
			Upgrades:        upgrades,
			UpstreamCAFile:  caFile,
			PathRewrites:    rewrites,
			InCluster:       inCluster,
		})
	}
	if keyChain != nil {
		chains = append(chains, *keyChain)
	}
	return chains
}

// UNIT_BOUNDARY_DESCRIPTION: the chain an Agent Key Secret makes: the environments domain, terminated with the gateway's leaf, its requests sent with the key to the api-server's Environment gate inside the cluster, WebSocket upgrades included. A Secret whose host is not a `*.` wildcard, or that lacks its key file, makes none, so the key is never sent to a host the agent could have named.
func agentKeyChain(secrets []corev1.Secret) *envoyHostChain {
	for _, s := range secrets {
		if s.Labels[envoySecretTypeLabel] != envoySecretTypeAgentKey {
			continue
		}
		host := strings.ToLower(s.Annotations[envoyHostPatternAnn])
		if !strings.HasPrefix(host, "*.") || !validServerName(host) {
			slog.Warn("Agent Key Secret names no *.domain; rendering no chain for it", "secret", s.Name, "host", host)
			continue
		}
		if len(s.Data[envoyCredentialKeySDS]) == 0 {
			slog.Warn("Agent Key Secret has no key file; rendering no chain for it", "secret", s.Name)
			continue
		}
		return &envoyHostChain{
			ChainID:         "chain_agent_key_" + shortHash(host),
			UpstreamCluster: "environments_gate",
			Host:            host,
			Upgrades:        true,
			AgentKey: &envoyCredential{
				SecretName: s.Name,
				HeaderName: agentKeyHeader,
				VolumeName: "cred-" + s.Name,
				SDSFileKey: envoyCredentialKeySDS,
			},
		}
	}
	return nil
}

func shortHash(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])[:8]
}

const platformGatewayHealthPath = "/__platform_healthz"

const envoyListenAddress = "0.0.0.0"

const gatewayOTelServiceName = "platform-agent-gateway"

const envoyWorkerConcurrency = "2"

type envoyOTelView struct {
	Traces          bool
	AccessLogs      bool
	Metrics         bool
	Collector       bool
	Secure          bool
	GRPC            bool
	SamplingPercent float64
	ServiceName     string
	AgentID         string
	CollectorHost   string
	CollectorPort   int
	TracesURI       string
	LogsURI         string
}

func newEnvoyOTelView(instanceName string, cfg *config.Config) envoyOTelView {
	exp, ok := cfg.OTelExporter()
	if !ok {
		return envoyOTelView{}
	}
	v := envoyOTelView{
		Traces:          true,
		AccessLogs:      true,
		Metrics:         exp.GRPC,
		Collector:       true,
		Secure:          exp.Secure,
		GRPC:            exp.GRPC,
		SamplingPercent: cfg.TraceSamplingPercent(),
		ServiceName:     gatewayOTelServiceName,
		AgentID:         instanceName,
		CollectorHost:   exp.Host,
		CollectorPort:   exp.Port,
	}
	if !exp.GRPC {
		scheme := "http"
		if exp.Secure {
			scheme = "https"
		}
		v.TracesURI = fmt.Sprintf("%s://%s:%d/v1/traces", scheme, exp.Host, exp.Port)
		v.LogsURI = fmt.Sprintf("%s://%s:%d/v1/logs", scheme, exp.Host, exp.Port)
	}
	return v
}

// UNIT_BOUNDARY_DESCRIPTION: the owner's per-agent choices that change what the agent's gateway renders, so each one also moves the gateway's revision and rolls it. The address requirement is not one of them: every gateway adds a Connection's credential only to a request that names that Connection, by its placeholder or its path prefix, so a request that names none goes upstream with the credential it already carries. An Agent's spec still carries the setting, and the guests that read it keep their answer, but the gateway renders the same either way.
type gatewayChoices struct {
	WebSearchControl bool
	// UNIT_BOUNDARY_DESCRIPTION: set for a Restricted Agent. Its gateway then decrypts every host, not only the hosts of its Connections, so the egress check reads each request whole. The Agent's mark never changes, so this never changes for a gateway either.
	DecryptEveryHost bool
}

// UNIT_BOUNDARY_DESCRIPTION: the annotation the api-server writes on a Restricted Agent when it is made.
func agentRestricted(agent *apiv1.Agent) bool {
	return agent.Annotations[apiv1.AnnRestricted] == "true"
}

func gatewayChoicesOf(agent *apiv1.Agent) gatewayChoices {
	return gatewayChoices{WebSearchControl: agent.Spec.WebSearchControl, DecryptEveryHost: agentRestricted(agent)}
}

func (g gatewayChoices) applyTo(chains []envoyHostChain) {
	for i := range chains {
		chains[i].WebSearchControl = g.WebSearchControl
	}
}

func BuildEnvoyBootstrapConfigMap(instanceName string, cfg *config.Config, ownerRef metav1.OwnerReference, secrets []corev1.Secret, l7Hosts []string, choices gatewayChoices) (*corev1.ConfigMap, error) {
	chains := chainsFromSecrets(secrets, l7Hosts)
	choices.applyTo(chains)
	yaml, err := renderEnvoyBootstrapFor(instanceName, cfg, chains, true, choices)
	if err != nil {
		return nil, err
	}
	data := map[string]string{"envoy.yaml": yaml}
	if cfg.GatewayUpstreamTrustBundle != "" {
		data[envoyUpstreamCAKey] = cfg.GatewayUpstreamTrustBundle
	}
	data[machineDNSCorefileKey] = machineDNSCorefile(cfg)
	if data[envoyLeafSDSKey], err = renderLeafSDS(""); err != nil {
		return nil, err
	}
	return &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name:            EnvoyBootstrapName(instanceName),
			Namespace:       cfg.Namespace,
			Labels:          map[string]string{LabelAgent: instanceName},
			OwnerReferences: []metav1.OwnerReference{ownerRef},
		},
		Data: data,
	}, nil
}

func envoyVolumes(instanceName string, cfg *config.Config, secrets []corev1.Secret, l7Hosts []string) []corev1.Volume {
	volumes := []corev1.Volume{{
		Name: envoyBootstrapVolume,
		VolumeSource: corev1.VolumeSource{
			ConfigMap: &corev1.ConfigMapVolumeSource{
				LocalObjectReference: corev1.LocalObjectReference{Name: EnvoyBootstrapName(instanceName)},
			},
		},
	}}
	for _, s := range secrets {
		if !gatewayMountsSecret(s) {
			continue
		}
		keys := gatewayDataKeys(s)
		items := make([]corev1.KeyToPath, 0, len(keys))
		for _, k := range keys {
			items = append(items, corev1.KeyToPath{Key: k, Path: k})
		}
		volumes = append(volumes, corev1.Volume{
			Name: "cred-" + s.Name,
			VolumeSource: corev1.VolumeSource{
				Secret: &corev1.SecretVolumeSource{SecretName: s.Name, Items: items},
			},
		})
	}
	if len(secrets) > 0 || len(l7Hosts) > 0 || cfg.TelemetryEnabled() {
		volumes = append(volumes, corev1.Volume{
			Name: envoyLeafTLSVolume,
			VolumeSource: corev1.VolumeSource{
				Secret: &corev1.SecretVolumeSource{
					SecretName: EnvoyLeafSecretName(instanceName),
					Optional:   new(false),
				},
			},
		})
	}
	return volumes
}

const envoyBootstrapTemplateRev = "v36-connect-after-check"

func envoySecretsRev(secrets []corev1.Secret, l7Hosts []string) string {
	parts := []string{"tmpl=" + envoyBootstrapTemplateRev}
	for _, h := range l7Hosts {
		parts = append(parts, "l7|"+h)
	}
	for _, s := range secrets {
		parts = append(parts, fmt.Sprintf("%s|%s|%s|%s|%s|%s|%s|%s|%s",
			s.Name,
			s.Annotations[envoySecretPurposeAnn],
			s.Annotations[envoyHostPatternAnn],
			s.Labels[envoySecretTypeLabel],
			s.Labels[envoyConnectionLabel],
			s.Annotations[envoyHeaderNameAnn],
			s.Annotations[envoyQueryParamAnn],
			s.Annotations[envoyInjectionHostsAnn],
			strings.Join(gatewayDataKeys(s), ","),
		)+checkBodyRevMark(s))
	}
	sort.Strings(parts[1:])
	sum := sha256.Sum256([]byte(strings.Join(parts, "\n")))
	return hex.EncodeToString(sum[:8])
}

// UNIT_BOUNDARY_DESCRIPTION: what a Secret that asks for the body check adds to the gateway's revision. The annotation is already in the revision, so a flag that appears or goes away rolls the gateway. But a controller from before the flag hashed the same annotation and rendered no body check, and the first controller that knows the flag would keep that revision and that gateway. This mark makes it roll that gateway once. A Secret without the flag adds nothing, so an upgrade rolls no other gateway.
func checkBodyRevMark(s corev1.Secret) string {
	if len(checkBodyHosts(parseConnectionHosts(s))) == 0 {
		return ""
	}
	return "|check-body"
}

func envoyGatewayRev(cfg *config.Config, secrets []corev1.Secret, l7Hosts []string, choices gatewayChoices) string {
	rev := envoySecretsRev(secrets, l7Hosts)
	if cfg.GatewayUpstreamTrustBundle == "" && choices == (gatewayChoices{}) && !cfg.GatewayAccessLog {
		return rev
	}
	if cfg.GatewayUpstreamTrustBundle != "" {
		rev += "\ntrust=" + cfg.GatewayUpstreamTrustBundle
	}
	if cfg.GatewayAccessLog {
		rev += "\naccess-log"
	}
	if choices.WebSearchControl {
		rev += "\nweb-search-control"
	}
	if choices.DecryptEveryHost {
		rev += "\ndecrypt-every-host"
	}
	sum := sha256.Sum256([]byte(rev))
	return hex.EncodeToString(sum[:8])
}

// UNIT_BOUNDARY_DESCRIPTION: the files of a Connection Secret that a gateway's chains read: the delivered credential or signed key, and an upstream CA. An entry names its own SDS file when it carries one, and the other spellings cover the default and the Agent Key's. Nothing else in the Secret reaches the pod, so what it holds at rest, such as the client secret or the refresh token an OAuth Connection renews with, stays out of it.
func gatewayDataKeys(s corev1.Secret) []string {
	read := map[string]bool{}
	for _, e := range parseConnectionHosts(s) {
		if e.Signing != nil {
			read[e.Signing.CredentialsKey] = true
		}
		if e.SDSKey != "" {
			read[e.SDSKey] = true
		}
		if e.CAKey != "" && !unsafeDataKey(e.CAKey) {
			read[e.CAKey] = true
		}
	}
	var keys []string
	for k, v := range s.Data {
		if k == envoyCredentialKeySDS || strings.HasSuffix(k, ".sds.yaml") || (len(v) > 0 && read[k]) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	return keys
}

// UNIT_BOUNDARY_DESCRIPTION: whether the gateway mounts a Secret at all. An allow-only Secret carries no credential, and one whose files the chains do not name has nothing to mount. Such a Secret keeps its volume out of the pod rather than mounting it whole, since a volume with no item list projects every key.
func gatewayMountsSecret(s corev1.Secret) bool {
	return s.Labels[envoySecretTypeLabel] != envoySecretTypeAllowOnly && len(gatewayDataKeys(s)) > 0
}

func envoyContainer(instanceName string, cfg *config.Config, secrets []corev1.Secret, l7Hosts []string) corev1.Container {
	mounts := []corev1.VolumeMount{{
		Name:      envoyBootstrapVolume,
		MountPath: envoyBootstrapMount,
		ReadOnly:  true,
	}}
	for _, s := range secrets {
		if !gatewayMountsSecret(s) {
			continue
		}
		mounts = append(mounts, corev1.VolumeMount{
			Name:      "cred-" + s.Name,
			MountPath: envoyCredentialsRoot + "/cred-" + s.Name,
			ReadOnly:  true,
		})
	}
	if len(secrets) > 0 || len(l7Hosts) > 0 || cfg.TelemetryEnabled() {
		mounts = append(mounts, corev1.VolumeMount{
			Name:      envoyLeafTLSVolume,
			MountPath: envoyLeafTLSMount,
			ReadOnly:  true,
		})
	}
	c := corev1.Container{
		Name:            "envoy",
		Image:           cfg.EnvoyImage,
		ImagePullPolicy: corev1.PullIfNotPresent,
		Args: []string{
			"--config-path", envoyBootstrapMount + "/envoy.yaml",
			"--log-level", "info",
			"--concurrency", envoyWorkerConcurrency,
		},
		VolumeMounts: mounts,
		Resources: corev1.ResourceRequirements{
			Requests: corev1.ResourceList{
				corev1.ResourceCPU:    resource.MustParse("50m"),
				corev1.ResourceMemory: resource.MustParse("64Mi"),
			},
		},
		SecurityContext: &corev1.SecurityContext{
			AllowPrivilegeEscalation: new(false),
			Capabilities:             &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
			ReadOnlyRootFilesystem:   new(true),
			RunAsNonRoot:             new(true),
			SeccompProfile:           &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
		},
	}
	c.Env = gatewayOTelEnv(instanceName, cfg)
	return c
}

func gatewayOTelEnv(instanceName string, cfg *config.Config) []corev1.EnvVar {
	if !cfg.OTelEnabled() {
		return nil
	}
	effective := map[string]string{}
	if cfg.GatewayOTLPEndpoint != "" {
		effective["OTEL_EXPORTER_OTLP_ENDPOINT"] = cfg.GatewayOTLPEndpoint
		proto := cfg.GatewayOTLPProtocol
		if proto == "" {
			proto = "grpc"
		}
		effective["OTEL_EXPORTER_OTLP_PROTOCOL"] = proto
	}
	keys := make([]string, 0, len(cfg.OTelEnv)+len(effective))
	for k := range cfg.OTelEnv {
		if k == "OTEL_RESOURCE_ATTRIBUTES" || k == "OTEL_SERVICE_NAME" {
			continue
		}
		if strings.HasSuffix(k, "HEADERS") {
			continue
		}
		if _, ok := effective[k]; ok {
			continue
		}
		keys = append(keys, k)
	}
	for k := range effective {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	env := make([]corev1.EnvVar, 0, len(keys)+1)
	for _, k := range keys {
		v, ok := effective[k]
		if !ok {
			v = cfg.OTelEnv[k]
		}
		env = append(env, corev1.EnvVar{Name: k, Value: v})
	}
	env = append(env, corev1.EnvVar{
		Name:  "OTEL_RESOURCE_ATTRIBUTES",
		Value: fmt.Sprintf("service.name=%s,platform.gateway.id=%s,k8s.namespace.name=%s", gatewayOTelServiceName, instanceName, cfg.Namespace),
	})
	return env
}
