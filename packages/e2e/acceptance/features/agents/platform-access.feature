Feature: An agent on the platform
  Every agent holds the platform's own connection, and calls the platform through it with a key of its own.
  With that key the agent acts as itself: it sees itself on the platform and manages its own schedules, and changes nothing else.

  Rule: An agent holds the platform's connection as itself from the start

    Example: scratch acts as itself as soon as Ada makes it
      When Ada makes an agent called "scratch"
      Then "scratch" holds the platform's connection as itself

    @ui
    Example: Ada reads that builder acts as itself
      Given Ada has a running agent called "builder"
      When Ada looks at the connections of "builder"
      Then "builder" holds the platform's connection as itself

  Rule: An agent sees itself on the platform, and no other agent

    Example: builder sees itself and not scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" that answers with the agents it sees on the platform
      When Ada sends "Which agents do you see?" to "builder"
      Then the platform answers "builder"
      And Ada sees "builder" answer with the name of "builder"
      And Ada sees "builder" answer without the name of "scratch"

  Rule: An agent manages its own schedules on the platform, and no other agent's

    Example: builder makes a schedule for itself
      Given Ada has a running agent called "builder" that makes a schedule called "nightly" for itself on the platform when it answers
      When Ada sends "Schedule nightly" to "builder"
      Then the platform answers "builder"
      And "builder" has a schedule called "nightly"

    Example: builder cannot make a schedule for scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" that makes a schedule called "nightly" for "scratch" on the platform when it answers
      When Ada sends "Schedule nightly" to "builder"
      Then the platform refuses "builder"
      And "scratch" has no schedule called "nightly"

  Rule: An agent changes nothing else on the platform as itself

    Example: builder cannot delete scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" that deletes "scratch" on the platform when it answers
      When Ada sends "Delete scratch" to "builder"
      Then the platform refuses "builder"
      And Ada sees an agent called "scratch"

    Example: builder cannot make an agent
      Given Ada has a running agent called "builder" that makes an agent called "minion" on the platform when it answers
      When Ada sends "Make minion" to "builder"
      Then the platform refuses "builder"
      And Ada has no agent called "minion"

  Rule: An owner can take the platform's connection from an agent

    Example: Ada takes the platform's connection from builder
      Given Ada has a running agent called "builder"
      When Ada takes the platform's connection from "builder"
      Then "builder" does not hold the platform's connection
