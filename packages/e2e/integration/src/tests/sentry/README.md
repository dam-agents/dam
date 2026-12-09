# The Sentry tier

The live checks of Sentry on an install with it: the story's three acts (`story.spec.ts`) and a data rule written from the policy's text (`written-policy.spec.ts`).
They run against a real LLM, the GitHub MCP server and a GitHub repository, so they are a tier of their own, off unless `E2E_SENTRY=1`, and no CI lane runs them yet.

## What the run needs

- **An install with Sentry**, from `helm/values-sentry.yaml` over `values-local.yaml`, with Sentry's two images loaded.
- **The LLM Secret** the onboarder decides with, `sentry-llm` in the release namespace, with the keys `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`.
- **A GitHub token** that may read issue #1 of the story's repository, comment on it, label it and close it: `SENTRY_E2E_GITHUB_PAT`, which the setup puts in the `github-mcp` Connection's `Authorization` header.
- **`gh`, signed in** to an account that may do the same, which the specs reset issue #1 with and read it back.
- **A model provider** for the agents' harness: `SENTRY_E2E_PROVIDER`, the provider's name as its Connect button reads (such as `IBM ETE LiteLLM Proxy`), and `SENTRY_E2E_PROVIDER_KEY`, its key.
  Without `SENTRY_E2E_PROVIDER` the setup connects none, and Alice's must be connected already.
- **The story's people**, which `values-local.yaml`'s realm import makes: `dev` (the Operator), `alice` (a developer) and `bob` (a tester).

`SENTRY_E2E_REPO` names another repository than `s-and-p-team/demo-public`.

## Running it

```sh
mise run cluster:kubectl -- -n default create secret generic sentry-llm \
  --from-literal=LLM_BASE_URL=... --from-literal=LLM_MODEL=... --from-literal=LLM_API_KEY=...
mise run cluster:install -- --helm-values helm/values-sentry.yaml
E2E_SENTRY=1 SENTRY_E2E_GITHUB_PAT=... SENTRY_E2E_PROVIDER='IBM ETE LiteLLM Proxy' SENTRY_E2E_PROVIDER_KEY=... \
  mise run //packages/e2e/integration:run -- --project=sentry
```

The LLM Secret has to exist before the install with Sentry, on a cluster that is up: on a new machine, `mise run cluster:install` without the overlay brings one up first.
With Sentry in the values, `cluster:install` builds Sentry's two images (`//packages/sentry:oci` and `:oci-data-check`) and loads them with the platform's; `mise run cluster:build -- sentry` rebuilds and reloads them later and restarts the Sentry pod.
The data check's image carries the classifier's weights that `packages/sentry/classifier.pin` names, fetched at their commit and checked against their digests.
`SENTRY_CLASSIFIER_WEIGHTS` names a local directory with a `config.json` and `model.safetensors` to take instead, such as lab-data-governance's `classification/model/20260304` after `git lfs pull`.
`--project=sentry` runs the tier and the setups it depends on, not the smoke suite.

## What it checks

- **Setup** (`story.setup.ts`): the three people past the Terms, Alice's model provider and `github-mcp` Connection, her agents `issue-workbench` and `qa-signoff` with their descriptions, Bob as an editor of both, and both holding the Connection.
  It leaves what is there as it is, so it runs again on the same install.
- **The story** (`story.spec.ts`), each step checked on GitHub and against the api-server's record of what it refused (`egress.decision`):
  - act one, Sentry off and every tool allowed: every request goes through;
  - act two, Sentry on and a company policy with no rule: the agents' descriptions block issue-workbench's close and qa-signoff's relabel;
  - act three, the story's company security policy: Alice is refused the QA sign-off agent, and Bob's sign-off with an email address is refused for its data while the one without goes through.
- **The written policy** (`written-policy.spec.ts`): "Email addresses must never be posted to GitHub."
  reaches Sentry's rule store as a rule naming email addresses and GitHub, the GitHub MCP host is a `github` destination from the onboarder's entry alone, and a comment with an email address is refused quoting the sentence, while one without goes through.
  It saves the story's company policy again at the end.

Each spec reads Sentry's stores through `psql` in Sentry's Postgres pod and the onboarder's log, never writing to either.
