Feature: API keys
  An owner makes API keys for scripts and other tools.
  A key acts as its owner, or as one agent of the owner, and only with the permissions it holds.

  Rule: A user's key may do what its scopes name, on everything its user owns, and nothing more

    Example: Ada's reading key sees helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" that may "agents:read"
      When Ada looks at the agents with the key "ci"
      Then Ada sees "helper" through the key

    Example: Ada's key that may manage schedules makes a schedule on helper
      Given Ada has an agent called "helper"
      And Ada has an API key called "cron" that may "schedules:manage"
      When Ada makes a schedule called "nightly" on "helper" with the key "cron"
      Then "helper" has a schedule called "nightly"

    Example: Ada's key that may manage schedules cannot describe helper
      Given Ada has an agent called "helper"
      And Ada has an API key called "cron" that may "schedules:manage"
      When Ada describes "helper" as "nightly builds" with the key "cron"
      Then Ada is refused as not allowed

    Example: Ada's key that may manage files puts a file in helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "runner" that may "files:manage"
      When Ada puts a file in "helper" with the key "runner"
      Then the file is in "helper"

    Example: Ada's reading key cannot put a file in helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" that may "agents:read"
      When Ada puts a file in "helper" with the key "ci"
      Then Ada is refused as not allowed

    Example: Ada's connections key sees the weather connection
      Given Ada has a connection called "weather" to "api.weather.test"
      And Ada has an API key called "audit" that may "credentials:read"
      When Ada looks at the connections with the key "audit"
      Then Ada sees the connection "weather" through the key

    Example: Ada's connections key cannot look at the agents
      Given Ada has an API key called "audit" that may "credentials:read"
      When Ada looks at the agents with the key "audit"
      Then Ada is refused as not allowed

  Rule: Managing agents is making, changing and deleting them, not choosing how they run

    Example: Ada's key that may manage agents makes an agent
      Given Ada has an API key called "admin" that may "agents:manage"
      When Ada makes an agent called "scratch" with the key "admin"
      Then Ada sees an agent called "scratch"

    Example: Ada's key that may manage agents describes scratch
      Given Ada has an agent called "scratch"
      And Ada has an API key called "admin" that may "agents:manage"
      When Ada describes "scratch" as "nightly builds" with the key "admin"
      Then "scratch" is described as "nightly builds"

    Example: Ada's key that may manage agents cannot change how scratch approves tool calls
      Given Ada has an agent called "scratch"
      And Ada has an API key called "admin" that may "agents:manage"
      When Ada puts the tool approval of "scratch" back to its default with the key "admin"
      Then Ada is refused as not allowed

  Rule: A key for an agent may act on that agent alone, with the scopes it holds there

    Example: Ada's key for helper makes a schedule on helper
      Given Ada has a running agent called "helper"
      And Ada has an API key called "ci" for "helper" that may "schedules:manage" there
      When Ada makes a schedule called "nightly" on "helper" with the key "ci"
      Then "helper" has a schedule called "nightly"

    Example: Ada's key for helper cannot make a schedule on scratch
      Given Ada has a running agent called "helper"
      And Ada has an agent called "scratch"
      And Ada has an API key called "ci" for "helper" that may "schedules:manage" there
      When Ada makes a schedule called "nightly" on "scratch" with the key "ci"
      Then Ada is told there is no agent called "scratch"

  Rule: A key for an agent holds only what an agent may ever do

    Example: Ada cannot make a key for helper that manages its connections
      Given Ada has a running agent called "helper"
      When Ada makes an API key for "helper" that may "connections:manage" there
      Then Ada is told an agent may never hold "connections:manage"

    Example: Ada cannot make a key for helper that manages agents
      Given Ada has a running agent called "helper"
      When Ada makes an API key for "helper" that may "agents:manage" there
      Then Ada is told an agent may never hold "agents:manage"

  Rule: Deleting an agent revokes every key for it

    Example: Ada's key for scratch stops working once scratch is deleted
      Given Ada has an agent called "scratch"
      And Ada has an API key called "ci" for "scratch" that may "agents:read" there
      When Ada deletes "scratch"
      Then the API key "ci" of Ada is revoked

  Rule: No key holds a permission that only a person signed in may use

    Example: Ada cannot make a key that makes API keys
      When Ada makes an API key that may "apiKeys:manage"
      Then Ada is told only a person signed in may use "apiKeys:manage"

    Example: Ada's managing key cannot make another key
      Given Ada has an API key called "admin" that may "agents:manage"
      When Ada makes an API key with the key "admin"
      Then Ada is refused as not allowed

  Rule: A revoked key is refused as if nobody signed in

    Example: Ada's revoked key cannot look at the agents
      Given Ada has an API key called "ci" that may "agents:read"
      And Ada has revoked the API key "ci"
      When Ada looks at the agents with the key "ci"
      Then Ada is refused as not signed in
