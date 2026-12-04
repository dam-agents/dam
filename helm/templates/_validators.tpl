{{/*
Chart-level validators. Each `platform.validate.*` template either
no-ops or calls `fail` to abort `helm install / upgrade / template`.
The top-level `platform.validate` dispatches to all of them; it is
invoked once from `templates/validate.yaml`.

To add a new validator: define `platform.validate.<name>` here and
add it to the include list in `platform.validate`.
*/}}

{{- define "platform.validate" -}}
{{- include "platform.validate.vmRunnerNeedsAMemoryLimit" . -}}
{{- include "platform.validate.openShiftSignalMoved" . -}}
{{- include "platform.validate.openShiftSccForPrivilegedVMPieces" . -}}
{{- include "platform.validate.vmRunnersHaveANodeImageCache" . -}}
{{- include "platform.validate.vmImageCachePathIsItsOwn" . -}}
{{- include "platform.validate.vmImageCacheLegacyPath" . -}}
{{- include "platform.validate.vmImageCacheEgress" . -}}
{{- include "platform.validate.vmValuesTheControllerCanUse" . -}}
{{- include "platform.validate.vmRunnerPodsNeedAReleaseDirectory" . -}}
{{- include "platform.validate.vmValuesThisChartNoLongerReads" . -}}
{{- include "platform.validate.templatesRenamedFromAgentTemplates" . -}}
{{- include "platform.validate.templateDefaultsRenamed" . -}}
{{- include "platform.validate.controllerConfigKeys" . -}}
{{- include "platform.validate.termsRequired" . -}}
{{- include "platform.validate.signUps" . -}}
{{- include "platform.validate.enterpriseGitHubNeedsBothHostAndToken" . -}}
{{- include "platform.validate.unenforcedMeshOnlyOnALocalCluster" . -}}
{{- include "platform.validate.istioHostProbeSNAT" . -}}
{{- include "platform.validate.controllerGatewayEgress" . -}}
{{- include "platform.validate.featureModes" . -}}
{{- include "platform.validate.monitoringNeedsTheCollector" . -}}
{{- include "platform.validate.environmentsUrlNamesTheDomain" . -}}
{{- include "platform.validate.backchannelHostsAreItsOwn" . -}}
{{- include "platform.validate.agentStore" . -}}
{{- include "platform.validate.clickstackPasswords" . -}}
{{- include "platform.validate.agentNamespaceIsItsOwn" . -}}
{{- include "platform.validate.noContainerAgents" . -}}
{{- end -}}

{{/*
The api-server serves a request on the address set its host name names, so a
backchannel host that is also a public one would be served on either set. The
api-server would refuse to start; the render fails first.
*/}}
{{- define "platform.validate.backchannelHostsAreItsOwn" -}}
{{- if .Values.backchannel.enabled -}}
{{- $public := list -}}
{{- range $u := list (include "platform.url.ui" $) (include "platform.url.keycloak" $) (include "platform.url.share" $) (include "platform.url.content" $) -}}
{{- $public = append $public (include "platform.url.host" $u | lower) -}}
{{- end -}}
{{- range $sub := list "" "keycloak" "share" "content" -}}
{{- $host := include "platform.url.host" (include "platform.backchannel.url" (dict "root" $ "sub" $sub)) | lower -}}
{{- if has $host $public -}}
{{- fail (printf "backchannel.domain gives the host %s, which the public addresses use too; give the backchannel a domain of its own." $host) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The api-server takes the environments domain from the Environments URL, and
the wildcard Ingress takes it from environments.domain. If the two differ,
every address the Ingress sends to the api-server is one it does not know.
*/}}
{{- define "platform.validate.environmentsUrlNamesTheDomain" -}}
{{- with .Values.urls.environments -}}
{{- $domain := $.Values.environments.domain -}}
{{- if not $domain -}}
{{- fail "urls.environments needs environments.domain: the wildcard Ingress for the addresses is rendered only with a domain." -}}
{{- end -}}
{{- if not (regexMatch "^https?://" .) -}}
{{- fail (printf "urls.environments must be a complete URL with its scheme, got %q." .) -}}
{{- end -}}
{{- $host := include "platform.url.host" . -}}
{{- if ne $host (printf "{host}.%s" $domain) -}}
{{- fail (printf "urls.environments must name the host {host}.%s (environments.domain), got %q." $domain .) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The VM pool alerts read what the platform collector exports, and the collector
exists only with clickstack.enabled.
*/}}
{{- define "platform.validate.monitoringNeedsTheCollector" -}}
{{- if and .Values.monitoring.enabled (not .Values.clickstack.enabled) -}}
{{- fail "monitoring.enabled needs clickstack.enabled: the VM pool series are exported by the platform collector, which runs only with ClickStack." -}}
{{- end -}}
{{- end -}}

{{/*
The api-server refuses to start on a feature mode it cannot read, and on a mode
for an internal feature: each person's own switch decides those, so a mode
would do nothing and the operator would not know.
*/}}
{{- define "platform.validate.featureModes" -}}
{{- $internal := include "platform.internalFeatures" . | fromJsonArray -}}
{{- range $id, $mode := fromJson (include "platform.featureModes" $) -}}
{{- if has $id $internal -}}
{{- fail (printf "features.%s: %s is an internal feature, which an install cannot set. Remove it from features." $id $id) -}}
{{- end -}}
{{- if not (has $mode (list "off" "user" "on")) -}}
{{- fail (printf "features.%s must be off, user or on, got %v." $id $mode) -}}
{{- end -}}
{{- end -}}
{{- if not (has (include "platform.featureDefault" .) (list "off" "user" "on")) -}}
{{- fail (printf "featureDefault must be off, user or on, got %v." .Values.featureDefault) -}}
{{- end -}}
{{- end -}}

{{/*
The internal features, as the api-server's contract lists them
(packages/api-server-api/src/modules/features/modes.ts).
*/}}
{{- define "platform.internalFeatures" -}}
{{- list "advanced-connections" "processes" "environments" "hermes" "github-enterprise-hosts" "chat-network-approvals" "one-time-tasks" "security-check" | toJson -}}
{{- end -}}

{{/*
One feature mode as written. YAML 1.1 reads an unquoted on/off as a boolean, so
a boolean is taken as the mode it was written as. `experimental` is the old
name of `user`.
*/}}
{{- define "platform.featureMode" -}}
{{- if kindIs "bool" . -}}
{{- ternary "on" "off" . -}}
{{- else if eq (toString .) "experimental" -}}
user
{{- else -}}
{{- . -}}
{{- end -}}
{{- end -}}

{{/*
`featureDefault`, read the way `platform.featureModes` reads each mode.
*/}}
{{- define "platform.featureDefault" -}}
{{- $mode := .Values.featureDefault -}}
{{- if kindIs "bool" $mode -}}
{{- include "platform.featureMode" $mode -}}
{{- else -}}
{{- include "platform.featureMode" ($mode | default "user") -}}
{{- end -}}
{{- end -}}

{{/*
`virtualization.runner.seccomp`, read the way `platform.featureModes` reads a
mode: an unquoted `off` arrives as `false`, which `default` would take as unset.
*/}}
{{- define "platform.vmRunner.seccomp" -}}
{{- $mode := .Values.virtualization.runner.seccomp -}}
{{- if kindIs "bool" $mode -}}
{{- ternary "on" "off" $mode -}}
{{- else -}}
{{- $mode | default "enforce" -}}
{{- end -}}
{{- end -}}

{{/*
`features` as JSON, each mode read by `platform.featureMode`.
*/}}
{{- define "platform.featureModes" -}}
{{- $modes := dict -}}
{{- range $id, $mode := .Values.features | default dict -}}
{{- $_ := set $modes $id (include "platform.featureMode" $mode) -}}
{{- end -}}
{{- toJson $modes -}}
{{- end -}}

