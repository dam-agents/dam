---
name: qi-profile-dam
description: >-
  Product profile for testing DAM — the agent platform — with the quality-inspector agent (helm-k3s engine) — and what a tester should know about DAM from a user's point of view.
  Load when quality-inspector freezes acceptance criteria or writes tests for DAM.
---

# DAM — what a tester needs to know

DAM runs AI coding agents (Claude Code, Codex, Pi, Bob) in isolated environments.
The nested install is a fresh platform at `http://localhost:4444` with four test accounts from `credentials.env` (local accounts of the bundled sign-in service); the suite signs in as the owner.

## Test accounts

DAM has no teams or workspaces: every account owns its own agents, connections, schedules and artifacts, and sees another account's work only through what that account shares (an artifact link, a public agent, a shared connection).

| Role        | Account        | May                                                                                                  |
| ----------- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `OWNER`     | `qa-owner`     | everything a user may, plus the usage analytics report (an inspector)                                |
| `MEMBER`    | `qa-member`    | everything an ordinary user may with their own work; no usage report (a "We are sorry" page)         |
| `INSPECTOR` | `qa-inspector` | what `MEMBER` may, plus the usage analytics report                                                   |
| `OUTSIDER`  | `qa-outsider`  | the same as `MEMBER` — kept apart for checks that someone else cannot see or change the owner's work |

No account sees the Slack workspaces tab in Settings: the QA install sets no Slack app.
Every Settings page still asks `GET /api/slack/install/status` and gets a 404; that is expected (`expected_requests` in `profile.json`), not a defect.
None of them can see, open or change another account's agents, connections, schedules or artifacts unless it was shared with them.
There is no read-only account: any signed-in user may create their own agents, so DAM provides no `VIEWER`.
Builds published before these accounts were added have only `qa-owner`; there another account cannot sign in, so a check that needs one is `blocked` on such a build, never failed.

## Vocabulary a user sees

