Feature: An agent's sub-agents
  An agent makes sub-agents to hand work to, one level deep, and removes them when they are done.
  A sub-agent belongs to the agent that made it, and never reaches more than that agent through anything an agent does.
  Only the owner, signed in, gives a sub-agent more than its parent holds.

  # Every Example here waits for the step that lets an agent make sub-agents
  # with its own key (ADR-141 and ADR-143). Nothing can make a sub-agent where
  # the suite runs yet, so they are skipped as well as marked @wip.

  @skip @wip
  Rule: An agent makes sub-agents, one level deep

    Example: builder makes tester
      Given Ada has a running agent called "builder" that makes a sub-agent called "tester" on the platform when it answers
      When Ada sends "Make tester" to "builder"
      Then "tester" is a sub-agent of "builder"

    Example: tester cannot make a sub-agent of its own
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" makes a sub-agent called "helper" on the platform when it answers
      When Ada sends "Make helper" to "tester"
      Then the platform refuses "tester"
      And Ada has no agent called "helper"

  @skip @wip
  Rule: An agent deletes its own sub-agents, and never itself or any other agent

    Example: builder deletes tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" deletes "tester" on the platform when it answers
      When Ada sends "Delete tester" to "builder"
      Then Ada has no agent called "tester"

  @skip @wip
  Rule: A parent gives a sub-agent only what the parent holds, never wider

    Example: builder gives tester its weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" that holds "weather", with a sub-agent called "tester"
      And "builder" gives "tester" the connection "weather" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then "tester" holds the connection "weather"

    Example: builder cannot give tester a connection it does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" gives "tester" the connection "weather" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then the platform refuses "builder"
      And "tester" does not hold the connection "weather"

  @skip @wip
  Rule: An owner switches what an agent may do on its sub-agents apart from what it may do on itself

    Example: builder cannot make a schedule for tester once Ada switches that off
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" makes a schedule called "nightly" for "tester" on the platform when it answers
      And Ada has switched off managing schedules for "builder" on its sub-agents
      When Ada sends "Schedule nightly for tester" to "builder"
      Then the platform refuses "builder"
      And "tester" has no schedule called "nightly"

  @skip @wip
  Rule: A parent hands a sub-agent work, which runs with what the sub-agent holds

    Example: builder asks tester and reads its answer
      Given Ada has a running agent called "builder" with a running sub-agent called "tester" that answers "Tests pass"
      And "builder" asks "tester" to "Run the tests" on the platform when it answers
      When Ada sends "Ask tester" to "builder"
      Then Ada sees "builder" answer with "Tests pass"
