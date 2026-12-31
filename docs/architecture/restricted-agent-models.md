# Restricted Agent models

Last verified: 2026-12-31

A [Restricted Agent](restricted-agents.md) runs only In-house Models, on harnesses offered to it.
Its lists show nothing else, a grant of another provider is refused, and the egress gate checks each model call it makes.
This page is for anyone who changes the model catalog, the pickers or the egress gate for such an Agent.

## How it works

### In-house Models

A Restricted Agent runs only **In-house Models** ([ubiquitous-language](../ubiquitous-language.md)).
A model of IBM LiteLLM or Curve Bender is in-house when the provider's model info names a vLLM server as its upstream.
That is when its `litellm_params.model` starts with `hosted_vllm/`, or its `model_info.litellm_provider` is `hosted_vllm`.
Every model of the shared CurveBender is in-house, and no model of any other provider is: Bob's are not, nor is the Bob harness offered.
The verdict comes from the listing the model pickers read ([owner-model-catalog](owner-model-catalog.md)), so a model the listing has not judged yet counts as outside.
A model id listed twice is in-house only when every entry says so.
A listing that could not read model info keeps what the last one said.

Its [web search control](web-search-control.md), always on, is what makes the gateway send the body of every model call to the egress check.
An hourly job turns the control on for a Restricted Agent made before it was, restarting its gateway once.
Its create grants the provider it starts on and saves its model, so the chat names both before the Agent first starts.
The owner's default for new agents counts when it runs an offered harness and In-house Models alone.
Otherwise the Agent starts on Pi, on the first of these that lists an In-house Model for it: the shared CurveBender, the owner's own CurveBender, their IBM LiteLLM.
When none of those lists can be read, the create grants the first with no model, and the [automatic model](harness-config.md) takes over once it lists.
With none of them the Agent holds no provider, still on Pi for the one attached later, and the chat says "No internal provider attached".
Connecting one later grants it to no Restricted Agent: its owner attaches it.
An Agent left with no usable provider still gets the shared CurveBender at its next hello ([connection-presets](connection-presets.md#deployment-preset-curvebender)).
A restricted sub-agent or App keeps the provider its parent gives it, and starts on an In-house Model of it.
A model its create names is refused unless that provider has listed it as in-house, so a provider that cannot be read refuses it.
A grant of a provider that serves no In-house Model is refused, at create and later.
The Agent's model catalog holds only In-house Models and the providers that serve them.
The list its own machine keeps is cut by the same rule, so the [automatic model](harness-config.md) and its harness's models are In-house Models too.
Its pickers and Providers page show only those, with the line "Restricted agent runs internal models only".
It lists only the profiles it can run: their harness is offered to it and every model they name is in-house.

The egress check is what holds the Agent there, since the agent can call a provider without its Model Router:

- A request to api.anthropic.com is refused, and never waits for an approval.
  Every provider that sets Claude Code's env opens that host past any rule, in-house ones included, and Claude Code calls it whenever it starts.
- The hosts of IBM LiteLLM and Curve Bender come from the owner's own Connections of them, granted or not.
  A request to one is checked whichever Connection adds its key.
- On those hosts, only model calls and model lists pass, so LiteLLM's pass-through routes, files and batches are refused.
- A model call passes only when its `model` and each model of its `fallbacks` and `context_window_fallback_dict` are in-house.
- A model call that names a picture, a sound, a video, a file or a remote tool server by its address is refused.
  The provider's own servers would load it, and the address could carry anything.
  The bytes themselves, as `data:` or base64, pass.
- A body the check cannot read whole is refused, and so is one that sets `custom_llm_provider`, `api_base`, `base_url`, `user_config` or `api_key`, which could send the call to another upstream.
- The step runs before the spend check, so a refused call is never booked.

Any other outside host is handled as [What its network reaches](restricted-agent-network.md#what-its-network-reaches) says.

The refusal answers the harness with a provider error, so the chat shows why the turn failed.

### Harnesses

A Restricted Agent runs only a harness whose runtime manifest says `restricted: true`.
The harness lists of its pickers show no other.
A create, a saved chat, channel or schedule choice, a harness setting change and a new session through the ACP relay that names another harness are refused.
A create that names no harness and would start on one that is not offered starts on the install's default harness.

## Guarantees

- A Restricted Agent's model call reaches only an In-house Model, and fails closed when the check cannot tell.
- No model call of a Restricted Agent makes a provider load an address the Agent wrote.
- A Restricted Agent holds no provider that serves no In-house Model.
- A Restricted Agent runs only a harness offered to it.

## Known limits

- A fallback the LiteLLM operator configures on the proxy itself is not in the call, so the check cannot see it.
- A provider API other than Anthropic's is an outside host: an owner who allows one request sends that conversation out.
- A new session's harness check lets the session start when the Agent cannot be read; its model calls are still checked.

## Related

- [restricted-agents](restricted-agents.md): the mark, and what else it constrains.
- [owner-model-catalog](owner-model-catalog.md): the listing the verdict comes from.
- [harness-config](harness-config.md): the pickers and the chat default.
- [web-search-control](web-search-control.md): the switch that makes the gateway send model call bodies.
