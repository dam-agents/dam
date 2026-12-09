# Sourced by the cluster:* and e2e:* tasks: the one place that names the
# cluster they act on, and the install on it. It resolves two axes, once:
#
#   target  which cluster: `environment:<name>` (--environment, or the
#           CLUSTER_ENVIRONMENT variable a nested `mise run` hands down), `host`
#           (this machine, IS_SANDBOX), or `lima` (the LIMA_INSTANCE VM).
#           CLUSTER_TARGET says which.
#   install which install on it: --name, else DAM_INSTALL, else a linked
#           worktree's branch slug. A cluster that holds one install never takes
#           a name: the repo's own checkout, a sandbox host, and an Environment
#           (which holds one install by product design).
#
# The `Where and which` section of the cluster-ops skill carries the tables.
. "$(dirname "${BASH_SOURCE[0]}")/root.sh"

# A task that declares the flag in #USAGE gets it from mise. One that parses
# no arguments of its own takes it first, before what it passes on: sourced
# with no arguments, this file shifts the task's own.

# --- target ---------------------------------------------------------------
GIVEN_ENVIRONMENT=""
if [ -n "${usage_environment:-}" ]; then
  GIVEN_ENVIRONMENT="$usage_environment"
fi
case "${1:-}" in
  --environment) GIVEN_ENVIRONMENT="${2:?--environment needs a name}"; shift 2 ;;
  --environment=*) GIVEN_ENVIRONMENT="${1#--environment=}"; shift ;;
esac
if [ -n "$GIVEN_ENVIRONMENT" ]; then
  export CLUSTER_ENVIRONMENT="$GIVEN_ENVIRONMENT"
  # An e2e task given the flag marks the Environment as the lane's, and the
  # tasks it runs inherit the mark with the variable.
  [ -z "${E2E_LANE:-}" ] || export E2E_ENVIRONMENT="$GIVEN_ENVIRONMENT"
fi
unset GIVEN_ENVIRONMENT

# The e2e lane pins its own VM and the default install; an Environment outranks
# both below. A CLUSTER_ENVIRONMENT left in the shell would install the lane's
# values into a business Environment and run the suite there, so the lane goes
# into an Environment only when an e2e task was given --environment.
if [ -n "${E2E_LANE:-}" ] && [ -n "${CLUSTER_ENVIRONMENT:-}" ] && [ "${E2E_ENVIRONMENT:-}" != "$CLUSTER_ENVIRONMENT" ]; then
  echo "FATAL: the e2e lane runs in an Environment only when its task is given --environment, and CLUSTER_ENVIRONMENT=$CLUSTER_ENVIRONMENT is set. Unset it, or pass --environment $CLUSTER_ENVIRONMENT." >&2
  exit 1
fi

export LIMA_INSTANCE="${LIMA_INSTANCE:-platform-k3s}"
if [ -n "${CLUSTER_ENVIRONMENT:-}" ]; then
  export CLUSTER_TARGET=environment
elif [ -n "${IS_SANDBOX:-}" ]; then
  export CLUSTER_TARGET=host
  export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
else
  export CLUSTER_TARGET=lima
  export KUBECONFIG="${LIMA_HOME:-$HOME/.lima}/$LIMA_INSTANCE/copied-from-guest/kubeconfig.yaml"
fi
export CLUSTER_TARGET

# --- install --------------------------------------------------------------
# What the flags and variables said, before the target decides whether a name
# applies at all.
CLUSTER_INSTALL_GIVEN=""
CLUSTER_INSTALL_ORIGIN=""
if [ -n "${usage_name:-}" ]; then
  CLUSTER_INSTALL_GIVEN="$usage_name"
  CLUSTER_INSTALL_ORIGIN="--name"
fi
case "${1:-}" in
  --name) CLUSTER_INSTALL_GIVEN="${2:?--name needs a name}"; CLUSTER_INSTALL_ORIGIN="--name"; shift 2 ;;
  --name=*) CLUSTER_INSTALL_GIVEN="${1#--name=}"; CLUSTER_INSTALL_ORIGIN="--name"; shift ;;
esac
if [ -z "$CLUSTER_INSTALL_GIVEN" ] && [ -n "${DAM_INSTALL:-}" ]; then
  CLUSTER_INSTALL_GIVEN="$DAM_INSTALL"
  CLUSTER_INSTALL_ORIGIN="DAM_INSTALL"
fi
# `default` is how a worktree or a pinned lane says the default install by name,
# which is the empty name; the target rules below read it as `default`.

# worktree_install_name: the name a linked worktree's branch gives its install.
# One worktree holds one install, so two agents in two worktrees never land on
# one by surprise, and the repo's own checkout keeps the default install, which
# keeps main's names and port (no migration for a single-checkout developer).
# The default is the empty name, not `default`: release, namespace and URLs stay
# what they were.
cluster_worktree_install_name() {
  local dir common branch
  dir="$(git -C "$MISE_CONFIG_ROOT" rev-parse --path-format=absolute --git-dir 2>/dev/null)" || return 0
  common="$(git -C "$MISE_CONFIG_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 0
  # The repo's own checkout owns `default`; a linked worktree never does, so two
  # agents in two worktrees never land on one install by surprise.
  [ "$dir" != "$common" ] || return 0
  branch="$(git -C "$MISE_CONFIG_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null)"
  [ "$branch" != HEAD ] || branch="$(basename "$MISE_CONFIG_ROOT")"
  # A DNS label, short enough for every name the chart and the controller build
  # from the release: `<release>-extauthz-agent-<16 hex>` is the longest, and
  # Kubernetes caps a name at 63, so the release (9 + name) may take 32.
  # `default` here is the reserved name of the shared install, never a worktree's;
  # a branch named `…-agents` is refused by the checks below, not mapped.
  local slug
  slug="$(printf '%s' "$branch" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//' | cut -c1-20 | sed 's/-$//')"
  case "$slug" in
    ''|default) slug="wt-$(basename "$MISE_CONFIG_ROOT" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//' | cut -c1-16 | sed 's/-$//')" ;;
  esac
  printf '%s' "$slug"
}

