Feature: An agent's editors
  An owner names editors who help with an agent.
  On that one agent an editor works with it as its owner does: talks to it, gives it files, starts and stops it, and manages its schedules.
  What the agent holds and who reaches it stay with its owner.
  The agent keeps its one owner, and runs on the owner's budget and connections.

  Rule: An agent an owner shares is listed for each of its editors, naming its owner

    Example: Ben sees triage, owned by Ada
      Given Ada has an agent called "triage"
      And Ada has named Ben an editor of "triage"
      When Ben looks at the agents
      Then Ben sees "triage", owned by Ada

  Rule: An agent that acts as its owner on the platform is never shared, since each editor could act as the owner too

    Example: Ada cannot name Ben an editor of triage while it acts as its owner
      Given Ada has an agent called "triage"
      And Ada has made "triage" act as its owner on the platform
      When Ada names Ben an editor of "triage"
      Then Ada is refused because "triage" acts as its owner on the platform
      And Ben does not see "triage"

    Example: Ada cannot make triage act as its owner while Ben is its editor
      Given Ada has an agent called "triage"
      And Ada has named Ben an editor of "triage"
      When Ada makes "triage" act as its owner on the platform
      Then Ada is refused because "triage" has Agent Editors
      And "triage" holds the platform's connection as itself

  Rule: An editor works with an agent as its owner does

    Example: Ben makes a schedule on triage
      Given Ada has an agent called "triage"
      And Ada has named Ben an editor of "triage"
      When Ben makes a schedule called "nightly" on "triage"
      Then "triage" has a schedule called "nightly"

    Example: Ben restarts triage
      Given Ada has a running agent called "triage"
      And Ada has named Ben an editor of "triage"
      When Ben restarts "triage"
      Then Ben is not refused

  Rule: The agent's name, what it holds and who reaches it are its owner's alone

    Example: Ben cannot describe triage
      Given Ada has an agent called "triage"
      And Ada has named Ben an editor of "triage"
      When Ben describes "triage" as "nightly builds"
      Then Ben is refused as not allowed

  Rule: An editor reaches a shared agent only in the web app, never with the CLI or an API key

    Example: Ben's key does not find triage
      Given Ada has an agent called "triage"
      And Ada has named Ben an editor of "triage"
      And Ben has an API key called "mine" that may "agents:read"
      When Ben reads "triage" with the key "mine"
      Then Ben is told there is no agent called "triage"

  Rule: An editor the owner removes loses the agent at once, even while it is open

    Example: Ben no longer sees triage once Ada takes him off its editors
      Given Ada has an agent called "triage"
      And Ada has named Ben an editor of "triage"
      When Ada takes Ben off the editors of "triage"
      Then Ben does not see "triage"
