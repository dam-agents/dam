Feature: A restricted agent's models
  A restricted agent runs only on in-house models, and sees no other model or provider.
  A model of IBM LiteLLM or Curve Bender is in-house when its model info names a vLLM server as its upstream.
  Every model of the shared CurveBender is in-house.

  # Every Rule is skipped as well as marked @wip: the suite's install has no
  # IBM LiteLLM or CurveBender, and the steps need calls that land with the
  # implementation of #6015.

  @skip @wip
  Rule: A new restricted agent runs on the shared CurveBender

    Example: vault starts on CurveBender
      Given Ada has the restricted agents feature turned on
      When Ada makes a restricted agent, known here as "vault"
      Then "vault" runs on the model "cb/rits/thinkingmachines/Inkling-2-Small"

  @skip @wip
  Rule: A restricted agent is offered only in-house models

    @ui
    Example: Ada sees only vault's in-house models
      Given Ada has a running restricted agent called "vault"
      And "vault" holds Ada's IBM LiteLLM provider
      When Ada looks at the models of "vault"
      Then Ada sees the model "ibm/rits/moonshotai/Kimi-K2.5"
      And Ada sees no model "ibm/azure/gpt-5.5"
      And Ada sees that "vault" runs internal models only

  @skip @wip
  Rule: A restricted agent holds no provider that serves only outside models

    Example: Ada cannot give vault her Anthropic provider
      Given Ada has a running restricted agent called "vault"
      And Ada has an Anthropic provider connected
      When Ada grants her Anthropic provider to "vault"
      Then Ada is refused, because "vault" is restricted

  @skip @wip
  Rule: A model call of a restricted agent reaches only in-house models

    Example: vault's call to an outside model of IBM LiteLLM is refused
      Given Ada has a running restricted agent called "vault"
      And "vault" holds Ada's IBM LiteLLM provider
      When Ada asks "vault" to call the model "azure/gpt-5.5" on IBM LiteLLM
      Then Ada sees that "vault" was refused, because "azure/gpt-5.5" is not an in-house model

    Example: vault cannot reach Anthropic's API
      Given Ada has a running restricted agent called "vault"
      When Ada asks "vault" to call "https://api.anthropic.com/v1/messages"
      Then Ada sees that "vault" was refused
      And Ada sees no waiting network approval of "vault"

  @skip @wip
  Rule: A restricted agent is offered only the harnesses that run restricted

    Example: Ada is not offered Copilot for a restricted agent
      Given Ada has the restricted agents feature turned on
      When Ada looks at the harnesses for a restricted agent
      Then Ada is offered "Claude Code", "Codex", "Pi" and "Hermes"
      And Ada is not offered "Copilot"
