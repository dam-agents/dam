package config

import (
	"encoding/json"
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
)

type Duration time.Duration

func (d Duration) AsDuration() time.Duration { return time.Duration(d) }

func (d *Duration) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return fmt.Errorf("Duration: expected duration string, got %s", data)
	}
	parsed, err := time.ParseDuration(s)
	if err != nil {
		return fmt.Errorf("Duration: %w", err)
	}
	*d = Duration(parsed)
	return nil
}

func (d Duration) MarshalJSON() ([]byte, error) {
	return json.Marshal(time.Duration(d).String())
}

type AgentBase struct {
	ImagePullSecrets []string `json:"imagePullSecrets,omitempty"`

	VMIdleTimeout Duration `json:"vmIdleTimeout,omitempty"`
}

type VMConfig struct {
	Runner  VMRunnerSpec `json:"runner,omitempty"`
	Gateway VMGateway    `json:"gateway,omitempty"`
}

// UNIT_BOUNDARY_DESCRIPTION: whether vm Agents egress through one gateway pod per owner instead of a gateway pod each. Off by default, so an install switches to it on purpose and can switch back.
type VMGateway struct {
	PerOwner bool `json:"perOwner,omitempty"`
}

type VMRunnerSpec struct {
	Image                string                        `json:"image,omitempty"`
	ImagePullPolicy      string                        `json:"imagePullPolicy,omitempty"`
	ImagePullSecrets     []corev1.LocalObjectReference `json:"imagePullSecrets,omitempty"`
	ServiceAccountName   string                        `json:"serviceAccountName,omitempty"`
	Storage              string                        `json:"storage,omitempty"`
	StorageClass         string                        `json:"storageClass,omitempty"`
	Devices              map[string]string             `json:"devices,omitempty"`
	ReserveMiB           int                           `json:"reserveMiB,omitempty"`
	HeadroomMiB          int                           `json:"headroomMiB,omitempty"`
	BootMiB              int                           `json:"bootMiB,omitempty"`
	MachineCPUs          int                           `json:"machineCPUs,omitempty"`
	NestedVirtualization bool                          `json:"nestedVirtualization,omitempty"`
	ImageCacheHostPath   string                        `json:"imageCacheHostPath,omitempty"`
	ImageCacheBudget     string                        `json:"imageCacheBudget,omitempty"`
	NodeSelector         map[string]string             `json:"nodeSelector,omitempty"`
	Tolerations          []corev1.Toleration           `json:"tolerations,omitempty"`
	Affinity             *corev1.Affinity              `json:"affinity,omitempty"`
	Resources            *corev1.ResourceRequirements  `json:"resources,omitempty"`
	Rollout              VMRunnerRollout               `json:"rollout,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: how long after the owner's last agent activity, with every one of their machines stopped, their runner is scaled to zero. A runner with no machine running holds a pod slot and a node's requests for nothing, so past this the pod goes and its claim, credentials and Service stay; the next start scales it up. `0` turns it off.
	IdleScaleDown Duration `json:"idleScaleDown,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: set, every vm machine runs on one runner outside the cluster, reached at this address, instead of on per-owner runner pods. It is for a local cluster on a laptop, whose hypervisor the runner uses directly rather than nesting one inside the cluster's VM; the chart renders that runner's token and certificate, and the install starts it.
	HostAddress string `json:"hostAddress,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: the port that runner answers on. One Mac runs one runner per Platform install, so each install's controller reaches its own; zero keeps the runner pod's Service port, which is what an install without a host runner runs nothing else.
	HostPort int `json:"hostPort,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: the node directory a stager DaemonSet copies each runner release into. A runner pod keeps the image it was created with, and its loader takes a new release from here without restarting the machines. Required for runner pods.
	ReleaseHostPath string `json:"releaseHostPath,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: the digests of the release manifest a runner's loader checks a staged release against before it runs any of it, one per architecture the image is published for. The chart pins them from the same image as `image`; an install rendered from git names none, and its releases run unverified.
	ReleaseDigest []string `json:"releaseDigest,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: how smolvm checks every VMM's syscalls against its allowlist: `audit` logs a call outside it, `enforce` kills the VMM, `off` installs no filter. Empty means `enforce`.
	Seccomp string `json:"seccomp,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: the PriorityClass every runner pod runs under, rendered by the chart above the pods of agents and above the platform's own control plane, which the chart leaves at no class. A node under memory pressure evicts, and a full node preempts, the lowest priority first, and a runner going down takes every machine of its owner with it — a whole owner's agents for one pod — where one agent's machine going down costs one agent. Empty leaves runner pods at the cluster default.
	PriorityClassName string `json:"priorityClassName,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: the memory a machine is given where the controller cannot take half its owner's pool — on the host runner, which admits against a share of the Mac's memory the controller never learns, and on a runner pod whose pool cannot be read. It is the install's, not the Agent's: no agent has a size of its own. Zero keeps the chart's default.
	MachineMemoryMiB int `json:"machineMemoryMiB,omitempty"`
}

