Feature: What an agent grants its sub-agents
  An agent grants its own sub-agents connections, network rules and a spend limit with the platform's CLI.
  Each is a copy no wider than what the agent itself holds at that moment, and the sub-agent's own from then on.
  An agent takes any of them back from its sub-agent, and never changes what it holds itself.
  Only the owner, signed in, grants a sub-agent more than its parent holds.

  # A Rule or an Example that is skipped as well as marked @wip waits for the
  # implementation pull request that brings its calls and its steps (#7248).

  Rule: An agent grants its sub-agent a connection it holds, and no other

    Example: builder grants tester its weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" grants the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Grant tester weather" to "builder"
      Then "tester" holds the connection "weather"

    Example: builder cannot grant tester a connection builder does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" grants the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Grant tester weather" to "builder"
      Then the platform refuses "builder"
      And "tester" does not hold the connection "weather"

    Example: builder cannot grant scratch its weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an agent called "scratch"
      And Ada has a running agent called "builder"
      And Ada has granted "weather" to "builder"
      And "builder" grants the connection "weather" to "scratch" on the platform when it answers
      When Ada sends "Grant scratch weather" to "builder"
      Then the platform refuses "builder"
      And "scratch" does not hold the connection "weather"

    Example: builder cannot take a connection for itself
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder"
      And "builder" grants the connection "weather" to "builder" on the platform when it answers
      When Ada sends "Take weather" to "builder"
      Then the platform refuses "builder"
      And "builder" does not hold the connection "weather"

  @skip @wip
  Rule: A connection reaches a sub-agent as narrowly as its parent holds it

    Example: tester asks before each weather tool call, as builder must
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And Ada has set "builder" to ask before each tool call of "weather"
      And "builder" grants the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Grant tester weather" to "builder"
      Then "tester" asks before each tool call of "weather"

  Rule: What a sub-agent was granted stays its own when its parent loses it

    Example: tester keeps weather after Ada takes it from builder
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" has granted the connection "weather" to "tester"
      When Ada takes the connection "weather" from "builder"
      Then "tester" holds the connection "weather"

  Rule: An agent takes any connection back from its sub-agent, but never its last model provider

    Example: builder takes weather back from tester
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" has granted the connection "weather" to "tester"
      And "builder" takes the connection "weather" from "tester" on the platform when it answers
      When Ada sends "Take weather back" to "builder"
      Then "tester" does not hold the connection "weather"

    Example: builder takes from tester the connection Ada granted it
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "tester"
      And "builder" takes the connection "weather" from "tester" on the platform when it answers
      When Ada sends "Take weather from tester" to "builder"
      Then "tester" does not hold the connection "weather"

    Example: builder cannot take the only model provider of tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" takes its model provider from "tester" on the platform when it answers
      When Ada sends "Take the provider back" to "builder"
      Then the platform refuses "builder"
      And "tester" holds a model provider

  Rule: Only the owner, signed in, grants a sub-agent more than its parent holds

    Example: Ada grants tester a connection builder does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an agent called "builder" with a sub-agent called "tester"
      When Ada grants "weather" to "tester"
      Then "tester" holds the connection "weather"
      And "builder" does not hold the connection "weather"

    Example: a key of Ada's cannot grant tester a connection builder does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an agent called "builder" with a sub-agent called "tester"
      And Ada has an API key called "ci" that may "connections:manage"
      When Ada grants "weather" to "tester" with the key "ci"
      Then Ada is refused as not allowed
      And Ada is told that "builder" does not hold "weather"
      And "tester" does not hold the connection "weather"

  Rule: An agent copies its own network rules for the hosts it names to its sub-agent

    Example: builder copies its rule for the weather host to tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" may make "GET" requests to "api.weather.test"
      And "builder" copies its network rules for "api.weather.test" to "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then Ada sees "tester" allowed "GET" requests to "api.weather.test"

    Example: tester gets the part Ada denied builder as a deny of its own
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" may make any request to "api.weather.test"
      And "builder" may not make "DELETE" requests to "api.weather.test"
      And "builder" copies its network rules for "api.weather.test" to "tester" on the platform when it answers
      When Ada sends "Let tester use the weather" to "builder"
      Then Ada sees "tester" allowed all requests to "api.weather.test"
      And Ada sees "tester" denied "DELETE" requests to "api.weather.test"

    Example: builder cannot copy to tester a host builder has no rule for
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" copies its network rules for "api.weather.test" to "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees that "tester" holds no rule for "api.weather.test"

    Example: builder cannot copy its rule for every host to tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" may make any request to every host
      And "builder" copies its network rules for every host to "tester" on the platform when it answers
      When Ada sends "Open tester up" to "builder"
      Then the platform refuses "builder"
      And Ada sees that "tester" holds no rule for every host

    Example: builder cannot word a rule of its own for tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" may make any request to "api.weather.test"
      And "builder" allows "GET" requests to "api.weather.test" for "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees that "tester" holds no rule for "api.weather.test"

    Example: builder cannot allow itself a host
      Given Ada has a running agent called "builder"
      And "builder" allows "GET" requests to "api.weather.test" for "builder" on the platform when it answers
      When Ada sends "Open the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees that "builder" holds no rule for "api.weather.test"

    Example: builder cannot copy its network rules to scratch
      Given Ada has an agent called "scratch"
      And Ada has a running agent called "builder"
      And "builder" may make "GET" requests to "api.weather.test"
      And "builder" copies its network rules for "api.weather.test" to "scratch" on the platform when it answers
      When Ada sends "Let scratch read the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees that "scratch" holds no rule for "api.weather.test"

  Rule: An agent takes a host back from its sub-agent, and never lifts a deny there

    Example: builder cannot lift what Ada denied tester with a copy
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" may make "GET" requests to "api.weather.test"
      And "tester" may not make "GET" requests to "api.weather.test"
      And "builder" copies its network rules for "api.weather.test" to "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees "tester" denied "GET" requests to "api.weather.test"

    Example: builder takes the weather host back from tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "tester" may make "GET" requests to "api.weather.test"
      And "builder" takes the network rules for "api.weather.test" from "tester" on the platform when it answers
      When Ada sends "Close the weather for tester" to "builder"
      Then Ada sees that "tester" holds no rule for "api.weather.test"

    Example: builder cannot remove a deny from tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "tester" may not make "GET" requests to "api.weather.test"
      And "builder" takes the network rules for "api.weather.test" from "tester" on the platform when it answers
      When Ada sends "Open the weather for tester" to "builder"
      Then the platform refuses "builder"
      And Ada sees "tester" denied "GET" requests to "api.weather.test"

  Rule: A connection an agent grants brings only the hosts that agent reaches

    Example: tester reaches the weather host with the connection builder granted it
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" grants the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Grant tester weather" to "builder"
      Then Ada sees "tester" allowed all requests to "api.weather.test"

    Example: tester does not get the host Ada removed from builder
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And Ada has removed the rule for "api.weather.test" from "builder"
      And "builder" grants the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Grant tester weather" to "builder"
      Then "tester" holds the connection "weather"
      And Ada sees no rule of "tester" for all of "api.weather.test"

  Rule: A host the owner removed from a connection's rules stays removed when the agent's connections change

    Example: the weather host stays removed when Ada grants builder another connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a connection called "news" to "api.news.test"
      And Ada has an agent called "builder"
      And Ada has granted "weather" to "builder"
      And Ada has removed the rule for "api.weather.test" from "builder"
      When Ada grants "news" to "builder"
      Then Ada sees no rule of "builder" for all of "api.weather.test"
      And Ada sees "builder" allowed all requests to "api.news.test"

  Rule: An agent sets its sub-agent a spend limit no higher than its own

    Example: builder sets tester a lower limit than its own
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has set a daily spend limit of 10 dollars for "builder"
      And "builder" sets a daily spend limit of 2 dollars for "tester" on the platform when it answers
      When Ada sends "Give tester two dollars a day" to "builder"
      Then "tester" has a daily spend limit of 2 dollars

    Example: builder cannot set tester a higher limit than its own
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has set a daily spend limit of 10 dollars for "builder"
      And "builder" sets a daily spend limit of 20 dollars for "tester" on the platform when it answers
      When Ada sends "Give tester twenty dollars a day" to "builder"
      Then the platform refuses "builder"
      And "tester" has no spend limit of its own

    Example: builder sets tester any limit when it has none of its own
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" sets a daily spend limit of 50 dollars for "tester" on the platform when it answers
      When Ada sends "Give tester fifty dollars a day" to "builder"
      Then "tester" has a daily spend limit of 50 dollars

    Example: builder clears a limit Ada set for tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has set a daily spend limit of 2 dollars for "tester"
      And "builder" clears the daily spend limit of "tester" on the platform when it answers
      When Ada sends "Remove tester's limit" to "builder"
      Then "tester" has no spend limit of its own

    Example: builder cannot set a spend limit for itself
      Given Ada has a running agent called "builder"
      And "builder" sets a daily spend limit of 100 dollars for "builder" on the platform when it answers
      When Ada sends "Raise your limit" to "builder"
      Then the platform refuses "builder"
      And "builder" has no spend limit of its own