{{/*
controller.gatewayEgress opens private ranges and the cluster DNS pods to every
agent gateway, and the node image cache renders the same DNS rule and the same
peers shape into its own policy. The controller renders them into each
gateway's NetworkPolicy, which Kubernetes rejects outright when an entry is not
a CIDR or a selector is not one it can use — and a rejected policy fails every
agent's reconcile. A /0 entry would reopen every private range the policy
exists to close.
*/}}
{{- define "platform.validate.controllerGatewayEgress" -}}
{{- $egress := .Values.controller.gatewayEgress | default dict -}}
{{- range ($egress.extraCidrs | default list) -}}
{{- $entry := toString . -}}
{{- include "platform.validate.cidr" (dict "name" "controller.gatewayEgress.extraCidrs" "value" $entry) -}}
{{- if eq (int (last (splitList "/" $entry))) 0 -}}
{{- fail (printf "controller.gatewayEgress.extraCidrs entry %q opens every private range to agent gateways, which is what their egress policy closes. Name the enterprise service's own range instead." $entry) -}}
{{- end -}}
{{- end -}}
{{- $dns := $egress.clusterDns | default dict -}}
{{- if $dns -}}
{{- include "platform.validate.selector" (dict "name" "controller.gatewayEgress.clusterDns" "namespace" $dns.namespace "labels" ($dns.podLabels | default dict)) -}}
{{- range ($dns.ports | default list) -}}
{{- include "platform.validate.port" (dict "name" "controller.gatewayEgress.clusterDns" "value" .) -}}
{{- end -}}
{{- end -}}
{{- range ($egress.peers | default list) -}}
{{- $namespace := .namespace -}}
{{- include "platform.validate.selector" (dict "name" "controller.gatewayEgress.peers" "namespace" $namespace "labels" (.podLabels | default dict)) -}}
{{- range (.ports | default list) -}}
{{- include "platform.validate.port" (dict "name" (printf "controller.gatewayEgress.peers (namespace %q)" (toString $namespace)) "value" .) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
istio.enforce=false leaves every AuthorizationPolicy rendered and none
enforced: the api-server trusts the agent ID in a harness URL because the
waypoint admitted only that agent's principal, so without the mesh any pod
can act as any agent. That is acceptable on a developer's own cluster whose
kernel cannot run the ambient dataplane, and nowhere else. The marker is a
ConfigMap only `mise run cluster:install -- --no-mesh` creates, and that task
refuses to run under CI. `lookup` finds nothing during an offline render, so
helm template, a GitOps controller's render and a pipeline's render all fail
here, and so does an install on any cluster nobody provisioned that way.
*/}}
{{- define "platform.validate.unenforcedMeshOnlyOnALocalCluster" -}}
{{- $enforce := .Values.istio.enforce -}}
{{- if not (kindIs "bool" $enforce) -}}
{{- fail (printf "istio.enforce must be true or false, got the %s %q (--set-string and quoted YAML make a string)." (kindOf $enforce) (toString $enforce)) -}}
{{- end -}}
{{- if not $enforce -}}
{{- if not (lookup "v1" "ConfigMap" "kube-system" "platform-local-no-mesh") -}}
{{- fail "istio.enforce=false is local-only: it leaves every AuthorizationPolicy unenforced, so any pod can call the harness as any agent. The chart accepts it only on a cluster provisioned by `mise run cluster:install -- --no-mesh`, which marks the cluster with the kube-system ConfigMap platform-local-no-mesh. It is refused in an offline render (helm template, GitOps) and on every other cluster." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
An owner gateway is in the ambient mesh, so the kubelet's readiness probe of it
arrives from the link-local source istio-cni rewrites a host probe to. The
gateway's ingress policy admits exactly the ranges istio.hostProbeSNAT names, on
its health port alone: a range Kubernetes cannot parse is rejected with the
whole policy, which leaves the pod ungated until the next apply, and a list
that names none leaves no rule admitting the probe, so the pod never turns
ready.
*/}}
{{- define "platform.validate.istioHostProbeSNAT" -}}
{{- $cidrs := .Values.istio.hostProbeSNAT | default list -}}
{{- if not $cidrs -}}
{{- fail "istio.hostProbeSNAT names no source, so no rule admits the kubelet's readiness probe of a meshed owner gateway and it never turns ready. Set the ranges istio-cni's HOST_PROBE_SNAT_IP and HOST_PROBE_SNAT_IPV6 name, which default to 169.254.7.127/32 and fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128." -}}
{{- end -}}
{{- range $cidrs -}}
{{- include "platform.validate.cidr" (dict "name" "istio.hostProbeSNAT" "value" .) -}}
{{- end -}}
{{- end -}}

{{/*
The kit reader needs the host and the token together. Rendering one without
the other would drop the pair silently, and every catalog and kit on that
host would then read as a host nobody named — which the refresh settles as
the author withdrawing them, pruning the very rows the setting was added to
serve. Fail at render instead, where the operator is looking.
*/}}
{{- define "platform.validate.enterpriseGitHubNeedsBothHostAndToken" -}}
{{- $ghe := dig "enterprise" dict (.Values.github | default dict) -}}
{{- $named := $ghe.host | default "" | trim -}}
{{- $fallback := dig "oauthAppDefaults" "githubEnterprise" "host" "" .Values.apiServer | trim -}}
{{- $token := $ghe.token | default "" | trim -}}
{{- if and $named (not $token) -}}
{{- fail (printf "github.enterprise.host is %q but github.enterprise.token is empty. The platform cannot read that host without a token, and the kits on it would be pruned rather than held. Set the token, or clear the host." $named) -}}
{{- end -}}
{{- if and $token (not $named) (not $fallback) -}}
{{- fail "github.enterprise.token is set but no enterprise host is. Set github.enterprise.host (or apiServer.oauthAppDefaults.githubEnterprise.host), or clear the token — a token with no host to send it to reads nothing." -}}
{{- end -}}
{{- end -}}

{{/*
The install must carry the terms the person accepting them saw.
*/}}
{{- define "platform.validate.termsRequired" -}}
{{- if not (.Values.terms.text | default "" | trim) -}}
{{- fail "terms.text is required. Supply via `helm install --set-file terms.text=./TERMS.md`." -}}
{{- end -}}
{{- if not (.Values.terms.version | default "" | trim) -}}
{{- fail "terms.version is required. Bump on material text changes to re-prompt every user." -}}
{{- end -}}
{{- end -}}

{{/*
The api-server refuses to start on any other value, so catch it at install.
*/}}
{{- define "platform.validate.signUps" -}}
{{- if not (has .Values.signUps (list "open" "closed")) -}}
{{- fail (printf "signUps must be \"open\" or \"closed\", got %q." (toString .Values.signUps)) -}}
{{- end -}}
{{- end -}}

{{/*
The runner admits machines against its own memory limit, read through the
downward API. With no limit that reads as the node's allocatable, so the
runner promises machines the whole node while itself being BestEffort and
first evicted — taking every machine with it.
*/}}
{{- define "platform.validate.vmRunnerNeedsAMemoryLimit" -}}
{{- $r := .Values.virtualization.runner.resources | default dict -}}
{{- if not (dig "limits" "memory" "" $r) -}}
{{- fail "virtualization.runner.resources.limits.memory is required. The runner admits machines against that limit; without one it reads the node's allocatable and is BestEffort, so it over-promises memory and is evicted first." -}}
{{- end -}}
{{- end -}}

{{/*
The OpenShift signal moved from `openshift.scc.anyuidCapNet.enabled` to
`openshift.enabled` when the chart stopped rendering an SCC. A values file that
still carries the old key would render a vanilla-Kubernetes install on an
OpenShift cluster, and admission would then refuse the runner for its hostPath,
so it fails here instead of at the first runner.
*/}}
{{- define "platform.validate.openShiftSignalMoved" -}}
{{- if hasKey (.Values.openshift | default dict) "scc" -}}
{{- fail "openshift.scc.anyuidCapNet is gone: the chart renders no SCC any more. Set openshift.enabled=true instead — the same signal, under the name it now means." -}}
{{- end -}}
{{- end -}}

