# A user's full day: from login to a scheduled Slack message

## AC-1 — the owner creates an agent

Given a fresh platform and the owner signed in through its sign-in page, with the welcome that opens over the assistant's chat at the first sign-in closed by its ✕
When they create an agent from a Claude Code template with a model connection, named with this run's id
Then the agent is listed among the owner's agents under that name

## AC-2 — the agent is connected to GitHub through the sign-in

Given that agent
When the owner connects GitHub with Authorize with GitHub, signs in as the sandbox test user, gives the connection full access, and grants it to the agent
Then the agent's settings show the GitHub connection with the sandbox test user's account

## AC-3 — the agent opens a pull request asked for in its chat

Given that agent with the GitHub connection
When the owner asks it in its chat to add a file named with this run's id to the sandbox repository and open a pull request titled with this run's id
Then within ten minutes the chat shows a link to a pull request of the sandbox repository, and that pull request is open on GitHub with the run's id in its title

## AC-4 — the agent is connected to the Slack channel

Given that agent, and the owner's Slack account linked to the test person
When the owner picks the sandbox Slack channel by name and connects the agent to it
Then the agent's settings show the Slack channel as connected

## AC-5 — the agent goes idle before its task

Given that agent, which stops after the install's idle timeout, and a new thread the test person started in the sandbox Slack channel for this run
When the owner schedules a one-time task fifteen minutes from now that tells the agent to post a short status of that pull request in that thread, and then leaves the platform alone
Then before the scheduled time the agent is shown as Idle in the owner's list of agents, with no sleep state and no button to start it

## AC-6 — the scheduled task posts to Slack with nobody watching

Given that scheduled task and the agent idle
When the scheduled time passes with nobody using the platform
Then within ten minutes of it a message from the agent appears in that Slack thread with a link to that pull request
