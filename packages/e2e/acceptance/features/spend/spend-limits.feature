Feature: Spend limits
  An owner sets daily limits on what their agents spend on models: for one agent, for all of them together, or on one connection.
  The operator's spend ceiling caps each user's spend for the day, and nothing continues past it.

  Rule: An agent at a spend limit has its model calls refused until the owner continues the limit or the day ends

    Example: helper's model call is refused once its calls reach its limit
      Given Ada has a model provider called "claude"
      And Ada has a running agent called "helper" that has spent nothing today
      And Ada has granted "claude" to "helper"
      And Ada has set a daily spend limit of 1 dollar for "helper"
      And "helper" has made a model call that costs 1 dollar on "claude"
      When Ada sends "Summarise the notes" to "helper"
      Then the model call of "helper" is refused at a spend limit

  @todo
  Rule: Only the owner continues a spend limit, for one more limit's worth that day

  @todo
  Rule: An agent cannot set, change or continue the spend limits that count its calls

  @todo
  Rule: Nothing continues an agent past its owner's spend ceiling until the day ends

  @todo
  Rule: Work nobody watches does not start while its agent is at a spend limit, and whoever waits for it is told why

  Rule: A sub-agent's spend counts against its parent's limit

    Example: tester's model call shows in builder's spend
      Given Ada has a model provider called "claude"
      And Ada has an agent called "builder" with a running sub-agent called "tester"
      And Ada has granted "claude" to "builder"
      And Ada has granted "claude" to "tester"
      And "tester" makes a model call that costs 1 dollar on "claude" when it answers
      When Ada sends "Summarise the notes" to "tester"
      Then Ada sees that "builder" spent 1 dollar today

    Example: tester's model call is refused while builder is at its limit
      Given Ada has a model provider called "claude"
      And Ada has an agent called "builder" with a running sub-agent called "tester"
      And Ada has granted "claude" to "builder"
      And Ada has granted "claude" to "tester"
      And Ada has set a daily spend limit of 1 dollar for "builder"
      And "tester" has made a model call that costs 1 dollar on "claude"
      When Ada sends "Summarise the notes again" to "tester"
      Then the model call of "tester" is refused at a spend limit
