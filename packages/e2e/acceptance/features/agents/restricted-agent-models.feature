Feature: A restricted agent's models
  A restricted agent runs only on in-house models, and sees no other model or provider.
  A model of IBM LiteLLM or Curve Bender is in-house when its model info names a vLLM server as its upstream.
  Every model of the shared CurveBender is in-house.

  # Every Rule is skipped as well as marked @wip: the suite's install has no
  # IBM LiteLLM or CurveBender, and the steps need calls that land with the
  # implementation of #6015.

  @skip @wip
  Rule: A new restricted agent starts on the first in-house provider its owner can use

    Example: vault starts on the shared CurveBender
      Given Ada has the restricted agents feature turned on
      When Ada makes a restricted agent, known here as "vault"
      Then "vault" runs on "Inkling Small 2" of the shared CurveBender

    Example: Ada's own CurveBender stands in for the shared one
      Given the install has no shared CurveBender
      And Ada has her own CurveBender and an Anthropic provider connected
      When Ada makes a restricted agent, known here as "vault"
      Then "vault" runs on an in-house model of Ada's own CurveBender

    Example: Ada's IBM LiteLLM stands in when she has no CurveBender
      Given the install has no shared CurveBender
      And Ada has an IBM LiteLLM provider connected
      When Ada makes a restricted agent, known here as "vault"
      Then "vault" runs on an in-house model of Ada's IBM LiteLLM

  @skip @wip
  Rule: The owner's default for new agents counts when it is in-house

    Example: vault starts on Ada's in-house default
      Given Ada's default for new agents is "DeepSeek V4.1 Flash" of her own CurveBender on Pi
      When Ada makes a restricted agent, known here as "vault"
      Then "vault" runs on "DeepSeek V4.1 Flash" of Ada's own CurveBender

    Example: vault does not start on Ada's Anthropic default
      Given Ada's default for new agents is an Anthropic model on Claude Code
      When Ada makes a restricted agent, known here as "vault"
      Then "vault" runs on "Inkling Small 2" of the shared CurveBender

  @skip @wip
  Rule: A restricted agent with no in-house provider says so, and its owner attaches one

    @ui
    Example: Ada has only an Anthropic provider
      Given the install has no shared CurveBender
      And Ada has an Anthropic provider connected
      When Ada makes a restricted agent, known here as "vault"
      Then Ada sees "No internal provider attached" in the chat of "vault"
      And Ada is offered no Anthropic provider for "vault"

    Example: A provider connected later is not attached by itself
      Given Ada has a restricted agent called "vault" with no provider
      When Ada connects her own CurveBender
      Then "vault" holds no provider

  @skip @wip
  Rule: A restricted agent shows no model or provider outside the organization

    @ui
    Example: Ada sees nothing of her Anthropic provider in vault
      Given Ada has an Anthropic provider connected
      And Ada has a running restricted agent called "vault"
      When Ada looks at the models of "vault"
      Then Ada sees no Anthropic model
      And Ada is offered no Anthropic provider for "vault"
      And Ada sees that "vault" runs internal models only

  @skip @wip
  Rule: Nobody gives a restricted agent a provider with no in-house model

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
      When Ada asks "vault" to call a model of IBM LiteLLM that is not in-house
      Then Ada sees that "vault" was refused, because that model is not in-house

    Example: vault cannot reach Anthropic's API
      Given Ada has a running restricted agent called "vault"
      When Ada asks "vault" to call "https://api.anthropic.com/v1/messages"
      Then Ada sees that "vault" was refused
      And Ada sees no waiting network approval of "vault"

  @skip @wip
  Rule: A restricted agent is not offered a harness that cannot run restricted

    Example: Ada is not offered Copilot for a restricted agent
      Given Ada has the restricted agents feature turned on
      When Ada looks at the harnesses for a restricted agent
      Then Ada is not offered "Copilot"