case "$CLUSTER_TARGET" in
  environment)
    # An Environment is one agent's cluster and holds one install: its endpoints
    # name one address set, so a second install there would have nowhere to
    # publish. A branch slug never reaches it, and a name is refused rather than
    # dropped, since a caller that passed one meant another install.
    if [ -n "$CLUSTER_INSTALL_GIVEN" ] && [ "$CLUSTER_INSTALL_GIVEN" != default ]; then
      echo "FATAL: an Environment holds one install, so '$CLUSTER_INSTALL_GIVEN' ($CLUSTER_INSTALL_ORIGIN) does not apply: 'cluster:install -- --environment $CLUSTER_ENVIRONMENT' always installs the default install there. Drop the name." >&2
      exit 1
    fi
    CLUSTER_INSTALL=""
    CLUSTER_INSTALL_ORIGIN=""
    ;;
  host)
    # A sandbox host is this agent's own machine, and its k3s goes with it.
    if [ -n "$CLUSTER_INSTALL_GIVEN" ] && [ "$CLUSTER_INSTALL_GIVEN" != default ]; then
      echo "FATAL: a sandbox host's cluster is this agent's own and holds one install, so '$CLUSTER_INSTALL_GIVEN' ($CLUSTER_INSTALL_ORIGIN) does not apply here." >&2
      exit 1
    fi
    CLUSTER_INSTALL=""
    CLUSTER_INSTALL_ORIGIN="sandbox"
    ;;
  *)
    if [ -n "$CLUSTER_INSTALL_GIVEN" ]; then
      CLUSTER_INSTALL="$CLUSTER_INSTALL_GIVEN"
    else
      CLUSTER_INSTALL="$(cluster_worktree_install_name)"
      if [ -n "$CLUSTER_INSTALL" ]; then CLUSTER_INSTALL_ORIGIN="branch"; else CLUSTER_INSTALL_ORIGIN="repository checkout"; fi
    fi
    ;;
