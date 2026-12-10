Feature: Environments
  An agent creates Environments, sandboxes that run its work for people and agents to open, such as one pull request's build.
  Environments are an experimental feature, off until it is turned on.
  An Environment is a sub-agent of the agent that creates it, and reaches only what its own rules and connections allow.

  @todo
  Rule: An owner finds an agent's Environments among their artifacts, never among their agents

  @todo
  Rule: An Environment opens only for its owner, the agent's editors, and the people and agents named to open it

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
