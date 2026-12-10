<img src="docs/assets/readme-hero.svg#gh-light-mode-only" alt="DAM: Run AI agents on your own Kubernetes. Each agent runs in its own VM, works with your team in Slack, connects to GitHub and your other tools, and never holds your credentials.">
<img src="docs/assets/readme-hero-dark.svg#gh-dark-mode-only" alt="DAM: Run AI agents on your own Kubernetes. Each agent runs in its own VM, works with your team in Slack, connects to GitHub and your other tools, and never holds your credentials.">

<p align="center">
  <a href="#get-started"><strong>Get started</strong></a>
  ·
  <a href="#capabilities"><strong>Capabilities</strong></a>
  ·
  <a href="docs/architecture/security-and-credentials.md"><strong>Security</strong></a>
  ·
  <a href="https://ibm.biz/dam-docs"><strong>Docs</strong></a>
  ·
  <a href="https://github.com/dam-agents/dam/issues"><strong>Contribute</strong></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" /></a>
  <a href="https://github.com/dam-agents/dam/releases"><img alt="Release" src="https://img.shields.io/github/v/release/dam-agents/dam?color=blue" /></a>
</p>

---

## Get started

<table>
<tr>
<td width="50%" valign="top">

### Open source

Deploy DAM on your own infrastructure and build with the platform.