{{/*
On OpenShift no SCC the chart renders admits a hostPath volume, so without a
built-in SCC bound as well, admission refuses the runner. The chart renders no
SCC.
*/}}
{{- define "platform.validate.openShiftSccForPrivilegedVMPieces" -}}
{{- if .Values.openshift.enabled -}}
{{- $v := .Values.virtualization -}}
{{- if and $v.runner.releaseHostPath (not $v.runner.hostAddress) (not $v.runner.scc) -}}
{{- fail "on OpenShift, virtualization.runner.releaseHostPath needs virtualization.runner.scc — no SCC the chart renders admits a hostPath, so the volume the runners and the release stager mount is refused, and the stager labels the directory as spc_t. Set an SCC that admits a hostPath and leaves the SELinux type to the pod (seLinuxContext RunAsAny)." -}}
{{- end -}}
{{- if and (not $v.runner.hostAddress) (not $v.runner.scc) -}}
{{- fail "on OpenShift, virtualization.runner.scc is required — no SCC the chart renders admits a hostPath, so the hostPath volume of the node image cache (virtualization.imageCache.hostPath), which every runner and the image cache service mount, is refused. Set an SCC that admits a hostPath and leaves the SELinux type to the pod (seLinuxContext RunAsAny), such as hostmount-anyuid." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The node image cache is the only place a runner pod gets an image from: its
service is the only writer of the node directory, and the runners mount it
read-only. With no directory named there is no cache and no runner can boot
anything. The Mac's host runner runs outside the cluster with a cache of its own.
*/}}
{{- define "platform.validate.vmRunnersHaveANodeImageCache" -}}
{{- $v := .Values.virtualization -}}
{{- if and (not $v.runner.hostAddress) (not ($v.imageCache | default dict).hostPath) -}}
{{- fail "virtualization.imageCache.hostPath is required — the node directory tree the image cache service unpacks every image into, and the only place a runner gets an image from. Set it to a root on the runner nodes, such as /var/lib/platform-images; the chart appends this install's own subdirectory (imageCache.hostPath/<release namespace>/<release name>), which on OpenShift sits under the directory etc/openshift-node-config creates." -}}
{{- end -}}
{{- end -}}

{{/*
Nodes are shared, and a node directory is either the install's own or it is a
collision: the image cache service is the only writer of the directory it
serves, so an install given another's unlinks its socket and serves its trees,
and the release stager prunes every entry in the directory it stages into. The
chart derives the directory from the install's name, so two installs cannot be
given one; what is left to check is that the value is a path on the node and
that the derived directory stays out of the release directory's tree. Both
comparisons run on `clean`ed paths: `a//b`, `a/./b` and `a/x/../b` name the
same directory as `a/b`.
*/}}
{{- define "platform.validate.vmImageCachePathIsItsOwn" -}}
{{- $v := .Values.virtualization -}}
{{- $root := (($v.imageCache | default dict).hostPath | default "") | toString -}}
{{- if and (not $v.runner.hostAddress) $root -}}
{{- if not (hasPrefix "/" $root) -}}
{{- fail (printf "virtualization.imageCache.hostPath %q is not an absolute path: it is a directory on every runner node, so it starts at /." $root) -}}
{{- end -}}
{{- $dir := include "platform.vmImageCache.dir" . | clean -}}
{{- $release := include "platform.vmRunner.releaseDir" . -}}
{{- if $release -}}
{{- $release = printf "%s/" ($release | clean) -}}
{{- if or (hasPrefix $release (printf "%s/" $dir)) (hasPrefix (printf "%s/" $dir) $release) -}}
{{- fail (printf "virtualization.imageCache.hostPath %q puts this install's cache directory %q in the release directory %q: the release stager prunes every entry there that is not one of its own releases, which would delete the cached trees a machine is booting from. Give the cache a root outside it." $root $dir ($release | trimSuffix "/")) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
An upgrade that moves the cache directory reaches every runner that rolls,
and the rollout waits out a busy owner's turn — `runner.rollout.idleWait`, a
day by default — so for that long a runner still mounts the directory the
previous release gave it. That directory's socket is gone once the service
serves the new one, and a runner that dials it boots only the trees its own
machines already hold. `imageCache.legacyPath` is that old directory, kept
alive by a second cache service over it until the roll reaches every runner.
It has to be the whole host directory a previous release served, and share no
directory with this install's own: one service over a directory that holds the
other's trees evicts them as its own least recently written.
*/}}
{{- define "platform.validate.vmImageCacheLegacyPath" -}}
{{- $v := .Values.virtualization -}}
{{- $legacy := (($v.imageCache | default dict).legacyPath | default "") | toString -}}
{{- if and (not $v.runner.hostAddress) $legacy -}}
{{- if not (hasPrefix "/" $legacy) -}}
{{- fail (printf "virtualization.imageCache.legacyPath %q is not an absolute path: it is the host directory a previous release served on every runner node, so it starts at /." $legacy) -}}
{{- end -}}
{{- $dir := include "platform.vmImageCache.dir" . | clean -}}
{{- if $dir -}}
{{- $old := printf "%s/" ($legacy | clean) -}}
{{- $new := printf "%s/" $dir -}}
{{- if or (eq ($legacy | clean) $dir) (hasPrefix $new $old) (hasPrefix $old $new) -}}
{{- fail (printf "virtualization.imageCache.legacyPath %q shares a directory with the cache directory %q this install serves: the window runs a second service over the legacy directory, and one over a directory that holds the other's trees evicts them as its own least recently written. Name the old directory alone, outside %q." $legacy $dir $dir) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
An address/prefix, either family. Kubernetes rejects the whole NetworkPolicy
on an entry it cannot parse, and a rejected policy leaves the pod it names
ungated until the next apply lands, so an entry is judged here rather than by
the API server: four decimal octets and a prefix up to 32, or an RFC 4291
group form — hex fields, at most one `::`, an optional dotted IPv4 tail in the
last two, and no more fields than the shape holds, which the pattern this
replaces let through (`2001:::1/64`). The prefix is decimal with no leading
zero, because Helm reads a leading zero as octal: `10.0.0.0/07` rendered as
prefix 7 and `2001:db8::/064` as 52, while `netip.ParsePrefix` refuses a leading
zero outright, so a `controller.gatewayEgress` range written that way passed the
render and the controller then refused to start. A range a policy carries
reaches consumers with parsers of their own. (`10.0.0.0/08` is no octal number,
so Helm read it as 0 and the opens-every-range rule refused it for another
reason.)
*/}}
{{- define "platform.validate.cidr" -}}
{{- $value := toString .value -}}
{{- $parts := splitList "/" $value -}}
{{- $octet := "(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])" -}}
{{- $v4 := printf "^%s(\\.%s){3}$" $octet $octet -}}
{{- $valid := false -}}
{{- if eq (len $parts) 2 -}}
{{- $addr := index $parts 0 -}}
{{- $prefix := index $parts 1 -}}
{{- if regexMatch $v4 $addr -}}
{{- $valid = and (regexMatch "^(0|[1-9][0-9]?)$" $prefix) (le (int $prefix) 32) -}}
{{- else if contains ":" $addr -}}
{{- $head := $addr -}}
{{- $tail := last (splitList ":" $addr) -}}
{{- if contains "." $tail -}}
{{- $head = "" -}}
{{- if regexMatch $v4 $tail -}}{{- $head = printf "%s0:0" (trimSuffix $tail $addr) -}}{{- end -}}
{{- end -}}
{{- if and $head (regexMatch "^(0|[1-9][0-9]{0,2})$" $prefix) (le (int $prefix) 128) -}}
{{- $halves := splitList "::" $head -}}
{{- $left := index $halves 0 -}}
{{- $right := "" -}}
{{- if eq (len $halves) 2 -}}{{- $right = index $halves 1 -}}{{- end -}}
{{- $compressed := eq (len $halves) 2 -}}
{{- $fields := 0 -}}
{{- $bad := or (gt (len $halves) 2) (hasPrefix ":" $left) (hasSuffix ":" $left) (hasPrefix ":" $right) (hasSuffix ":" $right) -}}
{{- range $g := (splitList ":" (ternary (printf "%s:%s" $left $right) $left $compressed)) -}}
{{- if $g -}}
{{- if not (regexMatch "^[0-9a-fA-F]{1,4}$" $g) -}}{{- $bad = true -}}{{- end -}}
{{- $fields = add1 $fields -}}
{{- end -}}
{{- end -}}
{{- if not $bad -}}{{- $valid = ternary (le $fields 7) (eq $fields 8) $compressed -}}{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if not $valid -}}
{{- fail (printf "%s entry %q is not an address/prefix — four decimal octets and a prefix up to 32, or hex groups and a prefix up to 128, the prefix written without a leading zero. Kubernetes rejects the whole NetworkPolicy on one entry its parser cannot read, which leaves the pod it names ungated until the next apply, and the controller will not start on a `controller.gatewayEgress` range its own parser refuses." .name $value) -}}
{{- end -}}
{{- end -}}