type VMRunnerClusterDNS struct {
	Namespace string            `json:"namespace,omitempty"`
	PodLabels map[string]string `json:"podLabels,omitempty"`
	Ports     []int32           `json:"ports,omitempty"`
}

// UNIT_BOUNDARY_DESCRIPTION: where a gateway may go inside the network, beyond the public internet and the platform's own pods. ExtraCIDRs are private ranges an install opens for its own enterprise services; the cloud metadata endpoints stay closed inside them. ClusterDNS selects the cluster DNS pods the gateway resolves upstream names through. Peers are in-cluster pods an install opens to every gateway, such as a self-hosted model server, selected by namespace and non-empty pod labels, on their own TCP ports; Mesh marks a peer in the ambient mesh, which also opens HBONE 15008, and over HBONE ztunnel carries any inner port, so the port list binds only peers outside the mesh.
type GatewayEgress struct {
	ExtraCIDRs []string            `json:"extraCidrs,omitempty"`
	ClusterDNS VMRunnerClusterDNS  `json:"clusterDns,omitempty"`
	Peers      []GatewayEgressPeer `json:"peers,omitempty"`
}

type GatewayEgressPeer struct {
	Namespace string            `json:"namespace"`
	PodLabels map[string]string `json:"podLabels,omitempty"`
	Ports     []int32           `json:"ports"`
	Mesh      bool              `json:"mesh,omitempty"`
}

type VMRunnerRollout struct {
	// UNIT_BOUNDARY_DESCRIPTION: how many runners may be mid-roll or mid-hand-off at once: a count, or, when MaxConcurrentPercent is set, that share of the runners the install has. A count alone cannot express a width that keeps up: one runner at a time takes an install of a thousand owners days to roll.
	MaxConcurrent int `json:"maxConcurrent,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: the roll's width as a share of the runners the install has, 1 to 100, rounded up to at least one runner. Zero leaves the width to MaxConcurrent.
	MaxConcurrentPercent int `json:"maxConcurrentPercent,omitempty"`
	// UNIT_BOUNDARY_DESCRIPTION: how long a roll may hold its place in the width while its new pod never becomes ready. A pod that does not start is a broken release, so the roll keeps its place and halts the fleet for a while — but not for good while another runner is ready on the same pod: past this the place is released, the runner keeps its stalled mark, and the next runner may roll, so one owner's stall cannot freeze every owner's upgrade. With no ready runner on the new pod the hold has no bound.
	StalledTimeout Duration `json:"stalledTimeout,omitempty"`
	SettleTimeout  Duration `json:"settleTimeout,omitempty"`
	IdleWait       Duration `json:"idleWait,omitempty"`
}

type HarnessTemplateDefaults struct {
	StorageSize string                       `json:"storageSize,omitempty"`
	Resources   *corev1.ResourceRequirements `json:"resources,omitempty"`

	Mounts []Mount  `json:"mounts,omitempty"`
	Env    []EnvVar `json:"env,omitempty"`

	NestedVirtualization bool `json:"nestedVirtualization,omitempty"`
}

type Mount struct {
	Path    string `json:"path"`
	Persist bool   `json:"persist,omitempty"`
	Size    string `json:"size,omitempty"`
}

type EnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value,omitempty"`
}
