Feature: A restricted agent's connections
  A restricted agent holds only the connections the install allows for restricted agents.
  Such a connection opens only the hosts the install names for it.
  A custom MCP server is held only inside the organization, and a tool that sends or changes something always asks the owner.
  On the suite's install a custom header connection to "api.weather.test" is allowed for restricted agents, and one to "api.news.test" is not.
  "postman-echo.com" is inside the organization and "httpbin.org" is not.

  Rule: A restricted agent holds a connection the install allows

    Example: vault holds the weather connection
      Given Ada has a running restricted agent called "vault"
      And Ada has a connection called "weather" to "api.weather.test"
      When Ada grants "weather" to "vault"
      Then "vault" holds the connection "weather"

  Rule: A connection the install does not allow is refused, with the reason

    Example: vault cannot take the news connection
      Given Ada has a running restricted agent called "vault"
      And Ada has a connection called "news" to "api.news.test"
      When Ada grants "news" to "vault"
      Then Ada is refused, because the install does not allow "news" for restricted agents
      And "vault" does not hold the connection "news"

  Rule: A restricted agent is offered only the connections the install allows

    @ui
    Example: Ada is not offered the news connection for vault
      Given Ada has a running restricted agent called "vault"
      And Ada has a connection called "news" to "api.news.test"
      When Ada looks for connections to add to "vault"
      Then Ada is not offered "news" for "vault"

  Rule: A restricted agent holds a custom MCP server only inside the organization

    Example: vault holds the notes server inside the organization
      Given Ada has a running restricted agent called "vault"
      And Ada has an MCP server connection called "notes" at "postman-echo.com"
      When Ada grants "notes" to "vault"
      Then "vault" holds the connection "notes"

    Example: vault cannot take the notes server outside the organization
      Given Ada has a running restricted agent called "vault"
      And Ada has an MCP server connection called "notes" at "httpbin.org"
      When Ada grants "notes" to "vault"
      Then Ada is refused, because "notes" is outside the organization
      And "vault" does not hold the connection "notes"

  Rule: Nobody lets a restricted agent's tool send or change something without asking

    Example: Ada cannot let vault's notes tools write without asking
      Given Ada has a running restricted agent called "vault"
      And Ada has an MCP server connection called "notes" at "postman-echo.com"
      And Ada has granted "notes" to "vault"
      When Ada allows the tools of "notes" that post or change for "vault"
      Then Ada is refused, because "vault" is restricted