esac
[ "$CLUSTER_INSTALL" != default ] || CLUSTER_INSTALL=""
export CLUSTER_INSTALL CLUSTER_INSTALL_ORIGIN
if [ -n "$CLUSTER_INSTALL" ]; then
  case "$CLUSTER_INSTALL" in
    [a-z0-9]*) ;;
    *) echo "FATAL: install name '$CLUSTER_INSTALL' must start with a lowercase letter or digit" >&2; exit 1 ;;
  esac
  case "$CLUSTER_INSTALL" in
    *[!a-z0-9-]*) echo "FATAL: install name '$CLUSTER_INSTALL' may hold only lowercase letters, digits and dashes" >&2; exit 1 ;;
  esac
  # 20, so every name the chart and the controller build from the release stays
  # under Kubernetes' 63: `<release>-extauthz-agent-<16 hex>` is the longest.
  if [ ${#CLUSTER_INSTALL} -gt 20 ]; then
    echo "FATAL: install name '$CLUSTER_INSTALL' is ${#CLUSTER_INSTALL} characters; at most 20, or the per-agent names the controller builds from the release outgrow Kubernetes' 63" >&2
    exit 1
  fi
  # An install's namespace `platform-<name>` must not be another install's agent
  # namespace `platform-<name>-agents`, or a later uninstall takes that one with
  # it: `agents` claims the default install's, `foo-agents` claims install foo's.
  case "$CLUSTER_INSTALL" in
    agents|*-agents)
      echo "FATAL: install name '$CLUSTER_INSTALL' would claim a namespace another install's agents live in (platform-<name>-agents); pass --name with another name." >&2
      exit 1
      ;;
  esac
fi
# Everything the install's objects are named after. The chart's own values page
# repeats this for a production install; a local one gets it from these.
export CLUSTER_RELEASE="platform${CLUSTER_INSTALL:+-$CLUSTER_INSTALL}"
export CLUSTER_NAMESPACE="${CLUSTER_INSTALL:+platform-}${CLUSTER_INSTALL:-default}"
export CLUSTER_AGENT_NAMESPACE="platform${CLUSTER_INSTALL:+-$CLUSTER_INSTALL}-agents"
# traefik_entrypoint_name <install name, empty for the default one>: the
# entrypoint this install's Ingress attaches to in the cluster's one Traefik
# config. Every install serves the same host names (`localhost`,
# `keycloak.localhost`, …) on a port of its own, so the entrypoint is what tells
# them apart, and the default install keeps the name it had before there were
# several. Traefik's chart makes the entrypoint the Service's and the container's
# port name, and Kubernetes stops a port name at 15 characters: `platform-<name>`
# is longer for a named install, so the chart truncated it, and two installs whose
# names share a prefix shared one port name (`spec.ports[N].name: Duplicate
# value`), which failed the chart for every install on the cluster. A named
# install's is therefore `p-<the name's first 6>-<5 hex of the name>`: inside the
# limit, and equal only for two names that agree on both.
traefik_entrypoint_name() {
  local crc
  [ -n "${1:-}" ] || { printf 'platform'; return 0; }
  crc="$(printf '%s' "$1" | cksum | cut -d' ' -f1)"
  printf 'p-%s-%s' "${1:0:6}" "$(printf '%08x' "$crc" | cut -c4-8)"
}

CLUSTER_ENTRYPOINT="$(traefik_entrypoint_name "${CLUSTER_INSTALL:-}")"
export CLUSTER_ENTRYPOINT
# What that entrypoint was called before it had to fit 15 characters: an install
# made then holds its port under that name, which the merge below rewrites.
export CLUSTER_ENTRYPOINT_LEGACY="platform${CLUSTER_INSTALL:+-$CLUSTER_INSTALL}"
# A named install's port comes from this range, which one Lima port-forward rule
# carries from the VM to this host's loopback (`etc/lima/k3s.yaml`).
export CLUSTER_PORT_MIN=4400 CLUSTER_PORT_MAX=4499

# traefik_values_port <values> <install name>: the port that install's entrypoint
# listens on in the cluster's Traefik values, under its short name or the one it
# had before. Empty when neither names one.
traefik_values_port() {
  ENTRY="$(traefik_entrypoint_name "$2")" LEGACY="platform${2:+-$2}" \
    yq -r '.ports[env(ENTRY)].exposedPort // .ports[env(LEGACY)].exposedPort // ""' <<<"$1" 2>/dev/null
}

# traefik_values_timeout <values> <install name>: the readTimeout that install's
# entrypoint records, under either name, or empty when it records none.
traefik_values_timeout() {
  ENTRY="$(traefik_entrypoint_name "$2")" LEGACY="platform${2:+-$2}" \
    yq -r '.ports[env(ENTRY)].transport.respondingTimeouts.readTimeout // .ports[env(LEGACY)].transport.respondingTimeouts.readTimeout // ""' <<<"$1" 2>/dev/null
}

# traefik_values_set <values> <install name> <port> [insecure]: those values with
# that install's entrypoint on that port, and no entry left under the name it had
# before, so an install made under the old scheme is rewritten rather than listed
# twice — twice would claim two ports and make two Service ports of one name.
# The entrypoint also turns off Traefik's readTimeout, which defaults to 60 s for
# a whole request including its body: `dam import` through that entrypoint would
# otherwise be cut off mid-body.
traefik_values_set() {
  local out
  out="$(ENTRY="$(traefik_entrypoint_name "$2")" LEGACY="platform${2:+-$2}" PORT="$3" yq -r '
    .ports = (((.ports // {}) | del(.[env(LEGACY)])) | .[env(ENTRY)] = {
      "port": (env(PORT) | tonumber),
      "expose": {"default": true},
      "exposedPort": (env(PORT) | tonumber),
      "protocol": "TCP",
      "transport": {"respondingTimeouts": {"readTimeout": "0s"}}
    })' <<<"$1")" || return 1
  [ "${4:-}" = insecure ] || { printf '%s' "$out"; return 0; }
  ENTRY="$(traefik_entrypoint_name "$2")" \
    yq -r '.ports[env(ENTRY)].forwardedHeaders = {"insecure": true}' <<<"$out"
}

# cluster_install_port [install name]: the port that install's entrypoint listens
# on, read from the cluster's Traefik config — the only record of it, and the
# reason two worktrees never take one port. This install when no name is given,
# and empty when the install is not there.
cluster_install_port() {
  traefik_values_port \
    "$(kubectl -n kube-system get helmchartconfig traefik -o jsonpath='{.spec.valuesContent}' 2>/dev/null)" \
    "${1-$CLUSTER_INSTALL}"
}

# install_url: where this install answers from this host. Empty when it is not
# installed, and empty is a success: the caller prints nothing for it.
install_url() {
  local p
  p="$(cluster_install_port)" || return 0
  [ -n "$p" ] || return 0
  printf 'http://localhost:%s' "$p"
}

# traefik_entrypoint_port [fixed-port] [insecure]: adds this install's entrypoint
# to the cluster's one Traefik chart config and prints the port it took. The
# config is shared, so the write is a compare-and-swap on the object's
# resourceVersion: two installs starting at once take two ports, and neither
# drops the other's entrypoint. A fixed port is the default install's (and an
# Environment's); a named install takes the first port of the range no entrypoint
# names yet, and keeps it on the next run. An install whose port is recorded
# under the name its entrypoint had before the 15-character limit is migrated:
# the write drops that entry, so the config never holds both. An install recorded
# before its entrypoint turned Traefik's readTimeout off is rewritten once, so a
# cluster made earlier gets the timeout without being torn down.
traefik_entrypoint_port() {
  local fixed="${1:-}" insecure="${2:-}" values json port used p i
  for i in $(seq 1 20); do
    # A failed read is retried, never taken for a missing config: a write from it
    # would drop every other install's port, and the provision's own values.
    json="$(kubectl -n kube-system get helmchartconfig traefik --ignore-not-found -o json 2>/dev/null)" || { sleep 1; continue; }
    values=""
    [ -z "$json" ] || values="$(printf '%s' "$json" | jq -r '.spec.valuesContent // ""')"
    port="$(traefik_values_port "$values" "$CLUSTER_INSTALL")"
    if [ -n "$port" ]; then
      # This install's already. A fixed port that agrees with the record needs no
      # write; one that differs is the caller moving the install (a changed
      # `port` value, an Environment's backchannel port) and wins, below. A record
      # made before the entrypoint carried its timeout is written again, once.
      if { [ -z "$fixed" ] || [ "$fixed" = "$port" ]; } &&
        [ "$(traefik_values_timeout "$values" "$CLUSTER_INSTALL")" = "0s" ]; then
        printf '%s' "$port"; return 0
      fi
    fi
    if [ -n "$fixed" ]; then
      port="$fixed"
    elif [ -z "$port" ]; then
      used="$(printf '%s' "$values" | yq -r '[.ports[]?.exposedPort] | join(" ")' 2>/dev/null)"
      for p in $(seq "$CLUSTER_PORT_MIN" "$CLUSTER_PORT_MAX"); do
        case " $used " in *" $p "*) continue ;; esac
        port="$p"; break
      done
      [ -n "$port" ] || {
        echo "FATAL: every port of $CLUSTER_PORT_MIN-$CLUSTER_PORT_MAX is taken by another install; remove one with 'mise run cluster:uninstall -- --name <name>'" >&2
        return 1
      }
    fi
    values="$(traefik_values_set "$values" "$CLUSTER_INSTALL" "$port" "$insecure")" || return 1
    if [ -z "$json" ]; then
      kubectl create -f - >/dev/null <<YAML || continue
apiVersion: helm.cattle.io/v1
kind: HelmChartConfig
metadata:
  name: traefik
  namespace: kube-system
spec:
  valuesContent: |
$(printf '%s' "$values" | sed 's/^/    /')
YAML
      printf '%s' "$port"; return 0
    fi
    if printf '%s' "$json" | jq --arg v "$values" '.spec.valuesContent = $v' | kubectl replace -f - >/dev/null 2>&1; then
      printf '%s' "$port"; return 0
    fi
  done
  echo "FATAL: could not reserve a Traefik entrypoint for install '$CLUSTER_INSTALL' (the cluster's Traefik config kept changing)" >&2
  return 1
}

# traefik_entrypoint_drop: takes this install's entrypoint out of the cluster's
# Traefik config, so its port is free for the next install — under either name, so
# an install made before the 15-character limit leaves no entry behind.
traefik_entrypoint_drop() {
  local json values i
  for i in $(seq 1 20); do
    json="$(kubectl -n kube-system get helmchartconfig traefik -o json 2>/dev/null)" || return 0
    values="$(printf '%s' "$json" | jq -r '.spec.valuesContent // ""' |
      ENTRY="$CLUSTER_ENTRYPOINT" LEGACY="$CLUSTER_ENTRYPOINT_LEGACY" \
        yq -r 'del(.ports[env(ENTRY)], .ports[env(LEGACY)])' 2>/dev/null)" || return 0
    printf '%s' "$json" | jq --arg v "$values" '.spec.valuesContent = $v' | kubectl replace -f - >/dev/null 2>&1 && return 0
  done
  echo "WARN: could not drop install $CLUSTER_INSTALL's Traefik entrypoint; its port stays reserved" >&2
  return 0
}