- [Deployment guide](#run-your-own)
- [Architecture](docs/architecture.md)
- [All repositories, Starter Kits, and examples](https://github.com/orgs/dam-agents/repositories)
- [Issues and contributions](https://github.com/dam-agents/dam/issues)

</td>
<td width="50%" valign="top">

### IBM hosted deployment

Use DAM through IBM Research without managing your own cluster.
Sign in with your IBM login to start.

- [Launch DAM](https://ibm.biz/dam-agents)

The hosted deployment includes IBM internal model endpoints and integrations not included in the open-source deployment.

</td>
</tr>
</table>

---

## Why DAM?

- **Dense by design:** Many agents share one runner pod per owner.
  Memory is counted by what agents use, not by their size, so nobody sizes an agent by hand.
- **Sleep when idle, wake on demand:** An idle agent hibernates: its VM stops and gives back its CPU and memory, and its disk stays.
  A message, a schedule or an open chat boots it again, with its files and workspace in place.
- **Your whole stack, inside the agent's VM:** An agent gets more than a shell and a browser.
  It can run Docker or a small Kubernetes cluster (k3s) in its own VM, start the app it works on with its database and services, and test and debug it before it hands work back.
- **A microVM for every agent:** Each agent gets its own VM with its own kernel.
  Its VMM is confined with Landlock and seccomp, and each owner's agents run in their own unprivileged pod.
- **Isolated by design:** Credential isolation, network controls, and optional human approval.
- **Persistent workspaces:** Files, memory, and context survive beyond individual sessions.
- **Any harness, any model:** Claude Code, Codex, Pi Agent, Bob, GitHub Copilot, and other ACP-compatible runtimes.
- **Built for teams:** Shared agents accessible through Slack, Telegram, web UI, and CLI.
- **Automate and coordinate:** Scheduled workflows and sub-agents that can split work across harnesses and models.
- **Understand costs:** Usage, budgets, and activity visibility by user, agent, harness, and model.

## What you can build

- **Software engineering:** Software factories, code reviews, debugging, and cross-harness evaluations.
- **Research:** Side-by-side model and harness experiments with persistent environments and shareable artifacts.
- **Assistants:** Team agents that maintain context, respond to messages, and run on schedules.
- **Team knowledge:** Agents that turn meetings and discussions into durable, linked knowledge.

## Capabilities

| Building block        | What it provides                                                              |
| --------------------- | ----------------------------------------------------------------------------- |
| Harnesses and models  | Pluggable agent runtimes and inference endpoints                              |
| Security              | MicroVM isolation, credential injection, network controls, optional approvals |
| Workspaces and memory | Persistent files and context                                                  |
| Orchestration         | Schedules, sub-agents, and multi-agent workflows                              |
| Channels              | Slack, Telegram, web UI, and CLI                                              |
| Skills and artifacts  | Reusable workflows and shareable results                                      |
| Cost visibility       | Usage, budgets, and activity history                                          |

---

## Run your own

DAM is Apache 2.0 licensed and deploys to Kubernetes using Helm.

```sh
helm install platform oci://quay.io/dam-agents/charts/platform
```

The chart includes Keycloak, Postgres, Valkey (a Redis-compatible cache), and optional telemetry.
DAM requires an Istio ambient mesh and nodes with `/dev/kvm`, exposed through a device plugin, because every agent runs as a microVM.

- [Deployment configuration](helm/values.yaml)
- [Architecture](docs/architecture.md)
- [VM runner](docs/architecture/vm-runner.md)
- [Security and credentials](docs/architecture/security-and-credentials.md)

## Contribute

DAM is developed in the open.
Follow development, report issues, and help shape the project.

- [Open issues](https://github.com/dam-agents/dam/issues)
- [Contribution guidelines](CONTRIBUTING.md)

<details>
<summary><strong>Developing DAM locally</strong></summary>

### Prerequisites

- [mise](https://mise.jdx.dev)
- macOS or Linux

On Linux, install QEMU to run k3s in a VM, or set `IS_SANDBOX=1` when running directly in an existing VM.
Rust builds need the machine's C toolchain, and the VM runner's image build (only with virtualization on) also needs glibc's static library: `build-essential` on Debian and Ubuntu has both.

### Setup

```sh
git clone https://github.com/dam-agents/dam
cd dam
mise install
mise run cluster:install
```

Open [localhost:4444](http://localhost:4444) and log in with `dev` / `dev`.

### Several installs in one local cluster

On a lima cluster every worktree gets an install of its own, in its own namespace, with its own agents, database, Keycloak and port.
The install's **name** comes from the worktree's branch, so `mise run cluster:install` in two worktrees installs twice instead of upgrading once.
Each install answers on a port of its own — the first free one of 4400–4499, which one Lima port-forward rule carries to this host — and the repository's own checkout is the default install at [localhost:4444](http://localhost:4444), so nothing changes for a single checkout.
On a Mac each install also runs its own VM runner, so agents boot in every install.

A sandbox host and an Environment hold one install, the default one; `cluster:install -- --environment <name>` installs into an Environment and refuses a name.
The [cluster-ops skill's Where and which](.agents/skills/cluster-ops/SKILL.md#where-and-which) has the name rule and what each target gets.

```sh
mise run cluster:install                      # this worktree's install, named after its branch
DAM_INSTALL=review mise run cluster:install   # name it yourself
mise run cluster:installs -- --all            # what the cluster holds, where each answers, its runner
mise run cluster:uninstall                    # remove this worktree's install, leaving the others
```

The name decides the namespace, the Helm release, the agent namespace, the port, the local image tag and the install's host runner, and it is fixed once the install exists: it comes from `--name`, `DAM_INSTALL` or the branch on every run, so another branch in one worktree makes a second install rather than renaming the first.
A worktree (a linked checkout) never gets the default install, `main` included; the repository's own checkout is the only one that does.
`DAM_INSTALL=default` joins the default install.

The first install of a cluster adds one Lima port-forward rule for the range and restarts the cluster's VM once (never again), because Lima reads its forwards when the VM starts.

What the installs still share, because the cluster has one of each:

- the cluster, its node and its disk: two installs' pods compete for the VM's CPU and memory, and two host runners share the Mac's;
- the Istio mesh, cert-manager, the Gateway API CRDs and the platform CRDs: installed once — the default install re-applies the CRDs on every run, a named install only adds the ones the cluster lacks;
- the one Traefik the cluster runs, with an entrypoint per install (the installs merge them into one `HelmChartConfig`, and each Ingress names its own; the catch-all that serves an unplanned host name has an Ingress of its own, ranked below the explicit hosts);
- the VM runner's program, its image volume and, on a Mac, the hypervisor: a runner per install is still one Mac's worth of CPUs.

Two installs do not serialise against each other: install the default install before the others on a fresh cluster.

### The Rust build cache

`cargo` in this repository runs through [mr boxington](https://mr-boxington.jdx.dev/), which keeps compiled crates in a content-addressed store and restores what another checkout or worktree already built.
A second checkout builds the VM runner in about half the time, and CI shares the same cache through GitHub Actions.
The tool and the `cargo` wrapper are declared in [`.mise/config.toml`](.mise/config.toml), so they are active in this repository alone and nothing changes in your global mise or editor configuration.
The wrapper also gives `cargo` a fixed `SOURCE_DATE_EPOCH`: CI sets it to each commit's time, and the `cc` crate tells Cargo to rerun a C build script when it changes, so those crates would miss the cache on every commit.

The store collects as it fills, up to 60 GiB.
Set a different budget with `MBX_GC_MAX_TOTAL_SIZE` in a `mise.local.toml`, run one command without the cache with `MBX_DISABLE=1 cargo …`, and read what the cache saved with `mbx stats`.
The VM runner's own target directory becomes a symlink into the store, which [`prune-target`](packages/vm-runner/.mise/prune-target) tolerates: it removes the link, and the next build makes it again.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for contribution instructions and [`AGENTS.md`](AGENTS.md) for engineering conventions.

</details>
