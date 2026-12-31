# End-to-end suite

Last verified: 2026-12-14

The **e2e suite** proves an install works from outside the cluster.
Playwright drives the web UI and the public API against a real k3s install, and a mock harness answers the Agents' turns.
It is the one test that covers the whole system: Keycloak sign-in, the mesh's policies, the `api-server`, the `controller` and an Agent behind them.
It has two parts: the [acceptance suite](acceptance-suite.md), which states the product's behaviour, and the integration suite of mechanics no user sees.

## How it works

### Two suites

The **acceptance suite** holds the product's behaviour as feature files, and has a page of its own ([acceptance-suite](acceptance-suite.md)).
The **integration suite** holds the specs of mechanics no user sees, such as machine boot, storage, runner release, socket auth and prompt delivery.
It also holds the smoke specs of behaviour that no feature file covers yet.
Each such spec moves out when a feature file covers its behaviour.
The rest of this page is about the integration suite.

### Lanes

A **lane** is a gateway topology for the Agents the specs create.
The default lane runs the chart's default, one gateway pod per Agent.
The other lane turns on the [owner gateway](credential-gateway.md#owner-gateway), one gateway pod per owner.
The lanes differ in nothing else, except that only the default lane takes the nightly run's slow tier.
Each lane runs on its own CI runner.

### Projects and their order

The specs are grouped into Playwright **projects**, one per area, and no spec reads state that another spec made.
The **setup project** makes the shared state: the shared account's sign-in with its Terms accepted, the suite's Connections, and the suite's mock Agent, running.
Every person gets an assistant when they accept the Terms, so the setup project also deletes the shared account's assistant.
No later spec then counts an Agent it did not make.

Every project starts after the setup project, and a check fails a configuration where a project could run beside it.
The other smoke projects run in **stages**, and each stage waits for the one before it.
A spec that a feature file replaces is deleted from its stage without breaking the ones after it.
A project whose prerequisite fails is left unrun.

The auth project proves the Terms gate on an account of its own that no setup accepts the Terms for.
The gate then stands, whatever ran before it.
The assistant spec signs in as two accounts of its own, and deletes their Agents at its end.
Each Agent holds memory on its owner's machine runner, and the specs after it need that memory to start their own.

Some specs boot and drive an Agent of their own, and they run one at a time, because they compete for the cluster's compute.
A few reach into the machine itself:

- the harness tools spec runs an agent on the tools the default image ships;
- the browser tabs spec drives the agent's own browser;
- the boot matrix breaks a machine's boot the ways a host failure does, at the boot steps platform-init reports;
- the storage trim spec measures the owner's claim under a machine, and checks that a guest held at its share is refused its next write;
- the runner release spec rolls a live machine onto another runner release and back, with the chart's own upgrade;
- the scale-to-zero spec waits for an idle runner to go to zero, wakes it from the chat, and deletes an Agent while it is at zero.

The spec that deletes a user's VM runner runs after the rest of the suite, since that runner runs every machine of that user.
The runner release spec runs last of all, because a runner roll restarts every machine its owner has.
It leaves the install on the values it found.
Cases that need disk room a CI node cannot spare are opt-in.

The slow tier holds scenario specs that take longer and change shared fixtures.
It waits for the smoke projects and runs one project at a time.
A local run asks for it with `--full`, and in CI only the nightly run takes it.

### What a pull request runs

A pull request runs the smoke suite on the default lane, with a reduced set of specs.
A push to main, the nightly run and a manual dispatch run both lanes with every spec.
The reduction comes from CI history: a spec that never fails for real earns nothing on a pull request.

A deferred spec still runs on a pull request that touches the code it alone covers.
Otherwise its first run would be on main, after the merge.
[`pr-scope.json`](../../packages/e2e/integration/pr-scope.json) is the one place that says this.
It lists each deferred spec with the paths it covers, the paths that start the owner-gateway lane, and the paths no entry counts.
A check proves the selection on a throwaway repository, and that every spec and path the file names exists.

The mapping is by path, so it is only as good as its entries.
A break through code an entry does not name still shows on main within one run, and its fix is a line in the file.
Each lane's job summary states the scope it ran, so a green pull request is never read as a green full suite.

### Running it

- `mise run e2e` is the CI path: a fresh cluster, the suite and teardown.
- `e2e:loop` runs against a warm cluster, with longer default timeouts, since the cluster shares its CPUs with the browser.
- `e2e:loop -- --environment <name>` runs the suite against an install in an agent's own [App](apps.md).

In an App, the install takes only what the checkout changed, and is skipped when the App already runs that commit.
The specs run on the agent, and the browser they drive runs in the App beside the install.
Several Apps and the local test cluster can run side by side on one agent.
An App runs no mesh, so a run there says nothing about the mesh's policies; the CI lanes still test them.
The [cluster-ops skill](../../.agents/skills/cluster-ops/SKILL.md) covers both loops.

### When a run fails

A CI runner and its cluster are gone once the job ends, so a failure must explain itself in the job's own record.
A failed tRPC call names its procedure, its status and the answer it got.
A failed run dumps the cluster's state and every error line the `api-server` logged into the job log.
It also writes the whole logs of the `controller`, the `api-server`, the agent namespace's pods and ztunnel into the suite's report artifact.
Each running agent's `agent-runtime` log joins them, read from inside its machine.
For each Agent that is not Ready and not asleep, the job log also gets the runtime's log from inside its machine and the `api-server`'s lines about it.
A machine whose runtime never reported in stops its console at the hand-off to the runtime, so what went wrong after that is only there.

The e2e install turns on each gateway's access log, which writes a line when a request ends.
Those lines show how a request ended, not where it waited.
A request that never reached the gateway's HTTP layer leaves no line at all.

## Guarantees

- Every full-suite run tests both gateway topologies.
- A pull request runs every deferred spec whose covered paths its change touches.
- No project runs before the setup project has made the shared state.
- The Terms gate is proved on an account whose Terms nothing accepts.
- Specs that boot an Agent of their own run one at a time.
- A failed CI run leaves the logs that explain it in the job's record.

## Related

- [acceptance-suite](acceptance-suite.md): the product's behaviour as feature files, and how they run.
- [credential-gateway](credential-gateway.md): the owner gateway the second lane turns on.
- [Apps](apps.md): where an agent runs the suite for its own checkout.
- [logging](logging.md): the gateway access log the e2e install turns on.
- [vm-runner](vm-runner.md) and [vm-storage](vm-storage.md): what the machine specs exercise.
