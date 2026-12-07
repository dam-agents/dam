# A user meets their assistant

## AC-1 — the first sign-in gives the account an assistant, with no switch to find

Given a fresh platform and the owner signed in for the first time
When they look at their agent list
Then Dammy is there as an ordinary agent, with its own avatar
And it holds the *DAM connection*, which its Connections page lists as *Acts as you on DAM*
And neither Settings → Experimental features nor Settings → Internal features offers a row for the assistant or for the DAM connection

## AC-1b — every other agent holds the DAM connection as itself

Given that account with another agent of theirs, made after the assistant
When they open that agent's Connections page
Then it lists *DAM connection*, which reads *Acts as itself on DAM*, with no *Change* button
And its ⋯ menu offers *Remove from this agent*
And the API keys settings show a key of that agent's own, marked with the agent's id

## AC-1c — the first landing opens the welcome, once

Given that account, on an install that provides the shared CurveBender, whose assistant has never been used and whose welcome nobody closed
When the owner signs in again
Then they land in Dammy's chat, and a welcome opens over it
And the chat behind it is empty: no greeting, no avatar-unlock celebration and no *Connect an LLM provider* prompt
And the welcome reads *1 of 3*, *Build AI teammates without code!* and *Talk to DAM in natural language to create custom AI agents that learn how you work.*
And it lists three features, each a bold title and a line: *Agents in Slack DMs and team channels* (*Slack agents watch channels, answer questions, triage issues, schedule meetings, and organize team knowledge.*), *Safe, secure, private* (*Each agent remembers and maintains separate files, skills, and tools.
Your credentials stay private.*) and *Works on a schedule* (*Automate daily or weekly tasks that will run with your laptop closed.*)
And its one button, *Next*, has the keyboard focus, not the ✕
When they click *Next*
Then it reads *2 of 3*, *DAM is free to use with IBM-hosted open-source models in CurveBender* and *No bill for you or your manager, no token limits, and no API key needed.
Change providers in Settings.*, with a row *What can’t I use CurveBender models for?* and the buttons *Back* and *Next*
When they click *Settings*
Then Settings › Providers opens in a new browser tab, and the welcome stays on *2 of 3*
When they click the row
Then CurveBender's model usage guidance opens in a new browser tab, and the welcome stays on *2 of 3*
When they click outside the welcome
Then nothing happens
When they click *Back*, then *Next* twice
Then it reads *3 of 3*, *Let’s set up your first AI teammate* and *Dammy is your personal assistant.
It learns your role, your projects, and what matters in your daily work so it can pick up tasks you hand off.*, with *Back* and *Let’s go!*
When they click *Let’s go!*
Then the welcome closes, and the chat behind it opens on the greeting of AC-2, then plays the celebration
When they reload the app at its root address
Then the welcome does not open again
And the ✕ and the *Esc* key close it at any step in the same way, and it does not come back after either
And on an install without the shared CurveBender the welcome has two steps, *1 of 2* and *2 of 2*, without the CurveBender step, and the *Connect an LLM provider* prompt opens only after it closes

## AC-2 — the assistant's first chat opens on its greeting

Given that account, whose assistant has never been used
When the owner signs in again
Then they land in Dammy's chat rather than on Home, under the welcome of AC-1c while nobody has closed it
When they close the welcome, or find it already closed
Then the chat opens with a message from the assistant, its avatar and name above it, reading *Hi <the owner's first name>!
I'm Dammy, your personal DAM agent.*, and it names no model provider and no place to change one
And below that message stands *I learn how you work, one task at a time.
Pick one to try, or ask me anything.*
And under the message sit five full-round pills, each labelled in bold: *Artifact:* Make my next PowerPoint deck the way I make them, *Schedule:* Do competitive research over night, the way I do it, *Knowledge base:* Learn my project so I can ask questions, *Skill:* Learn how my team writes tickets, then take it over, and *DAM:* I have a question about DAM:
And the message box under them hints *Message Dammy*, not one of the ideas
And the avatar-unlock celebration plays beside the composer, reading *You unlocked your first agent avatar!*
It's now your new agent's avatar.
Finish the checklist to unlock more.\*, with a *Nice* button

## AC-3 — a pill fills the message box and sends nothing

Given that greeting
When the owner clicks the *Artifact:* pill
Then the message box holds *Make my next PowerPoint deck the way I make them*, with the cursor at its end, and nothing was sent
And the message box holds no kind label: not *Artifact:* and no other pill's label
And the greeting is still on screen

Given that greeting again
When the owner clicks the *DAM:* pill
Then the message box holds *I have a question about DAM:*, ready for the owner to type their question after it, and nothing was sent

## AC-4 — the greeting does not come back once the assistant was used

Given that greeting, with its text in the message box
When the owner sends it and the assistant replies
Then the conversation is listed in the sidebar
And above the message box a collapsed *Try something new* row is shown; opened, it offers every idea but the one whose text the sent message started with
When they open a new chat on Dammy
Then the chat opens on the ordinary new-chat page, with the agent's large avatar and *Send a message to begin.*
And the empty message box shows example prompts one after another, each with a *Tab* hint, in place of a first task
And no greeting is shown, and no idea pills are under the cards for opening a new session elsewhere
And above the message box a collapsed *Try something new* row is shown
When they open it
Then it shows three idea pills and *Show all 5*, and a pill fills the message box without sending

## AC-5 — the assistant is an ordinary agent