{{/*
A pod selector the API server takes. It rejects the whole NetworkPolicy on a
label outside the label grammar — a space in it, an empty name, an over-long
value — and a rejected policy leaves the pod it names ungated until the next
apply lands. The namespace is matched through `kubernetes.io/metadata.name`, so
its name is checked as the label value it is rendered as.
*/}}
{{- define "platform.validate.selector" -}}
{{- if not (kindIs "map" .labels) -}}
{{- fail (printf "%s podLabels must be a map of label keys to values, got the %s %v: a selector rendered from anything else matches no pod the policy admits, or is rejected whole." .name (kindOf .labels) .labels) -}}
{{- end -}}
{{- $namespace := toString .namespace -}}
{{- if not (and (regexMatch "^[a-z0-9]([-a-z0-9]*[a-z0-9])?$" $namespace) (le (len $namespace) 63)) -}}
{{- fail (printf "%s namespace %q is not a namespace name — lower-case alphanumerics and dashes, at most 63, beginning and ending with an alphanumeric. Kubernetes rejects the whole NetworkPolicy it is rendered into, which leaves the pod it names ungated until the next apply lands." .name $namespace) -}}
{{- end -}}
{{- $label := `^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$` -}}
{{- $prefix := `^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$` -}}
{{- range $key, $value := (.labels | default dict) -}}
{{- if not (and (kindIs "string" $key) (kindIs "string" $value)) -}}
{{- fail (printf "%s label %v: %v has to be a string on both sides — a YAML number or boolean renders as one, and Kubernetes refuses the whole NetworkPolicy whose matchLabels holds it, which leaves the pod it names ungated until the next apply lands." $.name $key $value) -}}
{{- end -}}
{{- $parts := splitList "/" (toString $key) -}}
{{- $field := last $parts -}}
{{- $ok := and (le (len $parts) 2) (regexMatch $label $field) (le (len $field) 63) -}}
{{- if eq (len $parts) 2 -}}
{{- $ok = and $ok (regexMatch $prefix (index $parts 0)) (le (len (index $parts 0)) 253) -}}
{{- end -}}
{{- $text := toString $value -}}
{{- if or (not $ok) (and $text (not (and (regexMatch $label $text) (le (len $text) 63)))) -}}
{{- fail (printf "%s label %q: %q is not a label the API server takes — a key is a name of at most 63 alphanumerics, dashes, underscores and dots beginning and ending alphanumeric, optionally under a DNS prefix and a /; a value is the same or empty. Kubernetes rejects the whole NetworkPolicy on one it cannot use, which leaves the pod it names ungated until the next apply lands." $.name (toString $key) $text) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
A port the API server takes, for the same reason: it rejects the whole policy
on `0`, and on anything past 65535, which a policy rendered as text does not
notice.
*/}}
{{- define "platform.validate.port" -}}
{{- $value := toString .value -}}
{{- if not (and (regexMatch "^[0-9]{1,5}$" $value) (ge (int $value) 1) (le (int $value) 65535)) -}}
{{- fail (printf "%s port %s is not a port number between 1 and 65535. Kubernetes rejects the whole NetworkPolicy on one it cannot parse, which leaves the pod it names ungated until the next apply lands." .name $value) -}}
{{- end -}}
{{- end -}}

{{/*
The image cache service's egress policy admits the public internet minus the
ranges the cluster owns, and the cluster DNS pods. A registry inside the
cluster is a peers entry, which Kubernetes rejects without a namespace or a
port and which an empty podLabels on makes every pod in the namespace; a
mirror outside it is a range, which has to be a real block, since a /0 would
reopen every range the policy exists to close.
*/}}
{{- define "platform.validate.vmImageCacheEgress" -}}
{{- $cache := .Values.virtualization.imageCache | default dict -}}
{{- $dns := (.Values.controller.gatewayEgress | default dict).clusterDns | default dict -}}
{{- if and (eq ($cache.dnsPolicy | default "ClusterFirst") "ClusterFirst") (not .Values.virtualization.runner.hostAddress) (not (and $dns.namespace $dns.podLabels)) -}}
{{- fail "virtualization.imageCache.dnsPolicy is ClusterFirst but controller.gatewayEgress.clusterDns names no namespace and podLabels, so the cache policy admits no DNS pod: every registry lookup fails, and a machine boots only the trees the cache already holds. Name the cluster DNS pods, or set imageCache.dnsPolicy=Default and admit the node's resolver in imageCache.egressCidrs." -}}
{{- end -}}
{{- range ($cache.egressCidrs | default list) -}}
{{- $entry := toString . -}}
{{- include "platform.validate.cidr" (dict "name" "virtualization.imageCache.egressCidrs" "value" $entry) -}}
{{- if eq (int (last (splitList "/" $entry))) 0 -}}
{{- fail (printf "virtualization.imageCache.egressCidrs entry %q opens every range to the node image cache service, which is what its egress policy closes — it already reaches the public internet. Name the mirror's own range instead." $entry) -}}
{{- end -}}
{{- end -}}
{{- range ($cache.peers | default list) -}}
{{- $namespace := .namespace -}}
{{- if or (not $namespace) (not .podLabels) (not .ports) -}}
{{- fail (printf "virtualization.imageCache.peers entry %v needs a namespace, the registry pod's podLabels and its ports. Kubernetes rejects a policy entry without a namespace or a port, and an entry with an empty podLabels admits every pod in that namespace." .) -}}
{{- end -}}
{{- include "platform.validate.selector" (dict "name" "virtualization.imageCache.peers" "namespace" $namespace "labels" (.podLabels | default dict)) -}}
{{- range .ports -}}
{{- include "platform.validate.port" (dict "name" (printf "virtualization.imageCache.peers (namespace %q)" $namespace) "value" .) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Values the controller would otherwise take in and fail on later, one agent at a
time: a DNS policy the image cache service does not take is refused by
Kubernetes, and a seccomp mode smolvm does not know installs no filter. A budget
that is not a positive quantity refuses every runner, and a free-space share that
is not a percentage stops the image cache service on every node.
*/}}
{{- define "platform.validate.vmValuesTheControllerCanUse" -}}
{{- $v := .Values.virtualization -}}
{{- if ($v.devicePlugin | default dict).enabled -}}
{{- fail "virtualization.devicePlugin is gone: the chart no longer ships a KVM device plugin, because a plugin is per node and a cluster runs one for every install on it. Run one on the cluster (e.g. squat's generic-device-plugin, as helm/extra/kvm-device-plugin.yaml does for local dev), set virtualization.runner.devices to the resource it publishes (squat.ai/kvm: \"1\"), and drop virtualization.devicePlugin." -}}
{{- end -}}
{{- $dns := ($v.imageCache | default dict).dnsPolicy | default "Default" -}}
{{- if not (has $dns (list "Default" "ClusterFirst")) -}}
{{- fail (printf "virtualization.imageCache.dnsPolicy %q is not one the image cache service supports — use `Default` (the node's resolver) or `ClusterFirst`. See the comment on it in values.yaml for which one." $dns) -}}
{{- end -}}
{{- $seccomp := include "platform.vmRunner.seccomp" . -}}
{{- if not (has $seccomp (list "audit" "enforce" "off")) -}}
{{- fail (printf "virtualization.runner.seccomp %q is not a mode smolvm knows — use `audit`, `enforce` or `off`. smolvm reads any other value as `off`, so a typo would install no filter at all." (toString $seccomp)) -}}
{{- end -}}
{{- $budget := toString (($v.imageCache | default dict).budget | default "") -}}
{{- if not (regexMatch `^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?(Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E)?$` $budget) -}}
{{- fail (printf "virtualization.imageCache.budget %q is not a byte quantity (e.g. 50Gi). It is required: the controller refuses to create a runner without a bound on what the node's cached images may occupy." $budget) -}}
{{- end -}}
{{- if regexMatch `^0*(\.0*)?([eE][+-]?[0-9]+)?[A-Za-z]*$` $budget -}}
{{- fail (printf "virtualization.imageCache.budget %q leaves the cached images no room at all, so no runner can fetch an image. Give it a positive size well under the disk it sits on." $budget) -}}
{{- end -}}
{{- $minFree := toString (($v.imageCache | default dict).minFreePercent) -}}
{{- if not (regexMatch `^[0-9]{1,2}$` $minFree) -}}
{{- fail (printf "virtualization.imageCache.minFreePercent %q is not a whole percentage from 0 to 99. It is the share of the cache directory's filesystem a fetch must leave free; keep it above the kubelet's hard-eviction threshold for that filesystem (nodefs.available, and imagefs.available when the two share a disk)." $minFree) -}}
{{- end -}}
{{- end -}}

