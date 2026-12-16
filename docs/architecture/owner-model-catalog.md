# Owner model catalog

Last verified: 2026-12-16

The **owner catalog** lists the models of every model provider Connection an owner holds, with no agent involved.
The api-server keeps it beside each agent's own catalog.
It feeds every model picker that is not bound to one agent's grants, such as Settings › Profiles.
A chat picker also uses it to offer the owner's providers that the agent does not hold yet.

## How it works

### Listing without an agent

A provider Connection holds its endpoint addresses and its stored credential.
The api-server calls the provider's listing endpoint with that credential itself, as it already does for the key check and the balance lookup.
Those calls follow the outbound address and redirect rules on [Connections](connections.md#guarantees).
The credential stays in the api-server for the length of the call and is never returned.
Credential injection at the gateway is only how a machine's traffic gets the key.

The owner catalog uses the same listing rules, parser and metadata as the [per-agent model catalog](harness-config.md).
A LiteLLM-based proxy is listed from LiteLLM's model info, which gives each model's context window, reasoning and vision.
So a model newer than the vendored price table still runs with its real limits.
When model info fails, the proxy is listed from the plain model list, with the price table's metadata.
Model info also says whether each model's upstream is a vLLM server, which decides an [In-house Model](restricted-agent-models.md); a model listed from the plain list is not one.
Harness fit comes from the shipped harness catalog, and a model known to hold too small a context is left out of the harnesses it would otherwise fit.
A model is named the plain `<alias>/<id>` a session stores; the runtime renders each harness's own spelling when it starts.

An **internal model** is one the catalog keeps for the platform's own calls, such as the model that runs the auto-mode classifier.
No model menu and no `dam agent models` listing offers it.
A session, profile or schedule that already names one keeps running on it.

### Picking a provider the agent does not hold

A chat picker lists the owner's other providers like the agent's own.
Picking one of their models, or a profile on one, asks to connect that provider to the agent.
The prompt warns that the agent can then use all of the provider's models.
The provider is granted before the pick applies.
A [Restricted Agent](restricted-agent-models.md)'s catalog, the unattached providers included, holds only In-house Models, their providers and the harnesses offered to it.

### Shipped harness capabilities

The catalog also carries what each harness can be set to: its settings catalog, its session settings and its derived start modes.
The api-server reads these from the agent runtime manifests copied into its image ([runtime delivery](runtime-delivery.md)).
A manifest the image lacks leaves that harness without capabilities rather than failing the catalog.
This is what lets Settings › Profiles offer effort, mode and tier choices with no agent.
A harness whose feature flag is off is left out of the list ([features](features.md)).
A manifest that says `restricted: true` offers its harness to a Restricted Agent.

### Cost and freshness

A listing is kept in memory for a while and refreshed behind the answer when it goes stale.
A failed listing keeps the Connection's last good list, marked unavailable.
Nothing polls: the api-server lists only what a request asks for.

## Guarantees

- Only a principal unrestricted across the owner's agents reads the owner-wide catalog.
  An agent-bound API key is refused.
- An Agent Editor and an agent-bound key see only the providers granted to the agent.
- A provider's credential is never returned by a listing.
- An internal model is never offered in a model menu.

## Related

- [harness-config](harness-config.md): the per-agent model catalog and session settings.
- [profiles](profiles.md): the profiles Settings builds from this catalog.
- [agent-editors](agent-editors.md): what an editor may read.
- [connections](connections.md): provider Connections and their grants.