# install_image_tags <component>...: aliases each freshly imported local image as
# this install's own tag. A tag is node-wide state, so two installs on one node
# sharing `:latest` would run each other's builds; `cluster:import` leaves the
# tar's own `:latest` in place for the default install and the e2e lane.
install_image_tags() {
  [ -n "$CLUSTER_INSTALL" ] || return 0
  local c rc=0
  for c in "$@"; do
    node_sh k3s ctr -n k8s.io images tag --force "docker.io/library/platform-$c:latest" \
      "docker.io/library/platform-$c:$CLUSTER_INSTALL" >/dev/null || {
      echo "FATAL: could not tag platform-$c:$CLUSTER_INSTALL on the node; the install would run the shared :latest instead" >&2; rc=1
    }
  done
  return $rc
}
export -f install_image_tags

# node_sh <command>...: runs one command as root on the k3s node, with this
# shell's stdin: on this host, in the lima VM, or on the Environment.
node_sh() {
  case "$CLUSTER_TARGET" in
    environment) node_env_sh "$@" ;;
    host) as_root "$@" ;;
    lima) limactl shell "$LIMA_INSTANCE" sudo "$@" ;;
  esac
}
# node_copy_in <local_file> <remote_path>: copies <local_file> onto a remote
# node (lima or environment) at <remote_path>. Not for host, where the file is
# already local.
node_copy_in() {
  local src=$1 dst=$2
  case "$CLUSTER_TARGET" in
    environment) node_sh sh -c 'cat > "$1"' _ "$dst" < "$src" ;;
    lima) limactl copy "$src" "$LIMA_INSTANCE:$dst" ;;
    *) echo "FATAL: node_copy_in is only for remote targets (got '$CLUSTER_TARGET')" >&2; return 1 ;;
  esac
}
# node_mktemp_dir <prefix>: creates a 0700 per-invocation temp directory under
# /var/tmp on a remote node, owned by the writer identity (the guest login user
# on lima so limactl copy can write to it; root on environment).
node_mktemp_dir() {
  local prefix=$1
  case "$CLUSTER_TARGET" in
    environment) node_sh mktemp -d "/var/tmp/${prefix}.XXXXXX" ;;
    lima) limactl shell "$LIMA_INSTANCE" mktemp -d "/var/tmp/${prefix}.XXXXXX" ;;
    *) echo "FATAL: node_mktemp_dir is only for remote targets (got '$CLUSTER_TARGET')" >&2; return 1 ;;
  esac
}
export -f node_sh node_copy_in node_mktemp_dir as_root

# The supervisor k3s runs under: OpenRC where the host installed its service
# (k3s's own installer prefers it when openrc-run exists), systemd where it is
# running, and neither in a sandbox that has no init system — cluster:install
# starts k3s as a plain process there. Ask k3s_has_service first: a return code
# cannot tell that case apart from a supervisor that failed, since a missing
# rc-service exits 127 too.
k3s_has_service() { [ -x /etc/init.d/k3s ] || [ -d /run/systemd/system ]; }
k3s_service() { # start|stop|restart
  if [ -x /etc/init.d/k3s ]; then
    as_root rc-service k3s "$1"
  elif [ -d /run/systemd/system ]; then
    as_root systemctl "$1" k3s
  else
    echo "FATAL: no init system owns k3s here; test k3s_has_service first." >&2
    return 1
  fi
}

# Whether k3s is up, as its supervisor reports it. `pgrep -x k3s-server` is not
# that question: a container on the same host runs its own k3s under the same
# process name, so a host k3s that is stopped would read as up.
k3s_running() {
  if [ -x /etc/init.d/k3s ]; then
    as_root rc-service k3s status >/dev/null 2>&1
  elif [ -d /run/systemd/system ]; then
    as_root systemctl is-active --quiet k3s
  else
    pgrep -x k3s-server >/dev/null
  fi
}