{{/*
A runner pod takes a new runner image only as a hand-off from the node
directory the release stager writes, so an install with runner pods must name
one. The host runner of a local Mac cluster runs outside any pod and needs
none.
*/}}
{{- define "platform.validate.vmRunnerPodsNeedAReleaseDirectory" -}}
{{- $v := .Values.virtualization -}}
{{- if and (not $v.runner.hostAddress) (not $v.runner.releaseHostPath) -}}
{{- fail "virtualization.runner.releaseHostPath is required: the release stager copies each runner release there, and every runner pod's loader takes a new runner image from it without rebooting a machine (unless that release declares another reboot key than the pod's release, which rolls the pods and reboots them; a pod whose release declares no key takes it in place). Set it to a node directory such as /var/lib/platform-vm-runner-releases; each install stages into its own subdirectory of it." -}}
{{- end -}}
{{- end -}}

{{/*
Virtualization values the chart no longer reads. Helm keeps a value nothing
reads without a word, so an install that still sets one would be quietly given
something else: the node image cache service can no longer be switched off and
runs where the runners do, the runner admits sources by its NetworkPolicy
alone, every owner's runner runs `runner.image`, and a runner neither caches
on its own claim, resolves any name, nor reaches anything but its gateways.
Fail at render instead, naming what took each one's place.
*/}}
{{- define "platform.validate.vmValuesThisChartNoLongerReads" -}}
{{- $v := .Values.virtualization | default dict -}}
{{- $cache := $v.imageCache | default dict -}}
{{- $runner := $v.runner | default dict -}}
{{- if hasKey $cache "preload" -}}
{{- fail "virtualization.imageCache.preload is no longer read. The node image cache service is the only writer of the directory it serves, so it always runs where imageCache.hostPath is set, on the runners' own nodeSelector and tolerations; its interval is virtualization.imageCache.preloadInterval and its resources virtualization.imageCache.resources. Remove the preload block." -}}
{{- end -}}
{{- if hasKey $runner "ingressCidrs" -}}
{{- fail "virtualization.runner.ingressCidrs is no longer read. The runner's NetworkPolicy is the only gate on its published ports, admitting the api-server and the controller. Remove the key." -}}
{{- end -}}
{{- if hasKey $runner "releaseSameRuntimeOnly" -}}
{{- fail "virtualization.runner.releaseSameRuntimeOnly is no longer read: a runner release built against another VM runtime is handed off in place (unless it declares another reboot key than the pod's release, which rolls the pods instead; a pod whose release declares no key takes it in place), and a machine whose runtime errors, or whose guest goes quiet, is rebooted onto the runner's own runtime. To leave the new runtime, configure the previous runner image again. Remove the key." -}}
{{- end -}}
{{- if or (hasKey $runner "dnsCidrs") (hasKey $runner "clusterDns") -}}
{{- fail "virtualization.runner.dnsCidrs and virtualization.runner.clusterDns are no longer read. A runner never resolves a name: the node image cache service (virtualization.imageCache) fetches every image, so the runner's NetworkPolicy admits no resolver. Remove the keys." -}}
{{- end -}}
{{- if hasKey $runner "dnsPolicy" -}}
{{- fail "virtualization.runner.dnsPolicy is no longer read. A runner never resolves a name; the image cache service, which fetches every image, takes virtualization.imageCache.dnsPolicy instead. Move the value there." -}}
{{- end -}}
{{- if or (hasKey $runner "egressCidrs") (hasKey $runner "egressExceptCidrs") -}}
{{- fail "virtualization.runner.egressCidrs and virtualization.runner.egressExceptCidrs are no longer read. A runner dials nothing but its owner's gateways, so its NetworkPolicy admits those alone, always. Remove the keys." -}}
{{- end -}}
{{- if hasKey $runner "imageArchiveHostPath" -}}
{{- fail "virtualization.runner.imageArchiveHostPath is no longer read. Staged image trees live in the node image cache directory the chart derives from virtualization.imageCache.hostPath, beside the trees its service fetches; `mise run image:stage-vm` stages there. Remove the key, or move its directory to imageCache.hostPath." -}}
{{- end -}}{{- if or (hasKey $runner "canaryImage") (hasKey $runner "canary") -}}
{{- fail "virtualization.runner.canaryImage and virtualization.runner.canary are no longer read: every runner runs virtualization.runner.image, rolled across owners by virtualization.runner.rollout. Remove the keys." -}}
{{- end -}}
{{- end -}}

