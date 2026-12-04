Feature: API keys
  An owner makes API keys for scripts and other tools.
  An owner key holds its scopes on all of its owner's agents and on the account.
  An agent key holds its scopes on one agent alone, and never reaches the account.

  Rule: An owner key that may read agents reads the owner's agents

    Example: Ada's reading key sees helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" that may "agent:read"
      When Ada looks at the agents with the key "ci"
      Then Ada sees "helper" through the key

  Rule: A key does what its scopes name, and nothing more

    Example: Ada's reading key cannot change an agent
      Given Ada has an agent called "scratch"
      And Ada has an API key called "ci" that may "agent:read"
      When Ada describes "scratch" as "nightly builds" with the key "ci"
      Then Ada is refused as not allowed

    Example: Ada's key that may make agents makes one
      Given Ada has an API key called "admin" that may "agent:create"
      When Ada makes an agent called "scratch" with the key "admin"
      Then Ada sees an agent called "scratch"

  Rule: A key that may manage files puts files in a running agent, and a reading key does not

    Example: Ada's files key puts a file in helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "runner" that may "files:manage"
      When Ada puts a file in "helper" with the key "runner"
      Then the file is in "helper"

    Example: Ada's reading key cannot put a file in helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" that may "agent:read"
      When Ada puts a file in "helper" with the key "ci"
      Then Ada is refused as not allowed

  Rule: A key that may read connections reads them, and does not read agents

    Example: Ada's connections key sees the weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an API key called "audit" that may "credentials:read"
      When Ada looks at the connections with the key "audit"
      Then Ada sees the connection "weather" through the key

    Example: Ada's connections key cannot look at the agents
      Given Ada has an API key called "audit" that may "credentials:read"
      When Ada looks at the agents with the key "audit"
      Then Ada is refused as not allowed

  Rule: An agent key reaches its one agent alone

    Example: Ada's key for helper reads helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" for "helper" that may "agent:read"
      When Ada reads "helper" with the key "ci"
      Then Ada sees "helper" through the key

    Example: Ada's key for helper cannot read scratch
      Given Ada has a running agent called "helper"
      And Ada has an agent called "scratch"
      And Ada has an API key called "ci" for "helper" that may "agent:read"
      When Ada reads "scratch" with the key "ci"
      Then Ada is refused as not allowed

  Rule: An agent key never reaches the owner's account

    Example: Ada's key for helper cannot make an agent
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" for "helper" that may "agent:read"
      When Ada makes an agent called "scratch" with the key "ci"
      Then Ada is refused as not allowed

  Rule: An agent key holds only what a key on one agent may hold

    Example: Ada cannot make a key for helper that reads her connections
      Given Ada has a running agent called "helper"
      When Ada makes an API key for "helper" that may "credentials:read"
      Then Ada is told the key may not hold that scope

  Rule: Deleting an agent revokes every key for it

    Example: Ada's key for scratch stops working once scratch is deleted
      Given Ada has an agent called "scratch"
      And Ada has an API key called "ci" for "scratch" that may "agent:read"
      When Ada deletes "scratch"
      Then the API key "ci" of Ada is revoked

  Rule: A key cannot make or revoke keys

    Example: Ada's key that may make agents cannot make another key
      Given Ada has an API key called "admin" that may "agent:create"
      When Ada makes an API key with the key "admin"
      Then Ada is refused as not allowed

  Rule: A revoked key is refused as if nobody signed in

    Example: Ada's revoked key cannot look at the agents
      Given Ada has an API key called "ci" that may "agent:read"
      And Ada has revoked the API key "ci"
      When Ada looks at the agents with the key "ci"
      Then Ada is refused as not signed in
