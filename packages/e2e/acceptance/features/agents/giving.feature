Feature: What an agent gives its sub-agents
  An agent gives its own sub-agents connections, network rules and a spend limit with the platform's CLI.
  Each is a copy no wider than what the agent itself holds at that moment, and the sub-agent's own from then on.
  An agent takes back only what an agent gave, and never changes what it holds itself.
  Only the owner, signed in, gives a sub-agent more than its parent holds.

  # Every Rule here is skipped as well as marked @wip: it waits for the
  # implementation pull request that brings its calls and its steps (#7248).

  @skip @wip
  Rule: An agent gives its sub-agent a connection it holds, and no other

    Example: builder gives tester its weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" gives the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then "tester" holds the connection "weather"
      And Ada sees that "builder" gave "weather" to "tester"

    Example: builder cannot give tester a connection builder does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" gives the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then the platform refuses "builder"
      And "tester" does not hold the connection "weather"

    Example: builder cannot give scratch its weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an agent called "scratch"
      And Ada has a running agent called "builder"
      And Ada has granted "weather" to "builder"
      And "builder" gives the connection "weather" to "scratch" on the platform when it answers
      When Ada sends "Give scratch weather" to "builder"
      Then the platform refuses "builder"
      And "scratch" does not hold the connection "weather"

    Example: builder cannot take a connection for itself
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder"
      And "builder" gives the connection "weather" to "builder" on the platform when it answers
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
      And "builder" gives the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then "tester" asks before each tool call of "weather"

  @skip @wip
  Rule: What a sub-agent was given stays its own when its parent loses it

    Example: tester keeps weather after Ada takes it from builder
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" has given the connection "weather" to "tester"
      When Ada takes the connection "weather" from "builder"
      Then "tester" holds the connection "weather"

  @skip @wip
  Rule: An agent takes back what an agent gave, and nothing the owner gave

    Example: builder takes weather back from tester
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" has given the connection "weather" to "tester"
      And "builder" takes the connection "weather" from "tester" on the platform when it answers
      When Ada sends "Take weather back" to "builder"
      Then "tester" does not hold the connection "weather"

    Example: builder cannot take from tester the connection Ada gave it
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "tester"
      And "builder" takes the connection "weather" from "tester" on the platform when it answers
      When Ada sends "Take weather back" to "builder"
      Then the platform refuses "builder"
      And "tester" holds the connection "weather"

    Example: builder cannot take the only model provider of tester
      Given Ada has a running agent called "builder"
      And "builder" has made a sub-agent called "tester"
      And "builder" takes its model provider from "tester" on the platform when it answers
      When Ada sends "Take the provider back" to "builder"
      Then the platform refuses "builder"
      And "tester" holds a model provider

  @skip @wip
  Rule: Only the owner, signed in, gives a sub-agent more than its parent holds

    Example: Ada gives tester a connection builder does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an agent called "builder" with a sub-agent called "tester"
      When Ada grants "weather" to "tester"
      Then "tester" holds the connection "weather"
      And "builder" does not hold the connection "weather"

    Example: a key of Ada's cannot give tester a connection builder does not hold
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an agent called "builder" with a sub-agent called "tester"
      And Ada has an API key that manages connections
      When that key grants "weather" to "tester"
      Then the platform refuses that key
      And "tester" does not hold the connection "weather"

  @skip @wip
  Rule: An agent lets its sub-agent reach only what the agent's own network rules let through

    Example: builder lets tester read the weather
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed "GET" requests to "api.weather.test" for "builder"
      And "builder" allows "GET" requests to "api.weather.test" for "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then Ada sees "tester" allowed "GET" requests to "api.weather.test"
      And Ada sees that "builder" gave that rule to "tester"

    Example: builder cannot let tester reach a host builder does not reach
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And "builder" allows "GET" requests to "api.weather.test" for "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees no rule of "tester" for "api.weather.test"

    Example: builder cannot let tester send where builder may only read
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed "GET" requests to "api.weather.test" for "builder"
      And "builder" allows "POST" requests to "api.weather.test" for "tester" on the platform when it answers
      When Ada sends "Let tester post the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees no rule of "tester" for "api.weather.test"

    Example: builder cannot let tester reach a host Ada denied builder a part of
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed all requests to "api.weather.test" for "builder"
      And Ada has denied "DELETE" requests to "api.weather.test" for "builder"
      And "builder" allows all requests to "api.weather.test" for "tester" on the platform when it answers
      When Ada sends "Let tester use the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees no rule of "tester" for "api.weather.test"

    Example: builder cannot let tester reach every host
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed all requests to every host for "builder"
      And "builder" allows all requests to every host for "tester" on the platform when it answers
      When Ada sends "Open tester up" to "builder"
      Then the platform refuses "builder"
      And Ada sees no rule of "tester" for every host

    Example: builder cannot let itself reach a host
      Given Ada has a running agent called "builder"
      And "builder" allows "GET" requests to "api.weather.test" for "builder" on the platform when it answers
      When Ada sends "Open the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees no rule of "builder" for "api.weather.test"

  @skip @wip
  Rule: An agent never undoes a network rule the owner set on its sub-agent

    Example: builder cannot allow what Ada denied tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed "GET" requests to "api.weather.test" for "builder"
      And Ada has denied "GET" requests to "api.weather.test" for "tester"
      And "builder" allows "GET" requests to "api.weather.test" for "tester" on the platform when it answers
      When Ada sends "Let tester read the weather" to "builder"
      Then the platform refuses "builder"
      And Ada sees "tester" denied "GET" requests to "api.weather.test"

    Example: builder cannot remove the rule Ada gave tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed "GET" requests to "api.weather.test" for "tester"
      And "builder" removes the rule for "api.weather.test" from "tester" on the platform when it answers
      When Ada sends "Close the weather for tester" to "builder"
      Then the platform refuses "builder"
      And Ada sees "tester" allowed "GET" requests to "api.weather.test"

    Example: builder removes the rule it gave tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has allowed "GET" requests to "api.weather.test" for "builder"
      And "builder" has allowed "GET" requests to "api.weather.test" for "tester"
      And "builder" removes the rule for "api.weather.test" from "tester" on the platform when it answers
      When Ada sends "Close the weather for tester" to "builder"
      Then Ada sees no rule of "tester" for "api.weather.test"

  @skip @wip
  Rule: A connection an agent gives brings only the hosts its giver reaches

    Example: tester reaches the weather host with the connection builder gave it
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And "builder" gives the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then Ada sees "tester" allowed all requests to "api.weather.test"

    Example: tester does not get the host Ada removed from builder
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has granted "weather" to "builder"
      And Ada has removed the rule for "api.weather.test" from "builder"
      And "builder" gives the connection "weather" to "tester" on the platform when it answers
      When Ada sends "Give tester weather" to "builder"
      Then "tester" holds the connection "weather"
      And Ada sees no rule of "tester" for "api.weather.test"

  @skip @wip
  Rule: A host the owner removed from a connection's rules stays removed when the agent's connections change

    Example: the weather host stays removed when Ada grants builder another connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has a connection called "news" to "api.news.test"
      And Ada has an agent called "builder"
      And Ada has granted "weather" to "builder"
      And Ada has removed the rule for "api.weather.test" from "builder"
      When Ada grants "news" to "builder"
      Then Ada sees no rule of "builder" for "api.weather.test"
      And Ada sees "builder" allowed all requests to "api.news.test"

  @skip @wip
  Rule: An agent sets its sub-agent a spend limit no higher than its own

    Example: builder sets tester a lower limit than its own
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has set a daily spend limit of 10 dollars for "builder"
      And "builder" sets a daily spend limit of 2 dollars for "tester" on the platform when it answers
      When Ada sends "Give tester two dollars a day" to "builder"
      Then "tester" has a daily spend limit of 2 dollars
      And Ada sees that "builder" set that limit for "tester"

    Example: builder cannot set tester a higher limit than its own
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has set a daily spend limit of 10 dollars for "builder"
      And "builder" sets a daily spend limit of 20 dollars for "tester" on the platform when it answers
      When Ada sends "Give tester twenty dollars a day" to "builder"
      Then the platform refuses "builder"
      And "tester" has no spend limit of its own

    Example: builder cannot change the limit Ada set for tester
      Given Ada has a running agent called "builder" with a sub-agent called "tester"
      And Ada has set a daily spend limit of 10 dollars for "builder"
      And Ada has set a daily spend limit of 1 dollars for "tester"
      And "builder" sets a daily spend limit of 5 dollars for "tester" on the platform when it answers
      When Ada sends "Give tester five dollars a day" to "builder"
      Then the platform refuses "builder"
      And "tester" has a daily spend limit of 1 dollars

    Example: builder cannot set a spend limit for itself
      Given Ada has a running agent called "builder"
      And "builder" sets a daily spend limit of 100 dollars for "builder" on the platform when it answers
      When Ada sends "Raise your limit" to "builder"
      Then the platform refuses "builder"
      And "builder" has no spend limit of its own
