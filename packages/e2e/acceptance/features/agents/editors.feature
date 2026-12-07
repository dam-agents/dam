@todo
Feature: An agent's editors
  An owner names editors who help with an agent.
  The agent keeps its one owner, and runs on the owner's budget and connections.

  Rule: An agent an owner shares is listed for each of its editors, naming its owner
  Rule: An editor sees an agent and manages its schedules, as the agent's own key does
  Rule: Everything else on an agent is its owner's alone
  Rule: An editor reaches a shared agent only in the web app, never with the CLI or an API key
  Rule: An editor the owner removes loses the agent at once, even while it is open
