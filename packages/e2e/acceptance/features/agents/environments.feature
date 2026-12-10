Feature: Environments
  An agent creates Environments, sandboxes that run its work for people and agents to open, such as one pull request's build.
  Environments are an experimental feature, off until it is turned on.
  An Environment is a sub-agent of the agent that creates it, and reaches only what its own rules and connections allow.

  @todo
  Rule: An owner finds an agent's Environments among their artifacts, never among their agents

  # Waits for the steps that make an Environment and open its addresses as
  # a person signed in on the share host or as an agent with its key; no
  # step of the suite does either yet.
  @skip @wip
  Rule: An Environment opens only for its owner, the agent's editors, and the people and agents named to open it

    Example: Ben, named to open pr-42, opens pr-42 and not pr-43
      Given Ada has a running agent called "builder" with Environments called "pr-42" and "pr-43"
      And Ada has named Ben to open "pr-42"
      When Ben opens the Environments of "builder"
      Then Ben gets into "pr-42"
      And Ben is refused at "pr-43"

    Example: Ben, named to open every Environment of builder, opens each and reads nothing else of builder
      Given Ada has a running agent called "builder" with Environments called "pr-42" and "pr-43"
      And Ada has named Ben to open every Environment of "builder"
      When Ben opens the Environments of "builder"
      Then Ben gets into "pr-42"
      And Ben gets into "pr-43"
      And Ben does not find "builder"

    Example: Jo's agent, named to open pr-42, opens pr-42 and nothing more
      Given Ada has a running agent called "builder" with Environments called "pr-42" and "pr-43"
      And Jo has a running agent called "scout"
      And Ada has named "scout" to open "pr-42"
      When "scout" opens the Environments of "builder"
      Then "scout" gets into "pr-42"
      And "scout" is refused at "pr-43"
      And "scout" does not find "builder" on the platform

    Example: Ben, named to open pr-42, changes nothing of it
      Given Ada has a running agent called "builder" with an Environment called "pr-42"
      And Ada has named Ben to open "pr-42"
      When Ben tries to delete "pr-42"
      Then Ben does not find "pr-42"
      And Ada still has the Environment "pr-42"

  @todo
  Rule: Only a person names who opens an Environment, never the agent that made it

  @todo
  Rule: A person taken off an Environment's list is refused at their next visit

  @todo
  Rule: An Environment is deleted once its expiry passes, unless it is kept until deleted

  @todo
  Rule: A sub-agent makes no Environment

  # Waits for the implementation pull request that brings the steps which
  # make an Environment and send a request from inside it.
  @skip @wip
  Rule: An Environment reaches only the hosts its own network rules allow

    Example: pr-42 reaches the weather host once builder copies it, and not the news host builder also reaches
      Given Ada has a running agent called "builder" with an Environment called "pr-42"
      And "builder" may make "GET" requests to "api.weather.test"
      And "builder" may make "GET" requests to "api.news.test"
      And "builder" copies its network rules for "api.weather.test" to "pr-42" on the platform when it answers
      When Ada sends "Let pr-42 read the weather" to "builder"
      Then "pr-42" reaches "api.weather.test"
      And "pr-42" does not reach "api.news.test"