# A node's machine root can be an overlay, as the platform's own agent
# images' is — a sandbox's, or an Environment's — and runc cannot idmap a
# mount whose source is on one. The VM runner pod runs in a user namespace
# (hostUsers: false), so every volume it takes from there — its emptyDirs
# under the kubelet's root, and the node directories the chart hands it —
# fails its start with "MOUNT_ATTR_IDMAP ... invalid argument". Those go to
# the node's home disk instead, which an overlay root leaves a plain
# filesystem. A node where the path is no overlay keeps it. Every helper runs
# on the node through node_sh, so a sandbox and an Environment take the same
# path.
NODE_HOME_SHARE=/home/agent/.local/share
[ "$CLUSTER_TARGET" = environment ] || NODE_HOME_SHARE="$HOME/.local/share"
# After 50-container-log-rotation.yaml: its plain `kubelet-arg:` replaces every
# append in a drop-in that sorts before it.
NODE_KUBELET_DROPIN=/etc/rancher/k3s/config.yaml.d/60-kubelet-root.yaml

# on_overlay <path>: whether the path on the node, or its nearest parent that
# exists, is on an overlay.
on_overlay() {
  node_sh sh -c 'p="$1"; while [ ! -e "$p" ]; do p="$(dirname "$p")"; done; [ "$(stat -f -c %T "$p" 2>/dev/null)" = overlayfs ]' _ "$1"
}

# node_kubelet_root_needed: whether the kubelet's root must move to the home
# disk: it is on an overlay, and no drop-in moves it yet. The drop-in is
# written by node_kubelet_root_write only once no k3s runs on the old root, so
# one on disk proves the move took, and a stop that failed leaves none.
node_kubelet_root_needed() {
  on_overlay /var/lib/kubelet || return 1
  if on_overlay "$NODE_HOME_SHARE"; then
    echo "WARNING: /var/lib/kubelet and $NODE_HOME_SHARE are both on an overlay; the VM runner pod cannot start here." >&2
    return 1
  fi
  ! node_sh grep -qF "root-dir=$NODE_HOME_SHARE/kubelet" "$NODE_KUBELET_DROPIN" 2>/dev/null
}

# node_kubelet_root_write: the drop-in that moves the kubelet's root to the
# home disk, which k3s takes at its next start.
node_kubelet_root_write() {
  node_sh mkdir -p "$(dirname "$NODE_KUBELET_DROPIN")" "$NODE_HOME_SHARE/kubelet"
  printf '%s\n' "# The machine root is an overlay, where runc cannot idmap the VM runner pod's" \
    "# volumes: the kubelet keeps them on the home disk (cluster:install)." \
    "kubelet-arg+:" "  - \"root-dir=$NODE_HOME_SHARE/kubelet\"" |
    node_sh tee "$NODE_KUBELET_DROPIN" >/dev/null
}