{{/*
The move of Agents and budgets into Postgres spans three releases, and each one
reads its own values. The authority takes one of two names; and no release in
this chart performs a cutover, so acknowledging one now would mark a switch that
never happens — or, worse, a later one without the operator's timing.
*/}}
{{- define "platform.validate.agentStore" -}}
{{- $store := .Values.agentStore | default dict -}}
{{- $authority := $store.authority | toString -}}
{{- if not (has $authority (list "crd" "postgres" "contract")) -}}
{{- fail (printf "agentStore.authority must be crd, postgres or contract, got %q." $authority) -}}
{{- end -}}
{{- $contract := $store.contract | default dict -}}
{{- /* The switch release recreates both Deployments and absorbs the custom
       resources, and a production install auto-upgrades on a semver range: the
       operator times it by acknowledging it, and the render is where that is
       enforced. The acknowledgement means nothing to a release that stays on
       the custom resources, so it fails there instead of being carried
       forward into a later one. */ -}}
{{- $cutover := $store.cutover | default dict -}}
{{- if ne $authority "crd" -}}
{{- if not $cutover.acknowledged -}}
{{- if eq $authority "postgres" -}}
{{- fail "agentStore.authority=postgres is the cutover: it recreates both Deployments, absorbs the custom resources and serves a minute or two of api-server unavailability. Set agentStore.cutover.acknowledged=true to pick the time. A failed render leaves the previous release running, and nothing rolls back on its own." -}}
{{- else -}}
{{- fail "agentStore.authority=contract is the release after the cutover: the operator times it with agentStore.cutover.acknowledged=true, because it stops reading the custom resources the rollback window kept. A failed render leaves the previous release running." -}}
{{- end -}}
{{- end -}}
{{- else -}}
{{- if $cutover.acknowledged -}}
{{- fail "agentStore.cutover.acknowledged is set, but agentStore.authority is crd: the acknowledgement times a cutover this release does not perform. Unset it, or set authority=postgres." -}}
{{- end -}}
{{- end -}}
{{- if $store.frozen -}}
{{- if eq $authority "contract" -}}
{{- fail "agentStore.frozen=true is a rollback, and a contract install has no rollback: the window closed before its custom resources were deleted. Pin the switch release instead." -}}
{{- end -}}
{{- if not $cutover.acknowledged -}}
{{- fail "agentStore.frozen=true freezes a rollback in progress. Set it with agentStore.authority=postgres and agentStore.cutover.acknowledged=true, so the release renders as the switch with both components down." -}}
{{- end -}}
{{- end -}}
{{- /* The api-server grants the controller's privileges to one fixed login
       name, so a chart that let the identity be configured separately would
       render a controller that owns nothing and can read nothing. */ -}}
{{- $granted := "platform_controller" -}}
{{- $declared := list .Values.postgres.controllerUser (dig "db" "user" $granted (.Values.controller | default dict)) -}}
{{- range $declared -}}
{{- if ne . $granted -}}
{{- fail (printf "postgres.controllerUser and controller.db.user must both be %s: the api-server grants the controller's privileges to that login, so another name would render a controller with none. Got %q." $granted .) -}}
{{- end -}}
{{- end -}}
{{- $digest := $contract.backupSha256 | default "" | toString -}}
{{- $emptyArchive := $contract.emptyArchive | default false -}}
{{- if $contract.now -}}
{{- if ne $authority "contract" -}}
{{- fail "agentStore.contract.now moves the contract gate's clock, and this release's authority is not contract: set it for a rehearsal's contract release only." -}}
{{- end -}}
{{- if not ($contract.rehearsal | default false) -}}
{{- fail "agentStore.contract.now moves the contract gate's clock past the one-week rollback window, and an install must never do that: set agentStore.contract.rehearsal=true on a rehearsal cluster, where the marker it writes tells delete-crs to refuse it." -}}
{{- end -}}
{{- if not (regexMatch "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z$" ($contract.now | toString)) -}}
{{- fail (printf "agentStore.contract.now must be an RFC 3339 UTC instant such as 2026-10-25T00:00:00Z, got %q." ($contract.now | toString)) -}}
{{- end -}}
{{- end -}}
{{- if and $contract.rehearsal (ne $authority "contract") -}}
{{- fail "agentStore.contract.rehearsal marks a rehearsal's contract release, and this release's authority is not contract: remove it." -}}
{{- end -}}
{{- if eq $authority "contract" -}}
{{- if $emptyArchive -}}
{{- if $digest -}}
{{- fail "agentStore.contract.emptyArchive and agentStore.contract.backupSha256 are exclusive: an install that never absorbed a custom resource has no archive to attest." -}}
{{- end -}}
{{- else if not (regexMatch "^[0-9a-f]{64}$" $digest) -}}
{{- fail (printf "agentStore.authority=contract needs agentStore.contract.backupSha256, the digest export-snapshot printed (agentStore.contract.emptyArchive marks an install that never had custom resources). Got %q." $digest) -}}
{{- end -}}
{{- else -}}
{{- if or $digest $emptyArchive -}}
{{- fail "agentStore.contract values are set, but agentStore.authority is not contract: the digest and the empty-archive marker belong to the release that stops reading the custom resources." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The container backend and its runtime migration are gone: this release
reconciles every Agent as a machine, so one still on the container backend boots
on an empty home from its image while the data it wrote stays on a volume
nothing mounts any more, and no later release can move it. The fleet is the
cluster's to answer for, so the render asks the cluster before Helm applies
anything, which puts the refusal ahead of the api-server's migrations — the
first thing a new pod does. A pre-upgrade hook Job would run before the update
too and was not chosen: it needs a Job, an image and RBAC of its own in the agent
namespace, where `lookup` is one read.
Every authority but `contract` is read this way: the `crd` release serves the
Agents it is asked about, and a `postgres` one still serves them until the
cutover it performs has absorbed them, so an Agent left on the container backend
is caught on the way into either. `contract` reads only rows, and its custom
resources are frozen copies nothing mounts or boots.
`lookup` finds nothing in an offline render (`helm template`, a GitOps
controller's plan), so the refusal never fires there, and an install applied
that way (`helm template | kubectl apply`) never sees it: the api-server's
migrations run, and only the controller's per-Agent refusal keeps such an Agent
from booting. An upgrade through Helm refuses unless the identity running it may
list Agents in the agent namespace.
An Agent with no `spec.backend.type` is a container Agent: that is how a release
before this one wrote one, and this one's api-server stamps `vm` on every Agent
it creates.
*/}}
{{- define "platform.validate.noContainerAgents" -}}
{{- $authority := "crd" -}}
{{- with .Values.agentStore -}}{{- $authority = toString (.authority | default "crd") -}}{{- end -}}
{{- if ne $authority "contract" -}}
{{- $agents := index (lookup "agent-platform.ai/v1" "Agent" .Values.agentNamespace "" | default dict) "items" -}}
{{- $left := list -}}
{{- range $agents -}}
{{- $type := toString (dig "spec" "backend" "type" "" . | default "none") -}}
{{- if ne $type "vm" -}}
{{- $left = append $left (printf "%s/%s (backend: %s)" (dig "metadata" "namespace" "" .) (dig "metadata" "name" "" .) $type) -}}
{{- end -}}
{{- end -}}
{{- if $left -}}
{{- $named := $left -}}
{{- if gt (len $left) 10 -}}
{{- $named = append (slice $left 0 10) (printf "and %d more" (sub (len $left) 10)) -}}
{{- end -}}
{{- fail (printf "%d Agent(s) still run on the container backend: %s. This release has neither that backend nor the runtime migration that moved Agents off it, so each of them would boot as a machine on a fresh home from its image, while the volume its data is on stays where nothing mounts it, and no later release can move it. Move them to the vm backend with the release this install runs now (its runtime migration carries an Agent's home across), then run this upgrade. An Agent whose spec.backend.type is absent counts as a container Agent." (len $left) (join ", " $named)) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The Templates were renamed from `agentTemplates` with no alias. Helm keeps the
old map and reads none of it, so an install that kept the key renders no
Template it declares and no pull Secret one of them brings, while the Agents
created from those Templates still name that Secret — their machines then
fetch the image anonymously and fail. Fail at render instead, naming the key
to rename.
*/}}
{{- define "platform.validate.templatesRenamedFromAgentTemplates" -}}
{{- if hasKey .Values "agentTemplates" -}}
{{- fail "agentTemplates is no longer read: the key was renamed to harnessTemplates with no alias, so this install would render none of the Templates it declares and no pull Secret one of them brings, while the Agents created from those Templates still name it. Rename the key to harnessTemplates in every values file." -}}
{{- end -}}
{{- end -}}

{{/*
The chart-wide defaults were renamed from `controller.agent.templateDefaults`
to `controller.agent.harnessTemplateDefaults` with no alias. Helm keeps the old
map and reads none of it, so an install that kept the key renders the chart's
own defaults instead of its own: every Agent built from a harness template
silently takes the wrong disk size, mounts, env and nesting ask. Fail at render
instead, naming the key to rename.
*/}}
{{- define "platform.validate.templateDefaultsRenamed" -}}
{{- if hasKey .Values.controller.agent "templateDefaults" -}}
{{- fail "controller.agent.templateDefaults is no longer read: the key was renamed to harnessTemplateDefaults with no alias, so this install would render the chart's defaults instead of its own for every agent built from a harness template. Rename the key to harnessTemplateDefaults in every values file." -}}
{{- end -}}
{{- end -}}

{{/*
The controller decodes AGENT_BASE, AGENT_HARNESS_TEMPLATE_DEFAULTS, AGENT_VM and
GATEWAY_EGRESS with DisallowUnknownFields and exits on a key its structs do not
declare, and on a value of another kind than the field it lands in, so an
install whose values carry one renders fine and then crash-loops.
The declared keys and their kinds are chart data, controller-config-keys.json,
which the config package's own test generates from the structs, Kubernetes types
included: an `object` is a struct, an `array` and a `map` say what their items
and their free-form values are, an `int32` or an `int64` is a field the decoder
reads as an int of that width and so refuses a fraction, or a number its field
cannot hold, and a `string|number` kind is a type that reads its own JSON and
takes either.
AGENT_VM is the chart's own dict, so this checks the dict itself — the one the
Deployment renders, via `platform.controller.agentVM` — rather than the values
that are meant to reach it: everything an install sets a field from is checked
with it. Its paths are named as the values would be, apart from the pull
Secrets, which are checked first under their own name.
*/}}
{{- define "platform.validate.controllerConfigKeys" -}}
{{- $keys := .Files.Get "controller-config-keys.json" | fromJson -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" .Values.controller.agent.base "keys" $keys.AGENT_BASE "path" "controller.agent.base" "env" "AGENT_BASE") -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" .Values.controller.agent.harnessTemplateDefaults "keys" $keys.AGENT_HARNESS_TEMPLATE_DEFAULTS "path" "controller.agent.harnessTemplateDefaults" "env" "AGENT_HARNESS_TEMPLATE_DEFAULTS") -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" .Values.controller.gatewayEgress "keys" $keys.GATEWAY_EGRESS "path" "controller.gatewayEgress" "env" "GATEWAY_EGRESS") -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" .Values.imagePullSecrets "keys" $keys.AGENT_VM.fields.runner.fields.imagePullSecrets "path" "imagePullSecrets" "env" "AGENT_VM") -}}
{{- $vm := include "platform.controller.agentVM" . | fromJson -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" $vm.runner "keys" $keys.AGENT_VM.fields.runner "path" "virtualization.runner" "env" "AGENT_VM") -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" $vm.gateway "keys" $keys.AGENT_VM.fields.gateway "path" "virtualization.gateway" "env" "AGENT_VM") -}}
{{- end -}}

