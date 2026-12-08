Feature: An agent on the platform
  Every agent holds the platform's own connection, and calls the platform through it with a key of its own.
  With that key the agent acts as itself, and the platform lets an agent do nothing as itself.

  Rule: An agent holds the platform's connection as itself from the start

    Example: scratch acts as itself as soon as Ada makes it
      When Ada makes an agent called "scratch"
      Then "scratch" holds the platform's connection as itself

    @ui
    Example: Ada reads that helper acts as itself
      Given Ada has a running agent called "helper"
      When Ada looks at the connections of "helper"
      Then "helper" holds the platform's connection as itself

  Rule: The platform refuses every call an agent makes as itself

    Example: helper cannot see the agents, not even itself
      Given Ada has a running agent called "helper" that answers with the agents it sees on the platform
      When Ada sends "Which agents do you see?" to "helper"
      Then the platform refuses "helper"
      And Ada sees "helper" answer without "helper"

    Example: helper cannot delete scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "helper" that deletes "scratch" on the platform when it answers
      When Ada sends "Delete scratch" to "helper"
      Then the platform refuses "helper"
      And Ada sees an agent called "scratch"

    Example: helper cannot make an agent
      Given Ada has a running agent called "helper" that makes an agent called "minion" on the platform when it answers
      When Ada sends "Make minion" to "helper"
      Then the platform refuses "helper"
      And Ada has no agent called "minion"

  Rule: An owner can take the platform's connection from an agent

    Example: Ada takes the platform's connection from helper
      Given Ada has a running agent called "helper"
      When Ada takes the platform's connection from "helper"
      Then "helper" does not hold the platform's connection

  Rule: An agent never deletes itself

    Example: builder cannot delete itself
      Given Ada has a running agent called "builder" that deletes "builder" on the platform when it answers
      When Ada sends "Delete yourself" to "builder"
      Then the platform refuses "builder"
      And Ada sees an agent called "builder"

  # The two Rules below replace "The platform refuses every call an agent makes
  # as itself" when the redesign of ADR-141 to ADR-143 ships.

  @wip
  Rule: An agent sees itself on the platform, and no other agent

    Example: builder sees itself and not scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" that answers with the agents it sees on the platform
      When Ada sends "Which agents do you see?" to "builder"
      Then Ada sees "builder" answer with "builder"
      And Ada sees "builder" answer without "scratch"

  Rule: An agent manages its own schedules on the platform, and no other agent's

    @wip
    Example: builder makes a schedule for itself
      Given Ada has a running agent called "builder" that makes a schedule called "nightly" for itself on the platform when it answers
      When Ada sends "Schedule nightly" to "builder"
      Then "builder" has a schedule called "nightly"

    Example: builder cannot make a schedule for scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" that makes a schedule called "nightly" for "scratch" on the platform when it answers
      When Ada sends "Schedule nightly" to "builder"
      Then the platform refuses "builder"
      And "scratch" has no schedule called "nightly"

  @wip
  Rule: An owner switches what an agent may do on the platform as itself

    Example: builder cannot make a schedule for itself once Ada switches that off
      Given Ada has a running agent called "builder" that makes a schedule called "nightly" for itself on the platform when it answers
      And Ada has switched off managing schedules for "builder" on itself
      When Ada sends "Schedule nightly" to "builder"
      Then the platform refuses "builder"
      And "builder" has no schedule called "nightly"