# node_dir_roots <values file>... -- <helm flag>...: the node directories an
# install's values hand the VM runners (image cache, runner releases), one per
# line: the values files merged in order, and a --set or --set-string of one of
# those keys over them, as helm takes them.
node_dir_roots() {
  local files=() flag key value
  local -A dirs=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do files+=("$1"); shift; done
  [ $# = 0 ] || shift
  while IFS='=' read -r key value; do dirs[$key]="$value"; done < <(
    yq eval-all '. as $l ireduce ({}; . * $l) | .virtualization as $v | [
        "imageCache.hostPath=" + ($v.imageCache.hostPath // ""),
        "runner.releaseHostPath=" + ($v.runner.releaseHostPath // "")] | .[]' "${files[@]}")
  for flag in "$@"; do
    flag="${flag#--set=}"; flag="${flag#--set-string=}"
    key="${flag%%=*}"; key="${key#virtualization.}"
    [ -z "${dirs[$key]+set}" ] || dirs[$key]="${flag#*=}"
  done
  for key in "${!dirs[@]}"; do [ -z "${dirs[$key]}" ] || printf '%s\n' "${dirs[$key]}"; done
}

# node_host_dirs <dir>...: bind-mounts $NODE_HOME_SHARE/host-<name> over each
# node directory that is on an overlay and not yet a mount point, and names
# the ones it mounted in NODE_MOUNTED. The directory behind the mount keeps
# what was staged there; what a directory held before its first mount is
# copied over, so a node that staged images on the overlay keeps them. A bind
# mount does not outlive the machine, so every mount it made or found from
# the home disk is named in NODE_HOST_MOUNTS, as a source and a target entry
# in turn, which node_host_dirs_at_boot makes again at every boot (#6017).
node_host_dirs() {
  local dir src
  NODE_MOUNTED=()
  NODE_HOST_MOUNTS=()
  for dir in "$@"; do
    [ -n "$dir" ] || continue
    src="$NODE_HOME_SHARE/host-$(basename "$dir")"
    if node_sh mountpoint -q "$dir" 2>/dev/null; then
      ! node_sh test -d "$src" || NODE_HOST_MOUNTS+=("$src" "$dir")
      continue
    fi
    on_overlay "$dir" || continue
    on_overlay "$NODE_HOME_SHARE" && {
      echo "WARNING: $dir and $NODE_HOME_SHARE are both on an overlay; the VM runner pod cannot mount it." >&2
      continue
    }
    echo "Mounting $src over $dir (the machine root is an overlay)..."
    node_sh mkdir -p "$src" "$dir"
    node_sh sh -c '[ -z "$(ls -A "$2")" ] || [ -n "$(ls -A "$1")" ] || cp -a "$2/." "$1/"' _ "$src" "$dir"
    node_sh mount --bind "$src" "$dir"
    NODE_MOUNTED+=("$dir")
    NODE_HOST_MOUNTS+=("$src" "$dir")
  done
}

# NODE_HOST_DIRS_SERVICE: the openrc service that makes node_host_dirs' bind
# mounts again at every boot, before k3s starts, so the VM runner pod starts
# after a restart with no new install (#6017).
NODE_HOST_DIRS_SERVICE=/etc/init.d/platform-host-dirs

# node_host_dirs_at_boot: writes NODE_HOST_DIRS_SERVICE for the mounts in
# NODE_HOST_MOUNTS and puts it in the default runlevel, beside k3s; with none,
# a service an earlier install wrote is removed. A node with no OpenRC keeps
# the mounts until it restarts, and a new install makes them again.
node_host_dirs_at_boot() {
  local i src dir mounts="" name
  name="$(basename "$NODE_HOST_DIRS_SERVICE")"
  for ((i = 0; i + 1 < ${#NODE_HOST_MOUNTS[@]}; i += 2)); do
    src="'${NODE_HOST_MOUNTS[i]//\'/\'\\\'\'}'"
    dir="'${NODE_HOST_MOUNTS[i + 1]//\'/\'\\\'\'}'"
    mounts+="    mountpoint -q $dir || { mkdir -p $dir && mount --bind $src $dir; } || return 1"$'\n'
  done
  if [ -z "$mounts" ]; then
    if node_sh test -x /sbin/openrc-run && node_sh test -e "$NODE_HOST_DIRS_SERVICE"; then
      node_sh rc-update del "$name" default >/dev/null 2>&1 || true
      node_sh rm -f "$NODE_HOST_DIRS_SERVICE"
    fi
    return 0
  fi
  if node_sh test -x /sbin/openrc-run; then
    printf '%s\n' '#!/sbin/openrc-run' \
      "# The VM runner's node directories, bind-mounted from the home disk over the" \
      "# overlay root, where runc cannot idmap them (cluster:install, #6017)." \
      'description="VM runner node directories on the home disk"' \
      'depend() { before k3s; }' \
      'start() {' "${mounts%$'\n'}" '}' |
      node_sh tee "$NODE_HOST_DIRS_SERVICE" >/dev/null
    node_sh chmod 755 "$NODE_HOST_DIRS_SERVICE"
    node_sh rc-update add "$name" default >/dev/null 2>&1 ||
      echo "WARNING: $name is not in the default runlevel, so a restart loses the runner's node directories' mounts" >&2
  else
    echo "WARNING: no OpenRC on the node, so nothing makes the runner's node directories' mounts again after a restart; run cluster:install again then" >&2
  fi
}

# NODE_IMAGE_GC_DROPIN: no image garbage collection and no disk eviction in an
# Environment's k3s. The outer guest's disk is held to its grant, so while the
# owner's storage is short the kubelet reads the disk as nearly full: past 85% its
# image collection deleted the agent image a minute after the install
# imported it (#6128), and under 5% free, k3s's hard eviction thresholds,
# its eviction manager deletes every image no container runs and evicts pods,
# whatever the collection thresholds say (#6272). Nothing in an Environment
# pulls an image back: the install puts every one in itself. So hard
# eviction keeps memory alone; a single `eviction-hard` names every signal,
# and the ones it leaves out have no threshold. The guard and the VM runner
# hold the disk. After 50-container-log-rotation.yaml, whose plain
# `kubelet-arg:` replaces every append in a drop-in that sorts before it.
NODE_IMAGE_GC_DROPIN=/etc/rancher/k3s/config.yaml.d/60-image-gc-off.yaml

# node_image_gc_off: writes NODE_IMAGE_GC_DROPIN, and succeeds only when it
# changed, so the caller knows a running k3s must restart to take it.
node_image_gc_off() {
  local want
  want="$(printf '%s\n' "# An Environment's k3s keeps every image the install put in, and evicts on memory alone (cluster:install)." \
    "kubelet-arg+:" '  - "image-gc-high-threshold=100"' '  - "image-gc-low-threshold=99"' \
    '  - "eviction-hard=memory.available<100Mi"')"
  [ "$(node_sh cat "$NODE_IMAGE_GC_DROPIN" 2>/dev/null)" != "$want" ] || return 1
  node_sh mkdir -p "$(dirname "$NODE_IMAGE_GC_DROPIN")"
  printf '%s\n' "$want" | node_sh tee "$NODE_IMAGE_GC_DROPIN" >/dev/null
}

# NODE_THP_SERVICE: transparent huge pages on, at every boot of an
# Environment. Its kernel defaults to `madvise`, and the runner maps guest
# RAM without advising it, so under `madvise` a nested guest's RAM is mapped
# 4 KiB at a time: a VM start took 11 to 28 s there, and 3.5 to 6.3 s with
# `always`, in turns on one quiet Environment (#6199). Each start past the
# VMM's 30 s of no progress fails. The lima VMs pin `always` for the same
# reason (etc/lima/k3s.yaml). An Environment's sysfs write is lost when it
# sleeps, so an openrc service makes it again before k3s starts.
NODE_THP_SERVICE=/etc/init.d/platform-thp
NODE_THP_ENABLED=/sys/kernel/mm/transparent_hugepage/enabled

# node_thp_always: turns huge pages on now, writes NODE_THP_SERVICE and puts
# it in the default runlevel, beside k3s, and checks that the kernel took it.
# A node with no OpenRC keeps the setting until it restarts, and a new install
# makes it again.
node_thp_always() {
  local name
  name="$(basename "$NODE_THP_SERVICE")"
  if node_sh test -x /sbin/openrc-run; then
    printf '%s\n' '#!/sbin/openrc-run' \
      "# Transparent huge pages on for the nested VM runners (cluster:install, #6199)." \
      'description="Transparent huge pages always"' \
      'depend() { before k3s; }' \
      "start() { echo always > $NODE_THP_ENABLED; }" |
      node_sh tee "$NODE_THP_SERVICE" >/dev/null
    node_sh chmod 755 "$NODE_THP_SERVICE"
    node_sh rc-update add "$name" default >/dev/null 2>&1 ||
      echo "WARNING: $name is not in the default runlevel, so a restart turns huge pages back to madvise" >&2
  else
    echo "WARNING: no OpenRC on the node, so nothing turns huge pages on again after a restart; run cluster:install again then" >&2
  fi
  node_sh sh -c 'echo always > "$1"' _ "$NODE_THP_ENABLED" 2>/dev/null || true
  node_sh grep -q '\[always\]' "$NODE_THP_ENABLED" ||
    { echo "FATAL: transparent huge pages did not turn on, so nested VMs boot past their 30 s window" >&2; return 1; }
}

# e2e_mark <phase>: appends "<epoch seconds>\t<phase>" to the file E2E_TIMINGS
# names, and does nothing without it. CI's two lanes set it, and e2e:timings
# turns the marks into the job's per-phase timing summary.
e2e_mark() {
  [ -z "${E2E_TIMINGS:-}" ] || printf '%s\t%s\n' "$(date +%s)" "$1" >> "$E2E_TIMINGS"
}

# e2e_checkout_commit: the commit this checkout is on, when its tree is clean
# — nothing changed, tracked or not, outside what git ignores. Prints nothing
# for a dirty tree: what an install of it holds is no commit's.
e2e_checkout_commit() {
  [ -z "$(git -C "$MISE_CONFIG_ROOT" status --porcelain 2>/dev/null)" ] || return 0
  git -C "$MISE_CONFIG_ROOT" rev-parse HEAD 2>/dev/null || true
}

# e2e_cluster_id: the identity of the cluster kubectl reaches, the UID of its
# kube-system namespace: a cluster made again, as a recreated Environment's
# is, has another. Prints nothing when the cluster does not answer.
e2e_cluster_id() {
  kubectl get namespace kube-system -o jsonpath='{.metadata.uid}' 2>/dev/null || true
}

# e2e_install_current <record> <cluster-id>: prints the commit the e2e lane's
# install that <record> names is of, and succeeds, when it is this checkout's
# on this cluster: e2e:install recorded it as `<commit> <cluster-id>`, the
# cluster is still the one it installed into, and the checkout is still on
# that commit with a clean tree. A missing record, another cluster, another
# commit or a dirty tree is not current, and the next run installs as it
# always did.
e2e_install_current() {
  local recorded head
  recorded="$(cat "$1" 2>/dev/null)" || return 1
  head="$(e2e_checkout_commit)"
  [ -n "$head" ] && [ -n "$2" ] && [ "$recorded" = "$head $2" ] || return 1
  printf '%s' "$head"
}

# The port the e2e lane answers on from this agent: the test cluster's, which
# e2e:install sets. An Environment takes one of its own (env_e2e_port), so a
# local lane and several Environments run side by side on one agent.
E2E_PORT=6555

# e2e_endpoint: where the e2e lane answers from this agent, as E2E_PORT,
# E2E_BASE_URL and E2E_KEYCLOAK_URL; the kubeconfig the suite acts on the
# cluster with, as E2E_KUBECONFIG; and the port of the suite's Keycloak login
# lock, as E2E_LOGIN_LOCK_PORT, one per lane, since each lane has a Keycloak
# of its own. In an Environment that is its backchannel and its API,
# forwarded to this agent by env_e2e_forward: a task that calls this closes
# the forward with env_e2e_forward_close on its way out.
e2e_endpoint() {
  E2E_KUBECONFIG="$KUBECONFIG"
  E2E_LOGIN_LOCK_PORT=47319
  if [ "$CLUSTER_TARGET" = environment ]; then
    E2E_PORT="$(env_e2e_port)" || return 1
    env_e2e_forward "$E2E_PORT" || return 1
    E2E_KUBECONFIG="$ENV_E2E_KUBECONFIG"
    E2E_LOGIN_LOCK_PORT=$((47320 + E2E_PORT - E2E_ENV_PORT_MIN))
  fi
  E2E_BASE_URL="http://localhost:$E2E_PORT"
  E2E_KEYCLOAK_URL="http://keycloak.localhost:$E2E_PORT"
}
env_e2e_forward_close() { :; }

# What ztunnel logs for an expired mesh cert: its own SVID's, or a waypoint's
# (it logs the failed HBONE handshake).
MESH_CERT_EXPIRED='certificate expired|AlertReceived\(CertificateExpired\)'
# Label istiod stamps on deployments it synthesises from istio-waypoint Gateways.
MESH_WAYPOINT_LABEL='gateway.istio.io/managed=istio.io-mesh-controller'

# POSIX sh body shared by cluster:fix-certs and the in-cluster
# ztunnel-cert-watchdog CronJob: rolls ds/ztunnel, every istiod-synthesised
# waypoint deployment, and any extra <ns>/<kind>/<name> targets passed as args.
# Expects MESH_WAYPOINT_LABEL and optional NO_MESH / LOG_PREFIX in the env.
# shellcheck disable=SC2016 # expanded by the POSIX sh that executes this body
MESH_CERT_ROLL_SH='TARGETS=""
if [ "${NO_MESH:-0}" != 1 ]; then
  WAYPOINTS=$(kubectl get deploy -A -l "$MESH_WAYPOINT_LABEL" \
    -o jsonpath='\''{range .items[*]}{.metadata.namespace}/{.metadata.name}{"\n"}{end}'\'')
  TARGETS="istio-system/ds/ztunnel"
  for wp in $WAYPOINTS; do
    TARGETS="$TARGETS ${wp%%/*}/deploy/${wp##*/}"
  done
fi
for extra in "$@"; do
  TARGETS="$TARGETS $extra"
done
for target in $TARGETS; do
  ns="${target%%/*}"; res="${target#*/}"
  echo "${LOG_PREFIX:-}Rolling $res (ns $ns)..."
  kubectl -n "$ns" rollout restart "$res"
done
for target in $TARGETS; do
  ns="${target%%/*}"; res="${target#*/}"
  kubectl -n "$ns" rollout status "$res" --timeout=120s
done'

# apply_ztunnel_cert_watchdog: applies the RBAC + CronJob manifest from
# .mise/lib/ztunnel-cert-watchdog.yaml with MESH_CERT_EXPIRED,
# MESH_WAYPOINT_LABEL, and the shared rollout body injected from this file.
apply_ztunnel_cert_watchdog() {
  local script
  script="$(printf '%s\n' \
    'set -eu' \
    'TRIGGERED=0' \
    'for pod in $(kubectl -n istio-system get pods -l app=ztunnel -o name); do' \
    '  if kubectl -n istio-system logs --since=15m "$pod" 2>/dev/null | grep -qiE "$MESH_CERT_EXPIRED"; then' \
    '    echo "watchdog: $pod reported expired SVID — rolling ztunnel + waypoints"' \
    '    TRIGGERED=1' \
    '    break' \
    '  fi' \
    'done' \
    'if [ "$TRIGGERED" = 1 ]; then' \
    '  LOG_PREFIX="watchdog: "' \
    "$MESH_CERT_ROLL_SH" \
    'else' \
    '  echo "watchdog: mesh SVIDs healthy"' \
    'fi')"
  MESH_CERT_EXPIRED="$MESH_CERT_EXPIRED" \
    MESH_WAYPOINT_LABEL="$MESH_WAYPOINT_LABEL" \
    WATCHDOG_SCRIPT="$script" \
    yq '(select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.containers[0]) |= (
      .env = [
        {"name": "MESH_CERT_EXPIRED", "value": strenv(MESH_CERT_EXPIRED)},
        {"name": "MESH_WAYPOINT_LABEL", "value": strenv(MESH_WAYPOINT_LABEL)}
      ] |
      .command = ["sh", "-c", strenv(WATCHDOG_SCRIPT)]
    )' "$(dirname "${BASH_SOURCE[0]}")/ztunnel-cert-watchdog.yaml" | kubectl apply -f -
}

# prune_dangling_images: drops the node's `<none>:<none>` images, the old
# `:latest` SHAs that lost their tag to a freshly imported one (issue #244).
# Not `crictl rmi --prune`: with no instance pods running, the agent images
# just loaded are unpinned, and it would wipe them too.
prune_dangling_images() {
  local prune='k3s crictl images 2>/dev/null | sed -nE "s/^<none>[[:space:]]+<none>[[:space:]]+([^[:space:]]+).*/\\1/p" | xargs -r k3s crictl rmi >/dev/null 2>&1 || true'
  node_sh bash -c "$prune"
}

# cluster_announce: the resolution as one line — which cluster, which install,
# and where each came from — so a task never acts on a cluster the caller did not
# mean without saying so. On stderr: cluster:kubeconfig, cluster:kubectl and
# cluster:installs feed scripts, and their stdout stays what it was.
cluster_announce() {
  local where install addr
  case "$CLUSTER_TARGET" in
    environment) where="environment $CLUSTER_ENVIRONMENT" ;;
    host) where=host ;;
    *) where="lima $LIMA_INSTANCE" ;;
  esac
  install="${CLUSTER_INSTALL:-default}"
  [ -z "$CLUSTER_INSTALL_ORIGIN" ] || install="$install ($CLUSTER_INSTALL_ORIGIN)"
  # An Environment's public address comes from its endpoints, which only the
  # install reads; it prints them. Everywhere else the port is in the cluster's
  # Traefik config, and empty until the install exists.
  addr=""
  [ "$CLUSTER_TARGET" = environment ] || addr="$(install_url 2>/dev/null)"
  printf '→ %s · install %s%s\n' "$where" "$install" "${addr:+ · $addr}" >&2
}

# cluster_require_install: refuses unless this install's release exists on the
# cluster. cluster:build and cluster:helm act on an install and create none, so
# a name that nothing installed would otherwise fail deep in kubectl.
cluster_require_install() {
  helm status "$CLUSTER_RELEASE" -n "$CLUSTER_NAMESPACE" >/dev/null 2>&1 && return 0
  echo "FATAL: no install '$CLUSTER_RELEASE' in namespace '$CLUSTER_NAMESPACE' on this $CLUSTER_TARGET cluster. Run 'mise run cluster:install' first; 'mise run cluster:installs -- --all' lists what is there." >&2
  return 1
}

# Once per process tree: a task that hands on to another cluster task (helm,
# e2e:install, build and its import) says the resolution once, not once a step.
if [ -z "${CLUSTER_ANNOUNCED:-}" ] && [ -z "${CLUSTER_RESOLVE_ONLY:-}" ]; then
  cluster_announce
  export CLUSTER_ANNOUNCED=1
fi

# The link and its tunnel last, so a task's first output is the resolution
# above: opening the link takes seconds, and says so when the Environment is
# not there. check:cluster-resolve reads this file for the target and the name
# alone — the link is not its business, and its sandbox writes nothing outside
# the checkout.
if [ "$CLUSTER_TARGET" = environment ] && [ -z "${CLUSTER_RESOLVE_ONLY:-}" ]; then
  . "$(dirname "${BASH_SOURCE[0]}")/cluster-environment.sh"
  # Every task but the install, which starts k3s first, finds the API here.
  env_tunnel || true
fi