- **Agent** — a running harness with its own workspace; created from a template or a starter kit, opened in a chat view; it stops on its own when idle and starts again when used.
- **The navigation rail** — expanded by default, with labels; its header carries the install's brand mark, which opens Home, and a *Collapse navigation* chevron beside it.
  Collapsed, the header carries only an *Expand navigation* chevron, always drawn rather than swapped in on hover, and no brand mark or brand text.
  This change opens the rail expanded once in every browser, whatever the person had collapsed before, and their next collapse sticks for that browser.
  While an item is docked on the right of a chat (an artifact, a file, the browser, processes, Git changes), the rail shows collapsed without storing it, and closing the item brings back the rail as it was; *Expand navigation* keeps it expanded until that item closes.
  In the chat's header the agent's avatar and name open the agent menu: *Rename* (a dialog), *Add editors* and *Add to Slack channel* / *Add to Telegram chat* where the installation has them, a divider, *Artifacts* and *File tree*, which open those sections beside the conversation, stacked when both are open, and show a check while open, *Processes* for an agent that has them, *Browser* while the agent's browser has a page open or its panel is open (the command palette's *toggle browser* opens it on a fresh browser), and *Git Changes* once the agent has a repository, a divider, then *Agent settings*, *Disable* (*Enable* on a disabled agent) and *Delete*; an item the viewer may not use is hidden.
  An agent's row in the sidebar and an agent card on Home have an **Agent actions** ⋮ menu: *Rename*, *Add editors*, *Add to Slack channel* and *Add to Telegram chat* where the installation has them, a divider, then *Agent settings*, *Disable* (*Enable* on a disabled agent) and *Delete*, or *Leave* for an agent editor; an item the viewer may not use is hidden.
  *Disable* asks to confirm (“Disable “name”?”), then a toast says where the agent went, with *Undo*; a disabled agent leaves its owner's sidebar and sits on Home under a folding **Disabled** heading, its card white and its avatar grey; for an agent editor it stays in the sidebar under **Shared with me**, its avatar grey, and a click opens its disabled chat without narrowing the sidebar.
  Its chat has no input box: in its place a bar says who disabled it and when, with an *Enable* button.
  Opening one of its sessions, or disabling it while a session is open, shows that disabled chat instead of the session.
  That chat drops the file tree, browser, processes, Git Changes and the new-session cards, and the settings' *Manage* list has *Disable agent* / *Enable agent* too.
  Files and Artifacts start closed for an account that never opened them, and each stays as the account last left it; the processes and the running count (*N running*) open in a panel beside the conversation.
  The notifications bell sits in a thin strip across the top of the chat.
  A new chat's empty message box shows example prompts one after another, with a *Tab* hint; Tab puts the one showing in the box, and the box's placeholder (its accessible name) is still *Message…*.
  The settings dialog's banner shows the agent's avatar, which opens the avatar picker, and its name; its General section starts with the agent's rename and avatar picker.
  The agent menu's *Agent settings*, and *Agent settings* in the **Agent actions** ⋮ menu of an agent's row in the sidebar and of an agent card on Home, open the same dialog over whatever is on screen, with no chat needed behind it.
  The agent's name above a reply, the empty chat's avatar, the assistant greeting's name and the model picker's *Manage providers* open the same dialog; there is no agent settings page, and the dialog has no link to one.
  An old agent link, `/sandboxes/<agent id>/<section>` as in a Slack message, opens the agent's chat with the dialog on that section.
  The dialog lists every section as a title with its summary under it; a section that needs attention has a small orange dot.
  The list scrolls up and down when it does not fit, never sideways.
  The **+** button at the start of the message box (*Add*) opens a menu: *Attach file* (the file picker the box always had), then *Skills*, *Schedules* and *Connections*, each with a count of what the agent has on.
  Each of the three opens a list with *Back* and *Manage* (the same section of the agent's settings): a skill's switch installs or removes it while the agent runs, a recurring schedule's switch pauses or resumes it (a one-time task has none), and the Connections list shows the connections the agent holds, one card per service, each with its ⋯ menu; *Add connection* grants more.
  A schedule's ⋮ menu offers *Run now*, *Edit schedule* and *Delete schedule*, as on the Schedules section.
  *Add source*, *Create schedule* and *Add connection* open the usual dialogs; *Or, describe to create* (skills and schedules) leaves *Create a skill that...* or *Every morning at 9am...* in the box in place of any draft, and sends nothing.
- **Ask <assistant>** — the link under a failure that asks the account's assistant about it, labelled with the install's assistant name (*Ask Dammy*).
  It shows on the error card under a reply whose turn failed, on a crash notice about one agent (out of memory, storage full, stopped answering), on the overlay that says an agent hit an error or is over budget, and on a schedule card whose last result is *Failed* or *Missed* — not on a held, pending or succeeded one, not on a sleeping agent's overlay, and not on the provider-failure card.
  It is there only for the agent's owner, only when the account has an assistant, and never in the assistant's own chat.
  Choosing it opens a new chat with the assistant with the agent, the session or schedule, the time and the first line of the error already in the message box, and sends nothing.
  A crash notice carrying the link stays until it is closed, so *Tab* reaches the link and *Enter* opens the chat as a click does.
- **Starter kit** — a ready setup an agent is created from (connections, schedules, size).
  The Starter kits page and the *Browse starter kits* dialog list the platform team's kits and the users' kits on two tabs, *<brand> team* and *Community*, each with its kit count, under category headings; the search keeps the selected tab and the counts show each tab's matches.
  Above the tabs, a *Featured kits* banner shows the kits the install features, one at a time, with *See details* and a dot per kit; it hides while the search has text.
  A card shows the kit's name, its short description and one tag per connection the kit needs; a community card also names its author, linked to the author's page in a new tab, and a team card names no one.
  The kit's modal says who publishes it: "By" the brand, with a check mark, for the platform team's kits, or "By" a named user, linked.
- **Connection** — a stored credential (model provider, GitHub, Slack…) granted to agents.
- **Schedule** — a task on an agent, recurring or one-time (*At a time*, with a date and time); it runs on its own and starts an agent that stopped while idle.
- **Idle** — what the owner's list of agents says of an agent with nothing to do, whether it still runs or has stopped after the install's idle timeout (5 minutes by default; the UI has no setting for it).
  The UI shows no sleep state and no button to wake an agent: opening an agent's chat, or a page that needs it running, starts it, with a short "starting" wait at most.
  While waiting for an agent to stop, watch only that list: opening its chat starts it.
- **Artifact** — a work product an agent or user publishes, shareable by link.
- **Settings** — API keys, providers, connections, appearance, usage, schedules, about.
- **Experimental features** and **Internal features** — the two levels of pre-release switches, each changing only the account's own flag.
  *Experimental features* is a Settings tab that hides while it has no switch to offer; it holds *Owner requests in Slack* while the install leaves that a switch.
  *Internal features* is a page with no menu entry, opened only by its address, `/settings/internal`; it holds every other switch and the onboarding reset, and the install cannot pin what is on it.
- **Left nav tree** — the internal feature `nav-tree`, off by default, labelled *Left nav tree* on the Internal features page.
  On, the sidebar's Agents, Shared with me and Sessions sections give way to one tree: a group for each agent with its pinned sessions, the last sessions the person wrote in, and an "N more" line; the collapsed rail has one *Agents* flyout instead of two.
  The journeys and helpers test the default nav, so a test leaves the switch off unless the tree is what it checks.
  The browser keeps the last value it read for each user and uses it until the flags load, so the first page load after a change can show the old nav for a moment.
  The assistant is not one of them: every account has it, with no switch anywhere (see *Assistant* below).
- **Restricted agent**: the internal feature `restricted-agents`, off by default, labelled *Restricted agents* on the Internal features page.
  On, the **+** of the Agents section offers a third choice, *Restricted agent*, and a starter kit's page shows a *Security* section with a *Restricted agent* checkbox, disabled for a kit that needs full web access.
  Either path opens *Create a restricted agent?* first; *Create restricted agent* makes the agent, and it then shows a *Restricted* badge beside its name in the chat and in its settings, and a lock in the left nav, for everyone who can open it and whatever their own switch says.
  No setting turns the mark on or off after the create.
  Its Network settings list the hosts inside the organization under *Hosts inside your organization, always trusted*, offer no preset and only *Deny* rules, and its web search control reads *Always on for a restricted agent.*
  A request to an inside host passes without asking; one to any other host waits as a network approval that shows the request's headers and body, with *Allow once* and, in the card's menu, *Deny* only.
  Such an approval is on Home and, with *Network approvals in the chat* on, above the message box, never on a Slack card; a body of 64 KiB or more is refused at once with status 413 and nothing waits.
  The inside hosts are an install setting (`apiServer.insideHosts`), empty by default, so on an install that sets none every host is outside.
- **Sealed artifacts**: the internal feature `sealed-artifacts`, off by default, labelled *Sealed artifacts* on the Internal features page.
  On, every artifact of that account, old versions included, loads nothing from other sites except scripts, styles and fonts from three library hosts, for the owner in the app and for anyone on its share link; the owner's switch decides, never the viewer's.
  An outside image or frame shows as an empty space, and a request, a form post or a jump to another address goes nowhere.
  When the page tried something that was blocked, the artifact panel shows one line above the page: *Some content was blocked because it loads from another site.*, then *Ask the agent to fix it.*, or *Edit the source or upload a fixed file.* for an upload or an artifact whose agent is gone.
  The line belongs to the version on screen and goes away on another version; a page that needs nothing from outside never shows it, and an image artifact never does.
  A share link shows its own line in the bar above the page: *Some content on this page was blocked because it loads from another site.*
  The block happens in the browser before any network, so a test can point a page at any outside address, even with the nested install's closed network.
  A link that a person clicks still opens its site in a new tab.
- **Sentry feature**: the internal feature `sentry`, off by default, labelled *Sentry* on the Internal features page.
  The *Sentry* switch, the *Agent policy* field and the *Company security policy* card described under tool access below all need it: on, on an install with Sentry, an agent's **General** settings offer the switch and the field, and the **Operator** page offers the card.
  Off, none of the three is offered, except that an agent with Sentry already on keeps its switch and its policy field, so its owner can turn it off.
  The feature changes only what is offered: an agent with Sentry on is decided by the same rules whatever the switch on the Internal features page says.
- **DAM connection** — the connection an agent reaches the install through; an account's own, which every new agent holds from its create, acting as itself.
  On the Connections page, and on a card an agent does not hold, its line reads *Agents act as themselves on <brand>*, and adding it to an agent asks no question.
  On an agent's **Connections** its row reads *Acts as itself on <brand>*, or *Acts as you on <brand>* in the warning colour for an agent that was given that before or with the CLI.
  The row has no *Change* button, and the app has no way to change how an agent acts.
  An agent that acts as itself does not raise the "can act as you" warnings on its Connections, People or channel binding.
- **Home** — what changed since the user last looked; agents, usage, spend.
- **Tool-call approval** — an agent's call of an MCP connection's tool whose rule for that agent is *Ask always* or *Ask once* (the rules are set per agent in the *Tool access* dialog, see the Slack Account below).
  A tool set to *Allow* passes at once, with no card; a tool set to *Block* is refused at once, and the agent's reply says the tool is blocked for this agent on that connection, or, where a rule of one operation decided it, names the operation (*the close operation of the tool "issue_write" is blocked*); the approval card names that operation too (*wants to use the close operation of issue_write*).
  *Ask always* asks on every call; *Ask once* asks on the first call, its card says the answer is remembered, and later calls follow the answer with no card (a remembered deny is refused, and the agent's reply says it was denied before) until someone chooses *Ask again* in the *Tool access* dialog.
  It waits as a card in Notifications, behind the bell, which the Home banner *N approvals waiting* opens, in a toast headed *Wants to <action>* (such as *Wants to send a Slack message*) or *Wants to use <tool> on <connection>*, and, with `chat-network-approvals` on, as the same card in every open conversation of the agent.
- **Owner request in Slack** — the experimental feature `slack-owner-requests`, off by default: the owner turns it on with `/dam approvals on` (or the *Owner requests in Slack* switch in Experimental features) and needs a Slack link made with `/dam login`; a link from the DM Bridge's email pairing gets no card and no `/dam approvals` list, and its clicks answer nothing; `/dam approvals` and `/dam approvals on` from it say to run `/dam login` once.
  Without the feature, everything is as before: a Slack-turn request is refused at once and waits in the app, and no card goes out.
  With it, when a person's Slack mention or DM makes an agent need its owner's approval, the request waits instead of being refused: the owner gets a card in their DM with the app, in the workspace of that thread only, and the thread shows a line that the agent asked its owner, with *Don't wait*; the line changes when the agent's tool gives up, and at once after *Don't wait*.
  Once every request of that thread settled (the requests that came while its turn was open), the line names the outcome: *<owner> allowed the step.*, *<owner> denied the step.
  <agent> went on without it.*, *No answer came.
  <agent> went on without the step.* or *<owner> answered some steps.
  <agent> went on without the rest.*; after Stop it reads *The wait ended.*
  A row of the turn card says who waits (*@person waits in the thread for your answer.*, or *A person waits in a thread for your answer.* when the card names several threads), and once nobody waits *<agent> went on without it.
  You can answer until …* or, after *Don't wait*, *@person chose not to wait.
  You can answer until …*.
  An owner with no `/dam login` link in the thread's workspace has the request refused at once, and the agent says to run `/dam login` there.
  A held MCP tool call reaches a linked owner as a row or a card with *Allow once* and *Deny*; a Slack post shows the web's title (*<Agent> wants to post in #channel*) and the message as a code block above the arguments.
  A held network request or web search reaches a linked owner as a row of the turn card or of the background card, where one row holds every request to one host and its *Allow once* and *Deny* answer only the waiting paths the row lists; *Always deny…* and a path rule that restarts the agent's network access ask to confirm.
  A web search whose query looks like it holds personal data or a secret (an email address, a phone number, a card or bank account number, a key, a token, a password) waits for its owner even when the agent's rule is *Always allow web search*: in the web UI and in Slack its approval says *This query looks like it holds …*, the web UI marks the found text in the query, a Slack card shows the kind in brackets in place of the found text, and only *Allow once* and *Deny* are offered.
  A note after a click on a card (*Already answered.*, *That didn't work.
  Try again.*, a rule that says the opposite, *Pick an option or write an answer.*) shows as a line in the card until the card is drawn again; in the `/dam approvals` list it stays private.
  A request answered anywhere else shows its outcome on the card within seconds (*… in the app by <name>*); after the agent went on without the step, an allow posts one reply in each thread that held the request: *@person <owner> allowed the step that <agent> asked for.
  To try again, mention @DAM <agent> in this thread before <time>.
  After that time, the step needs a new approval.* (no time after a rule); it mentions only people who are not the owner, so the owner's own thread gets no reply, and a thread gets none for a request that Stop ended there until the agent asks for it there again; `/dam logout` closes the owner's cards with *Slack was unlinked: answer in the app*.
  A request of a run nobody watches (a schedule fire) reaches the owner in Slack about a minute later, and not while the owner uses the web UI, which tells the server every minute while its tab is visible and used; a Slack-turn request still arrives at once.
  An agent's open network rule for one of its Apps, which waits for the owner, is a row of the agent's background card.
  A harness's permission prompt in a run nobody watches (Bob asks before a write into `~/.bob`, also on Auto) is a row of the agent's background card after a minute, with the call's input, *Answer by …* and a button for each option the harness offered (*Allow once*, *Always allow*, *Deny*, *Always deny*).
  On a person's Slack mention or DM, with the feature on, such a prompt is a row of the turn card at once, with the same buttons, and the thread shows the line: no answer within the hold window reads *Expired: the call was refused*, Stop reads *The turn was stopped*, and *Don't wait* refuses the call at once and reads *The person who asked went on without it*; *Allow all once* never covers it.
  On any other Slack turn, or without the feature, the prompt is refused at once, and a prompt about the platform's own tools is still allowed with no row.
  `/dam approvals` lists, privately, every request that waits for the caller as an owner, with each card's buttons or form (*Nothing waits for you.* when none does; the command menu offers it as *Your approvals* only with the feature on), and works with the feature off too; `/dam approvals off` turns the feature off, so a Slack-turn request is refused at once, and `/dam approvals on` turns it back on.
  The card's title says who wants to do what where: *<Agent> wants to post in <#channel>*, *… reply in a thread in …*, *… schedule a post in …*, *… save a draft in …*, *… send a direct message to <name>*, and for any other tool *<Agent> wants to use <tool>*.
  Under the title is *As you, <account>* or *On <connection>, as you*, and beside it a *Refused in m:ss* countdown.
  A Slack message shows stamps (*Goes out now*, *Goes out <time>*, *Saved as a draft, not sent*, *In a thread*, *Also sent to the conversation*) and the text with Slack's formatting under the sender's name; HTML in a message shows as text.
  A link whose label is not its own address shows the real address after the label in brackets (the whole address up to 40 characters, else the host; the email address for a mailto link); a mention or channel reference shows the id from the message (*@U04PETRA*, *#C123*), never the label written beside it, while *@here* and the like stay.
  Any other tool shows its arguments as names and values; arguments larger than 64 KiB show as cut JSON with *The arguments were cut: …*.
  The buttons are *Allow once* / *Deny* on every card, as on every other approval, and only the title names the action; the next call asks again.
  *Details* opens the connection and the tool, the raw arguments and the note that the answer counts for this call only.
  After the answer the card says what happened, such as *Posted in #launch-team as you*, or that it was not posted and the agent was told.
  The same call sent again while one waits shows as one card with a request count.
- **Assistant** — an ordinary agent the platform makes for every account: it is created under the install's assistant name (Dammy by default) at the account's first signed-in request, and tracked from then on by a small record per account, so it appears in the agent list and the sidebar like any other agent and can be renamed, shared, bound to a channel and deleted as any other agent can.
  The record, not the name, is what makes it the assistant: renaming it keeps it one, and an agent the account makes under the same name is never it — that agent only stops a new one being created, and never opens on the greeting.
  Every account has it: the assistant is not a feature and has no switch anywhere, so a fresh account and an existing one both get Dammy at their next request, and deleting it is the only way to be without one.
  Deleting the Dammy the platform made and confirming the *Onboarding progress* reset makes a new one, unused, unless the account already has an agent under that exact name, matched case-sensitively: the name belongs to whoever holds it, so nothing is made beside it.
  Renaming it does not make a new one, since the record still names it, and the renamed assistant keeps its greeting while it has never been used.
  There is never a numbered second name like "Dammy 2", and no agent is ever renamed to free the name.
  Deleting it is not undone by a reload: a request never makes another once the record names one, so the reset is the way to ask again.
  An assistant that has never sent anything opens its chat with a **greeting** in its own voice — the person's first name, its name and the install's brand, e.g. *Hi Jenna!
  I'm Dammy, your personal DAM agent.* — and under it five labelled **ideas**: *Artifact:*, *Schedule:*, *Knowledge base:*, *Skill:* and *DAM:*.
  A click on an idea fills the message box and sends nothing; the empty box itself hints *Message* and the assistant's name, never an idea's text.
  The avatar the platform's own Agent unlocks plays its celebration on that first landing, once the welcome is closed, beside the message box; an account whose avatars are all seen has none left to unlock, so it plays nothing.
  A person whose assistant has never been used, or who has not closed its **welcome**, lands in its chat instead of Home, whatever it is called; the greeting is gone once it has had a conversation, so a New chat opens on the ordinary new-chat page.
  The welcome is a modal over that first landing, and only that landing: *1 of 3* says what DAM is, *2 of 3* that it is free with the shared CurveBender, *3 of 3* that Dammy is the next step (*1 of 2* and *2 of 2* on an install without the shared CurveBender).
  Its ✕, *Esc* and *Let’s go!* close it, a click outside does not, and its two links open new tabs; the greeting, the celebration and the *Connect an LLM provider* prompt wait until it closes, and it does not come back until the next *Onboarding progress* reset.
  A tester who lands in Dammy's chat at a first sign-in or after that reset closes the welcome before checking anything behind it.
  After the greeting, every chat of the assistant has a collapsed *Try something new* row above the message box: opened, it shows three ideas and *Show all*, without the idea the chat started from.
  No chat shows a CurveBender card above the message box, on Dammy or on any other agent: the welcome's CurveBender step is where a new person reads that it is free.
  The assistant marks **the person's first result** itself once it has actually got them one — a schedule set, an artifact made, a knowledge base saved — and that is what finishes their onboarding: the Get started checklist then counts the task for a schedule or an artifact as done, and the record keeps the kind, what it was and when.
  A knowledge base finishes no checklist item, because the checklist has none for one; the result is recorded all the same.
  The Internal features page (`/settings/internal`, which no menu lists) ends with one **Onboarding progress** card — *Restarts your onboarding.
  Nothing in your account is deleted.* — and one button, the only onboarding reset there is: it asks first, locks every avatar again and starts the Get started checklist over, the assistant's own create task counting as done once its celebration has been dismissed — wait for it and click *Nice* before asserting the checklist, since until then the task is unlocked but unseen.
  The reset also gives the account a first open in its assistant: the welcome and the greeting come back, a Dammy the platform made is reused with its use forgotten, one that is gone is made again when the name is free, and the account is taken to the entry route.
  The assistant can also run a weekly **security check** of the account's whole setup: the internal feature `security-check`, off by default, whose row on the Internal features page (`/settings/internal`) is labelled *Security advisory* and says that the assistant looks for security problems once a week, and that the person chooses how much it checks in the assistant's settings.
  Switching it on adds an ordinary schedule named *Security advisory* to the assistant's schedules, and switching it off removes that schedule; an account with no assistant gets an error and the switch stays off.
  With the feature on, the General section of the assistant's settings, and of no other agent's, shows a *Security advisory* choice: *Off*, *Standard* and *Deep*, each with one short line; it starts at *Standard*, whose line says that the other agents do not run, *Off* removes the schedule, and only *Deep* lets the check run the other agents, which its line says costs what a run of each usually costs.
  When a check found something, one card waits in Notifications, behind the bell, under the assistant's name, headed *Your setup has N security problem(s)*, with one line per problem and a *Review in chat* button that opens the session of that check.
  *Dismiss* hides that card until the next check reports; nothing in the setup changes until the person agrees in that chat, and deleting the schedule takes the card away.

## What the nested install cannot do

- No outbound network from inside the nested cluster beyond the sandbox accounts below and the CurveBender model proxy: real model providers (unless lent, or reached with the instance's CurveBender key, below), Telegram, and any GitHub or Slack other than the sandbox's do not work.
  An AC that needs any of them is `testable: no — external dependency`, unless it only checks that the UI offers or records something.
- **Sandbox accounts** (`sandbox` in `profile.json`, set up at the inspector's onboarding) make two services real, each only when its credentials are set:
  - **GitHub** — one repository of a throwaway organization, `profile.sandbox_github_repo`, and a test GitHub user who owns it.
    An agent reaches it through a **GitHub** connection, made either way a user makes one:
    **Authorize with GitHub** (OAuth, its button *Continue to GitHub*), or a personal access token (Settings → Connections → GitHub → *Connect with a personal access token*, its button *Connect*), whose value is `E2E_SANDBOX_GITHUB_TOKEN` and which may read the repository, write its issues and pull requests, and push and delete branches.
    DAM checks a token when it is saved and shows the test user's login as the connection's account.
    With OAuth the install's GitHub OAuth App is the sandbox's, so the form needs no client ID; DAM opens GitHub's sign-in in a window of its own, which a test cannot drive.
    So never tap *Continue to GitHub* yourself: hand that step to `githubSignIn({ screen, browser, start: () => screen.getByRole('button', /^continue to github$/i).first().tap() })` from `suite/lib/sandbox.ts`.
    It runs the step in a page that opens no window, so DAM signs in in the test's own page, as it does for a browser that blocks pop-ups.
    It then signs in as the test user (password and a fresh authenticator code), passes GitHub's one-time 2FA checkup when GitHub asks for it (a second code), gives the App's consent when GitHub asks, and returns once the browser is back on DAM.
    Called without `start` after DAM has opened its window, it stops with that reason; a walk that stops there was written before this rule, and needs `start`.
    Never drive GitHub's pages yourself, never type a GitHub value in a test, and never open another GitHub page: only the sign-in's own pages are reachable.
    Back on DAM, on an agent's own page, DAM asks at once what that agent reaches through the sign-in: the dialog *What <agent> reaches on GitHub*, whose button *Add to agent* stays off until a choice is made.
    Choose **Full access**: an OAuth App's sign-in cannot be narrowed to repositories, and the test user reaches only the sandbox organization.
    The agent's row for the sign-in then reads *Full access — everything the app can reach on every account*, and *Change* on that row opens the same dialog, with *Save*.
    Back on Settings → Connections, with no agent in view, DAM only says the sign-in is there; give it to an agent on the agent's **Connections**: *Add connection*, then *Add to agent* on the sign-in's card.
    No connection is made from a sign-in any more: the card has no *New connection*, and on Settings → Connections its header says *Used by 1 agent* once an agent holds it.
    An install that had connections made from a sign-in, by an earlier release, lists them under the sign-in's card until DAM turns each into a grant of the sign-in, within the hour; they have no *Edit repositories & permissions* and no *Narrow access*, and can only be removed.
    The connection then shows the test user's login (`sandbox.githubLogin()`) as its account; `sandbox.githubUser()` says whether this instance has the test user.
    A **second test user** (`github2`), a member of the same organization who may write the same repository, signs in through the same App: `githubSignIn({ screen, browser, who: 'second', start })`, its login `sandbox.githubLogin('second')`, its token `E2E_SANDBOX_GITHUB2_TOKEN`, `sandbox.githubUser('second')` whether this instance has it.
    GitHub stays signed in, so each test user signs in from a session of its own: the second from another DAM account's session (say `outsider`) than the first, never after the first in the same one.
    Check what the agent did on GitHub through what DAM and Slack show — its reply, its chat.
    The one exception is a pull request: `sandboxPull(id)` finds the newest one of the sandbox repository whose title holds the run's id (its link, title, state and branch), so an AC that the pull request "appears on GitHub" checks that it is `open`.
    Never read the repository's files or any other GitHub page.
    The agent clones and pushes the sandbox repository over git, and opens the pull request through GitHub's REST API; GitHub's GraphQL endpoint stays closed, so `gh pr create` fails and the agent has to fall back to the REST call — a criterion failed only by that is a model mistake to triage, not a product failure.
  - **Slack** — one channel of a throwaway workspace; DAM's Slack app is installed there and connected at install, so the workspace needs no install flow.
    An agent joins it under the agent's **Channels** → *Add Slack channel*, which opens the dialog *Connect Slack channels*.
    Its picker lists the channels that the signed-in user and DAM's bot are both in, by name, and only for a user who linked their Slack account to DAM.
    With the dialog open, call `connectSlackChannel({ screen })` from `suite/lib/sandbox.ts`: it adds the sandbox channel and taps *Connect*.
    The test person writes and reads there only through `suite/lib/sandbox.ts`: `botUserId()` to mention the agent, `personSays(text, threadTs?)`, `botReplies(ts)`.
    A **second test person** (`slack2`) in the same channel writes with `personSays(text, threadTs?, 'second')`; `sandbox.slack('second')` says whether this instance has it, and `botReplies` never counts either person's post as the agent's.
    The test person's posts count as app posts, and DAM rate-limits bot and app posts per conversation (a channel's top level, or one thread).
    When more than ten of them arrive in one conversation within a minute, DAM drops them there for five minutes and posts one notice that starts with `:pause_button:`; `botReplies` would return that notice as a reply.
    So each request goes in a thread of its own: a root without a mention (`personSays(text)`), then the mention in that thread (`personSays(text, root)`), then `botReplies(root)`.
    A task that should post in Slack gets a thread of its own the same way: the root, then its link (`threadLink(root)`) in the task's prompt, then `botReplies(root)` for the agent's post — a post at the channel's top level would share one count with every other run's posts there and could be dropped.
    A Mock agent answers a Slack mention in the thread with its scripted reply, without a model.
  - **The Slack Account connection** is not a channel: it gives an agent its owner's own Slack, through Slack's sign-in (Settings → Connections → Slack Account).
    Access belongs to each agent, on every MCP connection with a credential (the Slack Account, a custom MCP server with OAuth or a header), and the connect forms ask nothing about it.
    A new grant starts *Read only* on a Slack Account and *Asks before writing* on any other such connection, or stricter where the connection's own mode is stricter; a sub-agent that takes its connections from its parent starts with the parent's access.
    The owner changes one agent's access in the **Tool access** dialog (subtitle *<connection> · for <agent>*), opened from the *Tool access* button on the agent's **Connections** row, or on that agent's line inside the connection's row on the Connections page; the row's menu has no access item.
    The dialog has two groups, *Tools that read* and *Tools that post or change*, each with a count and an *Allow* / *Ask always* / *Ask once* / *Block* control captioned *Default*, *for tools without their own rule, such as tools the server adds later* (its radio group is named *Default for tools that read* or *Default for tools that post or change*); a group opens to its tools, and says how many of them have their own rule, as in *26 of 28 have their own rule*.
    Each tool row has a fifth choice, a radio named *Default (<what it follows>)*, such as *Default (Ask once)*, selected while the tool has no rule of its own (a tool the server added later included); choosing it removes the tool's rule, so it follows its group's *Default*; no row shows an *exception* badge.
    A rule a person set shows *Changed by you · last changed <date and time>* (or the email of whoever changed it), a group's beside its *Default*; a rule from the description shows none, and so do the group rules a new grant starts with until someone picks them.
    On a rule a person set where the agent's description has a rule for the same tool or operation, a *Reset to the description* button (named *Reset <tool> to the description*) puts the description's mode back at once, also where the rule's mode already equals the description's, and *Save* then gives the rule back to the description; no other rule has a Reset.
    A mode the owner picks by hand stays the owner's, also one equal to the description's and also after a click away and back: a later change of the description leaves it.
    If the agent's rules change while the dialog is open, as when its description is written again, *Save* is refused: the dialog stays open, says *The tool access changed since you opened it.
    Review it and save again.*, and then shows the rules as they are now, with the owner's unsaved picks dropped.
    A tool that does several things through its arguments, such as GitHub's `issue_write`, shows *6 operations* under its name; opened, it lists *close*, *reopen*, *assign*, *label*, *edit* and *create*, each with the same control, its *Default* following the tool (*Default (<the tool's rule>)*) until it gets a rule of its own, which counts its tool as one with its own rule.
    An *Ask once* rule with a remembered answer, an operation's included, shows under it *Remembered: Allowed by you on <date>* (or *Denied*, or the email of whoever answered) and *Ask again*, which forgets the answer at once, apart from *Save*.
    The agent's description shows once at the top of the dialog, read-only, in a region named *This agent's description*, with *Show more* when long; no row says where its rule came from.
    On an install with Sentry, the agent's **General** settings show a *Sentry* switch; on, the agent's tool rules are filled in from its description, and again when the description changes, and the rules of the company security policy and of the agent's own policy decide the agent's tool calls; the policies' rules show read-only in its tool access.
    On an install with Sentry, the agent's **General** settings also show an *Agent policy* field (`agent-policy-text`) under the description: the owner writes it in plain language and saves it whole (`agent-policy-save`), each save a new version, *Version N, saved <date> by <email>* (`agent-policy-saved`); under it the rules split from it, each with its clause and *Grants\|Restricts <operations> to the role <roles>.* (`agent-policy-rule-<i>`), or which version's rules apply while a newer save is being split.
    An editor sees the text read-only (`agent-policy-readonly`) with *Only the agent's owner changes its policy.*, and nothing where the owner saved none.
    On an agent with Sentry on, a rule of the whole agent shows once at the top, under *Every tool of this agent*, with a lock: *Company policy · only testers · “<the policy's sentence>” · can't be changed here*.
    A tool or an operation a company rule covers, one of the whole agent included, and that is not blocked (its own rule, its *Default* or its tool's rule, the draft's included), or that a grant opens, shows only a lock button named *Set by the company security policy*; a blocked row no grant opens shows no lock, no company line and keeps its plain radio group name; a row with a rule of its own and no company lock shows the same lock icon, as a button named *Why this rule* (`tool-rule-<tool>-why`, `tool-operation-<tool>-<op>-why`), whose tooltip (`…-why-tooltip`) has a source line, *Agent description · “<its words>”* or *Your setting · last changed <date and time>* (or *<email>'s setting · …*), then in bold *In effect: blocked by this agent's description* or *In effect: asked the first time by your setting*; a row that follows its *Default* shows neither; the lock's tooltip, on hover or focus, reads each distinct sentence once, *Company policy · only testers · “<the policy's sentence>”*, then the row rule's source line where it has one of its own, then in bold what is in effect and what decides it, such as *In effect: a tester, allowed by your setting*, *… asked every time by <email>'s setting*, *… asked the first time by the default for tools that post or change*, *… by issue_write's rule*, or *… allowed by this agent's description*; the description's words show only in a tooltip's source line.
    A company rule is a restrict (*Company policy · only testers*) or a grant (*Company policy · developers or testers may*); a grant shows its lock only on a row it opens, one its own rule does not allow and no person set (a description's rule or a *Default*), and its *In effect* line names it first, such as *In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by this agent's description*; on a row a person set, or one allowed anyway, a grant changes nothing and shows nothing.
    The agent's own policy's rules show the same way, read-only and above the company's: at the top, *Agent policy · only testers · “<its words>” · can't be changed here* (`grant-tool-access-agent-policy-rules-<i>`, above `grant-tool-access-company-rules-<i>`, in the box `grant-tool-access-company`), and in a row's lock tooltip *Agent policy · only testers · “<its words>”* (or *Agent policy · developers may · …* for a grant) before any company line; the lock is then named *Set by this agent's policy*, or *Set by this agent's policy and the company security policy*; a row an agent policy grant opens says *In effect: a developer, allowed by this agent's policy; anyone else, …*; every mode of every row stays choosable.
    On such a row the agent's own radio group is named *Your rule for <tool>* or *Your rule for <tool> <operation>* (other rows keep *<tool>* and *<tool> <operation>*); it stays editable in every direction.
    On an install with Sentry, the **Operator** page shows a *Company security policy* card: the text, *Version N, saved <date> by <email>*, and under it *Rules about who may do what*, each sentence with *Covers <operations>, on <agents>.
    Needs the role <roles>.*; while a newer save is being split it says which version's rules apply.
    The rules have no controls; only the text changes them.
    A rule of its own on a tool the tool list does not name shows in *Tools that post or change* with the badge *not in the tool list* and its control, whose *Default* takes the rule away, and counts like any other.
    A note says a tool the server adds later follows *Tools that post or change*; *Tools listed …* and *Refresh* read the tool list again; the footer has only *Cancel* and *Save*, with no summary.
    On an agent's **Connections** the row shows the name, the account and *Tool access*, with no summary of the access and no warning, and no row of the dialog warns either; the chat's **+** menu still marks a grant that writes without asking.
    On the Connections page the row shows no access of its own: *Used by N agents* opens a list inside the row, one line per agent with its name, its summary and *Tool access*, riskiest first, six at first and then *Show N more* / *Show fewer*; the row carries *N agents write without asking* where that applies.
    A change for one agent never changes another agent's line.
    A custom MCP server with no auth has no tool access, so it shows none.
    A test never drives Slack's own sign-in pages, so a criterion that needs the connection signed in is `blocked — Slack sign-in`, never failed; one that checks only the form, the marks or the dialog stays testable.
  - **Testability limit — Slack account linking.**
    A user links their Slack account only inside Slack: `/dam login` (then a DAM sign-in page), `/dam bind` typed in the channel itself, the **Get started** button the app offers in reply to a DM, or the same **Get started** button on the app's **Home tab**, which a person opens in Slack.
    The test person writes through Slack's API, which cannot send a slash command, read the private reply that carries the button or open the Home tab, and a test never drives Slack's own app.
    So on this install no DAM account has a linked Slack account, and the picker shows only the text that asks the user to run `/dam login`.
    `connectSlackChannel` then throws `SlackNotLinked`.
    A criterion that needs an agent connected to the sandbox channel, and each later criterion that needs that connection, is `blocked — Slack account linking`, never failed.
    A criterion that checks only what the dialog offers (the `/dam login` and `/dam bind` instructions) stays testable.
    When a later build links the owner's account at install, the picker lists the channel and the same test passes with no change.
  - **Cleanup after a pass only**: after the last criterion, `closeSandboxPull(pull)` closes the run's pull request and deletes its branch, and the test deletes its agent; a failed run keeps both for its report.
  - Filing an issue or deciding anything needs a real model.
    Two ways make it testable:
    with `lend_model` on, the test creates an **Anthropic** connection whose key is the lent placeholder (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` in the test's environment), and the agent uses a Claude Code template;
    when the instance credential `E2E_LITELLM_CURVE_BENDER_TOKEN` is set, the test creates the **CurveBender (own key)** provider connection whose key is that value, and the agent uses a real model that key serves.
    With neither, such ACs are `blocked`, naming `lend_model` and `E2E_LITELLM_CURVE_BENDER_TOKEN`.
  - A sandbox whose credentials are not set leaves its ACs `testable: no — external dependency`; so does a second user or person this instance lacks, for an AC that needs two.
- Agents answer through the **Mock** harness template (a scripted mock agent, the profile's `mock_image`), where an agent can run at all (see *Agents run only where* below): it replies "Hello from the mock agent."
  to every prompt and never calls a model.
  An AC about what an agent says or decides is judged only on what the UI shows around that reply; with `mock_image` set empty, an AC that needs an agent to reply or run is `blocked`, not failed.
- The harness templates (Claude Code, Codex, Pi, Bob) boot the default image, which bakes their tools, but no real model provider is reachable (above) unless the instance's CurveBender key is set, so without it an AC about such a harness's own replies is `testable: no — external dependency`; with it, the reply is judged like any other; one that only checks what the UI offers or records for it stays testable either way.
- What a user creates with a free-text field (a schedule's prompt) needs an agent first; the agent's name is itself free text and shows wherever the agent is listed.
  The injection canary therefore names one Mock agent with its text (`canary` in `profile.json`) and deletes it.
- No service mesh: the VM's kernel cannot run Istio, so the nested install runs without it.
  Network isolation between agents is not enforced — an AC that one agent cannot reach or act as another is `testable: no — no mesh`.
- Agents run only where the inspector's VM has `/dev/kvm`: every agent runs as a virtual machine on the owner's VM runner, which needs it.
  `bash "$HOME/scripts/env.sh" status` says `"kvm": true` when the VM has it (the platform that hosts the inspector gives it nested virtualization) and `false` when not.
  With `false`, an agent is created, shown, shared and configured as usual, but none of its sessions starts: DAM reports that it "can't start" because the owner's VM runner cannot be scheduled.
  That message is this limit, not a product failure: an AC that needs an agent to start, reply or run a task (the Mock agent included) is `testable: no — no VM agents`; one that only checks what the UI offers or records stays testable.
  With `true`, that message, or an agent that never reaches running, is a finding like any other.
- In a platform App (`env.sh where` says `environment`) the install is the same, at the same `localhost` address for the tests.
  A build older than `0.0.0-main.9300` or `0.2.24` gets no public addresses there, so a kept App of such a build is no use to a person: release it (`env.sh release <label>`) instead of keeping it, and say so in the report.
- No email, no SSO federation, no real billing.

## Tested elsewhere

DAM's own test suite runs on every change, with the Mock agent and every third party mocked, and keeps these flows true.
A scenario or an exploration uses them as its Given and does not check them again; an issue's criteria are tested whatever this list says.
A flow that needs real Slack, real GitHub, a real model or real time passing is not on it.

- Signing in through the sign-in page and accepting the terms; a link opened before signing in still opens after it.
- Creating a connection with a custom header; recreating a disconnected connection grants it to its agents again.
- Creating a general agent from the sidebar **+** → **General agent**, and a Mock agent with a connection and the default provider.
- Exchanging messages with an agent; a message sent while the agent is still answering keeps each reply under its own message.
- Deleting an inactive and an active session, landing on the right page.
- The sidebar: dragging agents into a new order, sessions newest first, pinning a session above every agent, filtering and deleting a pinned session.
- API keys and their scopes: a manage key creates and deletes agents, an operate key runs them, a read key only looks, and no key manages other keys.
- Network rules for one path, and a waiting network approval shown in the open conversation.
- Sharing a knowledge base.
- Satellites: registering a machine, granting it to an agent, draining and removing it, and seeing it among Connections.
- Slack with a mocked workspace: a channel any member drives, binding and unbinding from the chat, replies to unmentioned messages.
- Connecting a Slack channel picked by name for a user with a linked Slack account, and the refusal of a channel the user is not in.
- An agent that hibernates and wakes, restarts or loses its machine, with its files intact, and a scheduled task's fire reaching it.
- The browser panel showing the user and the agent the same tab; a page the agent opens shows in the chat as a card (its address, "Browser" under it) that opens the panel on it.

## Versions

Builds are chart versions: `0.0.0-main.<n>` after every merge to main, `X.Y.Z` releases.
Candidate `main` = the newest dev chart; baseline `release` = the newest release.
There is no build of a pull request: a change is tested after it merges, in the next `0.0.0-main.<n>`.

## Design

- The words DAM retired are `design.retired_words` in `profile.json`, from its glossary.
  "Sandbox" is still right for the machine an agent runs in (an App, a "sandbox image"), "image" for a picture or what an agent runs, and "shell" in *Bob Shell* or a shell command.
- The UI follows the system's light or dark theme until the user picks one under Settings → Appearance.

## CLI and API

The published CLI is the npm package `@dam-agents/cli` (`dam`).
In a test: install it into `work/suite`, set `DAM_SERVER` to the app URL and `DAM_TOKEN` to an API key the test's setup creates under Settings → API keys; `--json` on every read verb.
The HTTP API takes the same key as a bearer token.

## Channels

`candidate_channel`: `main` (default) \| `release`.
`baseline_channel`: `release` (default) \| `none`.
Releases before `0.2.20` cannot install without the mesh; the `release` channel already picks a later one.