Given Dammy in the owner's list
When the owner opens its Manage section
Then Restart and Delete are offered as they are on any other agent, and its name can be edited from its identity
When they rename it and open Settings → Internal features
Then the *Onboarding progress* card at the bottom of the page still offers its reset, and neither Settings tab offers a switch for the assistant

## AC-6 — the Onboarding progress card takes the account back to a first open

Given that account with the assistant used
When the owner clicks *Reset onboarding progress* on the *Onboarding progress* card at the bottom of the Internal features page (`/settings/internal`)
Then one confirm asks first, saying that every avatar locks again, that agents keep theirs and that nothing in the account is deleted
When they confirm
Then the app goes to its entry route and lands them in Dammy's chat, where the welcome of AC-1c opens again at *1 of 3*
When they close it
Then the chat opens on the greeting again
And the avatar-unlock celebration plays beside the composer again, as it did at the first open
When they click its *Nice*, and only then
Then the Get started checklist counts one task of eight — Create your first agent — as done, its avatar unlocked and seen
And the assistant's earlier conversations are still in the sidebar

## AC-7 — the same card gives Dammy back when the account has none

Given that account, whose Dammy the owner has deleted
When they confirm the *Onboarding progress* card's reset
Then a new agent named Dammy is in their agent list, unused, and the app lands them in its chat under the welcome
And once they close the welcome, the chat opens on the greeting

## AC-8 — the same card reuses the agent the platform made, renamed or not

Given that account, where the owner renamed Dammy to *Research helper* and used it
When they confirm the *Onboarding progress* card's reset
Then no new agent is made, and the account lands in *Research helper* under the welcome
And once they close the welcome, the chat opens on the greeting
When instead they rename it away and make an agent of their own called *Dammy*, then confirm the card's reset
Then no new agent is made either, and the account does not land in the one they made: it is theirs, not the assistant's

## AC-9 — a new account meets Dammy without asking for one

Given the same install, and an account that has never opened a settings page
When the owner signs in for the first time
Then Dammy is already in their agent list and their first landing is its chat, under the welcome of AC-1c
When they close the welcome
Then the chat opens on the greeting
And the celebration beside the composer plays before they have done anything else

## AC-10 — deleting the assistant deletes it

Given that account with Dammy used
When they delete Dammy and sign in again
Then Dammy is not in their agent list, and no greeting and no landing are shown
And no confirm is asked and nothing is made again
And the *Onboarding progress* card's reset is what gives them a new one

## AC-11 — the platform makes one only when the name is free, and keeps the one it made

Given a fresh account
When the owner signs in for the first time
Then Dammy appears in their agent list
When they delete it and sign in again
Then no new Dammy appears: the record still names the one they deleted
When they confirm the *Onboarding progress* reset
Then a new Dammy appears, unused
When instead they rename Dammy to *Research helper* before confirming the reset
Then no new agent appears: *Research helper* is still the assistant
And its chat greets them for as long as it has never been used
And no agent is ever named *Dammy 2*

## AC-12 — an agent the owner made under the name is never the assistant

Given an account whose Dammy the owner deleted, and an agent of their own called *Dammy*
When they sign in again
Then no second agent appears for that name, and their own Dammy opens on the ordinary new-chat page with no greeting
And their next sign-in lands on Home rather than in that chat
When they rename their own Dammy away and confirm the reset
Then the platform's Dammy appears, unused, and greets them

## AC-13 — the CurveBender notice shows in the assistant's chat like in any other

Given an install that provides the shared CurveBender, and an account whose first agent is the assistant, with its welcome closed (AC-1c)
When the owner opens a new chat on Dammy
Then the greeting opens that chat, because the assistant has never been used
And the CurveBender notice stands above the composer, in the *set up* variant, because the assistant starts on the shared CurveBender
And its *Use a different provider* link opens the model picker
When they send a message there and open a new chat on Dammy again
Then that chat opens on the ordinary new-chat page, and still shows the notice
When an account that had agents before Dammy opens a new chat on one of them
Then the notice is shown there too, and on that account's Dammy's new chat as well
When either account resets its onboarding, or Dammy is deleted and made again
Then the notice is unchanged in every new chat, since it no longer looks at the account at all
When the owner clicks the notice's ✕ and reloads
Then it stays hidden in every new chat of that browser, on Dammy and on every other agent alike — every step above assumes a notice nobody dismissed

## AC-14 — the assistant marks the person's first result, and onboarding is done

Given that account in Dammy's chat, with the Get started checklist showing *Create your first agent* done
When the owner asks Dammy for a weekly status schedule, it sets one, and Dammy reports it as its first result
Then the Get started checklist counts *Schedule a recurring task* as done, without a celebration
And what the onboarding recorded is that schedule, and when it was reached
When the owner then asks for an artifact and Dammy reports that too
Then nothing about the recorded first result changes: it is still the schedule, and it is still counted once
When the owner asks Dammy to save something as a knowledge base, and it reports that as well
Then nothing changes either, since a knowledge base is not the first result any more
When the owner restarts their onboarding from the Onboarding progress card
Then the recorded first result is gone, and a later one is recorded as if it were the first

## AC-15 — a starter idea reaches a result in at most three questions

Given that account's greeting, on an install that provides the shared CurveBender
When the owner clicks the *Artifact:* pill and sends it
Then Dammy asks for a small sample of their own decks to upload or paste, and never asks them to connect a tool, an account or a provider
When they upload one and answer what Dammy asks
Then Dammy shows what it learned and asks whether it got it right
And it makes the deck after at most three questions in all, counting the ask for the sample and that check
