Feature: An agent's sub-agents
  An agent makes sub-agents with the platform's CLI to hand work to, one level deep, and deletes them when they are done.
  A sub-agent is an ordinary agent whose parent is the agent that made it, and its parent never changes.
  A sub-agent never reaches more than its parent through anything an agent does.
  Only the owner, signed in, gives a sub-agent more than its parent holds.

  # A Rule that is skipped as well as marked @wip waits for a later
  # implementation pull request: its steps need calls that land with it.
  # What a parent grants a sub-agent, and what the owner grants it beyond its
  # parent, is in granting.feature.

  Rule: An agent makes sub-agents, one level deep

    Example: builder makes tester
      Given Ada has a running agent called "builder" that makes a sub-agent called "tester" on the platform when it answers
      And Ada has let "builder" make sub-agents
      When Ada sends "Make tester" to "builder"
      Then "tester" is a sub-agent of "builder"

    Example: tester cannot make a sub-agent of its own
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" makes a sub-agent called "helper" on the platform when it answers
      When Ada sends "Make helper" to "tester"
      Then the platform refuses "tester"
      And Ada has no agent called "helper"

    Example: builder cannot make a sub-agent under scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" that makes a sub-agent called "tester" under "scratch" on the platform when it answers
      And Ada has let "builder" make sub-agents
      When Ada sends "Make tester" to "builder"
      Then the platform refuses "builder"
      And Ada has no agent called "tester"

    Example: Ada makes tester under builder
      Given Ada has an agent called "builder"
      When Ada makes a sub-agent called "tester" under "builder"
      Then "tester" is a sub-agent of "builder"

  Rule: A new agent makes no sub-agent until its owner lets it

    Example: builder cannot make tester until Ada lets it
      Given Ada has a running agent called "builder" that makes a sub-agent called "tester" on the platform when it answers
      When Ada sends "Make tester" to "builder"
      Then the platform refuses "builder"
      And Ada has no agent called "tester"

  Rule: A sub-agent starts with the platform's connection as itself when its parent holds it, and with no other connection of its parent's

    Example: tester holds the platform's connection and not builder's weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" that makes a sub-agent called "tester" on the platform when it answers
      And Ada has let "builder" make sub-agents
      And Ada has granted "weather" to "builder"
      When Ada sends "Make tester" to "builder"
      Then "tester" is a sub-agent of "builder"
      And "tester" holds the platform's connection as itself
      And "tester" does not hold the connection "weather"

    Example: tester holds no platform connection when Ada took it from builder
      Given Ada has a running agent called "builder"
      And Ada has taken the platform's connection from "builder"
      When Ada makes a sub-agent called "tester" under "builder"
      Then "tester" does not hold the platform's connection

  Rule: An agent sees itself and its own sub-agents on the platform, and no other agent

    Example: builder sees tester and not scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" answers with the agents it sees on the platform
      When Ada sends "Which agents do you see?" to "builder"
      Then Ada sees "builder" answer with "tester"
      And Ada sees "builder" answer without "scratch"

    Example: tester sees itself and not builder
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" answers with the agents it sees on the platform
      When Ada sends "Which agents do you see?" to "tester"
      Then Ada sees "tester" answer with "tester"
      And Ada sees "tester" answer without "builder"

  Rule: An agent renames and deletes its own sub-agents, and never itself, its parent or a sibling

    Example: builder deletes tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has let "builder" make sub-agents
      And "builder" deletes "tester" on the platform when it answers
      When Ada sends "Delete tester" to "builder"
      Then Ada has no agent called "tester"

    Example: builder renames tester to checker
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has let "builder" make sub-agents
      And "builder" renames "tester" to "checker" on the platform when it answers
      When Ada sends "Rename tester" to "builder"
      Then Ada sees an agent called "checker"

    Example: tester cannot delete itself
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" deletes "tester" on the platform when it answers
      When Ada sends "Delete yourself" to "tester"
      Then the platform refuses "tester"
      And Ada sees an agent called "tester"

    Example: tester cannot delete builder
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" deletes "builder" on the platform when it answers
      When Ada sends "Delete builder" to "tester"
      Then the platform refuses "tester"
      And Ada sees an agent called "builder"

    Example: tester cannot delete its sibling checker
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "builder" has a sub-agent called "checker"
      And "tester" deletes "checker" on the platform when it answers
      When Ada sends "Delete checker" to "tester"
      Then the platform refuses "tester"
      And Ada sees an agent called "checker"

    Example: builder cannot delete probe, a sub-agent of scratch
      Given Ada has an agent called "scratch" with a sub-agent called "probe"
      And Ada has a running agent called "builder" that deletes "probe" on the platform when it answers
      And Ada has let "builder" make sub-agents
      When Ada sends "Delete probe" to "builder"
      Then the platform refuses "builder"
      And Ada sees an agent called "probe"

  Rule: Deleting an agent deletes its sub-agents

    Example: tester goes when Ada deletes builder
      Given Ada has an agent called "builder" with a sub-agent called "tester"
      When Ada deletes "builder"
      Then Ada has no agent called "tester"

  Rule: A parent hands its sub-agent work and reads its answers, and the work runs with what the sub-agent holds

    Example: builder asks tester and reads its answer
      Given Ada has a running agent called "builder" with a running sub-agent called "tester" that answers "Tests pass"
      And "builder" asks "tester" to "Run the tests" on the platform when it answers
      When Ada sends "Ask tester" to "builder"
      Then Ada sees "builder" answer with "Tests pass"

    Example: builder reads the answer tester gave Ada
      Given Ada has a running agent called "builder" with a running sub-agent called "tester" that answers "Tests pass"
      And Ada has an answer from "tester" to "Run the tests" in the chat
      And "builder" reads the last answer of "tester" on the platform when it answers
      When Ada sends "What did tester say?" to "builder"
      Then Ada sees "builder" answer with "Tests pass"

    Example: tester cannot hand work to builder
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" asks "builder" to "Deploy" on the platform when it answers
      When Ada sends "Ask builder" to "tester"
      Then the platform refuses "tester"

    Example: builder cannot hand work to itself
      Given Ada has a running agent called "builder"
      And "builder" asks "builder" to "Deploy" on the platform when it answers
      When Ada sends "Ask yourself" to "builder"
      Then the platform refuses "builder"

  Rule: A parent enters its sub-agent, and an agent never enters itself or its parent

    Example: builder writes a note in tester
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "builder" writes "hello" to "note.txt" in "tester" on the platform when it answers
      When Ada sends "Leave tester a note" to "builder"
      Then "tester" has a file "note.txt" that reads "hello"

    Example: tester cannot write a note in builder
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "tester" writes "hello" to "note.txt" in "builder" on the platform when it answers
      When Ada sends "Leave builder a note" to "tester"
      Then the platform refuses "tester"
      And "builder" has no file "note.txt"

    Example: builder cannot enter itself
      Given Ada has a running agent called "builder"
      And "builder" writes "hello" to "note.txt" in "builder" on the platform when it answers
      When Ada sends "Leave yourself a note" to "builder"
      Then the platform refuses "builder"
      And "builder" has no file "note.txt"

  Rule: A parent puts its sub-agent to sleep, wakes it and restarts it

    Example: builder puts tester to sleep
      Given Ada has a running agent called "builder" with a running sub-agent called "tester"
      And "builder" puts "tester" to sleep on the platform when it answers
      When Ada sends "Stop tester" to "builder"
      Then Ada sees "tester" asleep

  Rule: Only a person enables an agent, so no parent enables a sub-agent a person disabled

    Example: builder cannot enable tester once Ada disabled it
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has disabled "tester"
      And "builder" enables "tester" on the platform when it answers
      When Ada sends "Enable tester" to "builder"
      Then the platform refuses "builder"
      And Ada sees "tester" disabled

  Rule: An editor of an agent is an editor of its sub-agents

    Example: Ben sees tester, a sub-agent of the builder he edits
      Given Ada has an agent called "builder" with a sub-agent called "tester"
      And Ada has named Ben an editor of "builder"
      When Ben looks at the agents
      Then Ben sees "tester", owned by Ada

    Example: Ben makes checker under the builder he edits
      Given Ada has an agent called "builder"
      And Ada has named Ben an editor of "builder"
      When Ben makes a sub-agent called "checker" under "builder"
      Then "checker" is a sub-agent of "builder"

  # The test install allows two sub-agents per agent (helm/values-e2e.yaml), so
  # the Example starts three machines. The server's own tests hold the limit
  # when many creates arrive together.
  Rule: An agent holds at most as many sub-agents as the install allows, ten unless the operator says otherwise

    Example: builder cannot make a third sub-agent where the install allows two
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has let "builder" make sub-agents
      And "builder" has a sub-agent called "checker"
      And "builder" makes a sub-agent called "linter" on the platform when it answers
      When Ada sends "Make linter" to "builder"
      Then the platform refuses "builder"
      And Ada has no agent called "linter"

  Rule: An owner switches what an agent may do on its sub-agents apart from what it may do on itself

    Example: builder cannot make a schedule for tester once Ada switches that off
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" makes a schedule called "nightly" for "tester" on the platform when it answers
      And Ada has switched off managing schedules for "builder" on its sub-agents
      When Ada sends "Schedule nightly for tester" to "builder"
      Then the platform refuses "builder"
      And "tester" has no schedule called "nightly"