{{/*
One value against what its key declares: its kind, then its own keys or items.
A key no struct names fails the render — whether it is a key the controller ever
read or a typo — and so does a value of the wrong kind, which its decoder
refuses. A null is neither: Helm drops it and the decoder takes it.
*/}}
{{- define "platform.validate.controllerConfigKeysIn" -}}
{{- $path := .path -}}
{{- $env := .env -}}
{{- $keys := .keys -}}
{{- $kind := include "platform.validate.jsonKind" .value -}}
{{- if ne $kind "null" -}}
{{- if kindIs "string" $keys -}}
{{- $value := .value -}}
{{- $fits := false -}}
{{- range $want := splitList "|" $keys -}}
{{- if or (eq $want "any") (eq $want $kind)
      (and (eq $want "number") (has $kind (list "integer" "fractional")))
      (and (has $want (list "int8" "int16" "int32" "int64" "uint8" "uint16" "uint32" "uint64"))
           (eq $kind "integer")
           (eq (include "platform.validate.integerFits" (dict "kind" $want "value" $value)) "true")) -}}
{{- $fits = true -}}
{{- end -}}
{{- end -}}
{{- if not $fits -}}
{{- $width := "" -}}
{{- if eq $kind "integer" -}}
{{- range $want := splitList "|" $keys -}}
{{- if has $want (list "int8" "int16" "int32" "int64" "uint8" "uint16" "uint32" "uint64") -}}{{- $width = $want -}}{{- end -}}
{{- end -}}
{{- end -}}
{{- if $width -}}
{{- $shown := ternary (printf "%.0f" $value) (printf "%v" $value) (eq (kindOf $value) "float64") -}}
{{- fail (printf "%s must fit in %s, got %s: the controller decodes %s strictly and exits on a value the field cannot hold, so this install would crash-loop." $path $width $shown $env) -}}
{{- else -}}
{{- fail (printf "%s must be %s, got %s: the controller decodes %s strictly and exits on a value that is not the kind its field declares, so this install would crash-loop." $path (include "platform.validate.kindWords" $keys) (include "platform.validate.kindWords" $kind) $env) -}}
{{- end -}}
{{- end -}}
{{- else -}}
{{- $wanted := ternary "array" "object" (eq $keys.kind "array") -}}
{{- if ne $kind $wanted -}}
{{- fail (printf "%s must be %s, got %s: the controller decodes %s strictly and exits on a value that is not the kind its field declares, so this install would crash-loop." $path (include "platform.validate.kindWords" $wanted) (include "platform.validate.kindWords" $kind) $env) -}}
{{- end -}}
{{- if eq $keys.kind "array" -}}
{{- range $i, $item := .value -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" $item "keys" $keys.items "path" (printf "%s[%d]" $path $i) "env" $env) -}}
{{- end -}}
{{- else if eq $keys.kind "map" -}}
{{- range $key, $item := .value -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" $item "keys" $keys.values "path" (printf "%s.%s" $path $key) "env" $env) -}}
{{- end -}}
{{- else -}}
{{- $fields := $keys.fields | default dict -}}
{{- range $key, $item := .value -}}
{{- if hasKey $fields $key -}}
{{- include "platform.validate.controllerConfigKeysIn" (dict "value" $item "keys" (index $fields $key) "path" (printf "%s.%s" $path $key) "env" $env) -}}
{{- else if and (eq $env "AGENT_BASE") (has $key (list "accessMode" "affinity" "containerSecurityContext" "extraAnnotations" "extraLabels" "idleTimeout" "iptablesInit" "nodeSelector" "npGateInit" "podSecurityContext" "priorityClassName" "probes" "runtimeClassName" "storageClass" "terminationGracePeriod" "tolerations" "topologySpreadConstraints")) -}}
{{- fail (printf "%s.%s is not a key the controller reads: it configured the agent pod, which went with the container backend, and the controller exits on a key its config does not declare — so this install would crash-loop. Delete it." $path $key) -}}
{{- else -}}
{{- fail (printf "%s.%s is not a key the controller reads: it decodes %s strictly and exits on an unknown field, so this install would crash-loop. Delete it, or fix the spelling." $path $key $env) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The kind of a value, in the vocabulary of the generated key list. Helm reads the
digits of a values file as an int64 or as a float64, so a float with nothing
behind its point is a whole number too: a values file's `2` and a JSON
document's `2.0` are the same number to the decoder, while a fraction is one it
refuses in an int field. A null — a YAML `~` or `null`, or a `--set key=null` —
is its own.
*/}}
{{- define "platform.validate.jsonKind" -}}
{{- $kind := kindOf . -}}
{{- if eq $kind "string" -}}string
{{- else if eq $kind "bool" -}}boolean
{{- else if eq $kind "map" -}}object
{{- else if eq $kind "slice" -}}array
{{- else if has $kind (list "int8" "int16" "int32" "int64" "int" "uint8" "uint16" "uint32" "uint64" "uint") -}}integer
{{- else if has $kind (list "float32" "float64") -}}{{ ternary "integer" "fractional" (eq (floor .) .) }}
{{- else -}}null
{{- end -}}
{{- end -}}

{{/*
A kind, and a `string|number` pair of them, as the sentence that names it.
*/}}
{{- define "platform.validate.kindWords" -}}
{{- $names := dict "string" "a string" "number" "a number" "integer" "a whole number" "fractional" "a fractional number" "boolean" "a boolean" "object" "a map" "array" "a list" "map" "a map" "any" "any value" -}}
{{- range $width := list "int8" "int16" "int32" "int64" "uint8" "uint16" "uint32" "uint64" -}}
{{- $_ := set $names $width "a whole number" -}}
{{- end -}}
{{- $words := list -}}
{{- range $kind := splitList "|" . -}}
{{- $words = append $words (index $names $kind) -}}
{{- end -}}
{{- join " or " $words -}}
{{- end -}}

{{/*
The api-server's role reaches Secrets across the namespace agents run in, which
is how the release namespace's own Secrets — the bundled stores' passwords —
stay out of its reach: RBAC cannot tell the two apart when they are one
namespace.
*/}}
{{- define "platform.validate.agentNamespaceIsItsOwn" -}}
{{- $agent := .Values.agentNamespace | default "" | toString -}}
{{- if not $agent -}}
{{- fail "agentNamespace is required: it names the namespace agents run in, and it must differ from the release namespace." -}}
{{- end -}}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]*[a-z0-9])?$" $agent) -}}
{{- fail (printf "agentNamespace must be a namespace name of lowercase letters, digits and dashes, got %q." $agent) -}}
{{- end -}}
{{- if eq $agent .Release.Namespace -}}
{{- fail (printf "agentNamespace must differ from the release namespace, but both are %q. The api-server's role reaches Secrets across the namespace agents run in, and the release namespace holds the stores' passwords." $agent) -}}
{{- end -}}
{{- end -}}

{{/*
The telemetry backend's stores authenticate with their own users, and the
subchart ships a password for each. Those are its examples, not secrets: an
install that kept one would reach its stores with a credential in the chart's
public source, so the render refuses it by name instead. A password the chart
writes into a URI or into JSON is held to what that form carries.
*/}}
{{- define "platform.validate.clickstackPasswords" -}}
{{- if .Values.clickstack.enabled -}}
{{- /* The subchart overlays the legacy `hyperdx` key onto its own values before
       any parent template runs, so everything below sees what that key set. */ -}}
{{- $secrets := dig "clickstack" "secrets" dict .Values.clickstack -}}
{{- $examples := list "" "hyperdx" "otelcollectorpass" "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" -}}
{{- $open := print "{" "{" -}}
{{- $unset := list -}}
{{- range $key := list "MONGODB_PASSWORD" "CLICKHOUSE_PASSWORD" "CLICKHOUSE_APP_PASSWORD" "HYPERDX_API_KEY" -}}
{{- $value := toString (get $secrets $key | default "") -}}
{{- if or (has $value $examples) (eq (trim $value) "") (contains $open $value) -}}
{{- $unset = append $unset $key -}}
{{- end -}}
{{- end -}}
{{- if $unset -}}
{{- fail (printf "clickstack.enabled needs a password of its own for %s. Set clickstack.clickstack.secrets.MONGODB_PASSWORD, CLICKHOUSE_PASSWORD, CLICKHOUSE_APP_PASSWORD and HYPERDX_API_KEY from your own secret values: the subchart's are public examples, and a password the chart renders itself must be written as it is." (join ", " $unset)) -}}
{{- end -}}
{{- $mongo := toString (get $secrets "MONGODB_PASSWORD" | default "") -}}
{{- if regexMatch "\\s" $mongo -}}
{{- fail "clickstack.clickstack.secrets.MONGODB_PASSWORD must not contain whitespace: the chart writes it into the Mongo URI. Use a password of letters, digits and symbols." -}}
{{- end -}}
{{- $app := toString (get $secrets "CLICKHOUSE_APP_PASSWORD" | default "") -}}
{{- if or (contains "\"" $app) (contains "\\" $app) (regexMatch "[\\x00-\\x1f]" $app) -}}
{{- fail "clickstack.clickstack.secrets.CLICKHOUSE_APP_PASSWORD must not contain a double quote, a backslash or a control character: the chart writes it into the app's JSON connections." -}}
{{- end -}}
{{- $deployment := dig "clickstack" "deployment" dict .Values.clickstack -}}
{{- if not (dig "useExistingConfigSecret" false $deployment) -}}
{{- fail "clickstack.clickstack.deployment.useExistingConfigSecret must stay true: the app's connections carry its store password, so the chart renders them into clickstack-secret rather than the Deployment's environment. A values file that pins the subchart's defaults would put them back there." -}}
{{- end -}}
{{- $config := dig "clickstack" "config" dict .Values.clickstack -}}
{{- if ne (toString (get $config "MONGO_URI" | default "")) "" -}}
{{- fail "clickstack.clickstack.config.MONGO_URI must stay empty: a ConfigMap is not a Secret, and the URI carries the Mongo password. Set clickstack.clickstack.secrets.MONGO_URI instead, for a store the chart does not run." -}}
{{- end -}}
{{- $settings := dig "settings" dict (dig "cluster" "spec" dict .Values.clickstack.clickhouse) -}}
{{- range $name, $user := dig "users" dict (dig "extraUsersConfig" dict $settings) -}}
{{- if hasKey $user "password" -}}
{{- fail (printf "clickstack.clickhouse.cluster.spec.settings.extraUsersConfig.users.%s.password must stay unset: the ClickHouseCluster is a custom resource, not a Secret. The chart renders a password_sha256_hex there from clickstack.clickstack.secrets." $name) -}}
{{- end -}}
{{- end -}}
{{- if not (dig "defaultUserPassword" "secret" "" $settings) -}}
{{- fail "clickstack.clickhouse.cluster.spec.settings.defaultUserPassword must name a Secret: the chart renders one, and the all-grants default user must not run without a stored password." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Whether a whole value fits the int its field declares. Helm holds an integer as
an int64 and a values file's `2` as a float64, so the rare value is measured
with the operator that keeps it inside the field: a float at 2^63 renders as
2^63, one past an int64's last value, and so is out — the bound is the float64
nearest the field's own limit, not the limit itself.
*/}}
{{- define "platform.validate.integerFits" -}}
{{- $kind := .kind -}}
{{- $value := .value -}}
{{- $int := kindOf $value -}}
{{- if has $int (list "int8" "int16" "int32" "int64" "int" "uint8" "uint16" "uint32" "uint64" "uint") -}}
{{- $v := int64 $value -}}
{{- if eq $kind "int64" -}}true
{{- else if eq $kind "uint64" -}}{{ ge $v 0 }}
{{- else -}}
{{- $bounds := index (dict "int8" (list -128 127) "int16" (list -32768 32767) "int32" (list -2147483648 2147483647) "uint8" (list 0 255) "uint16" (list 0 65535) "uint32" (list 0 4294967295)) $kind -}}
{{- and (ge $v (int64 (index $bounds 0))) (le $v (int64 (index $bounds 1))) -}}
{{- end -}}
{{- else -}}
{{- $v := float64 $value -}}
{{- $bounds := index (dict "int8" (list -128.0 127.0) "int16" (list -32768.0 32767.0) "int32" (list -2147483648.0 2147483647.0) "uint8" (list 0.0 255.0) "uint16" (list 0.0 65535.0) "uint32" (list 0.0 4294967295.0) "int64" (list -9.223372036854775808e18 9.223372036854775808e18) "uint64" (list 0.0 1.8446744073709552e19)) $kind -}}
{{- $upper := ternary (lt $v (index $bounds 1)) (le $v (index $bounds 1)) (has $kind (list "int64" "uint64")) -}}
{{- and (eq (floor $v) $v) (ge $v (index $bounds 0)) $upper -}}
{{- end -}}
{{- end -}}
