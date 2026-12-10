Feature: Restricted agents
  A person chooses a restricted agent when they make it.
  The agent stays marked as restricted from then on.

  Rule: A person who turned the feature on makes a restricted agent, and it stays marked

    @ui
    Example: Ada makes a restricted agent
      Given Ada has the restricted agents feature turned on
      When Ada makes a restricted agent, known here as "vault"
      Then Ada sees "vault" marked as restricted

  Rule: A person who did not turn the feature on is offered no restricted agent

    @ui
    Example: Ben is offered no restricted agent
      Given Ben has the restricted agents feature turned off
      When Ben looks at the agents
      Then Ben is offered no restricted agent
