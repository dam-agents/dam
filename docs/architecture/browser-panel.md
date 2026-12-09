# Browser panel

Last verified: 2026-12-08

The **Browser Panel** lets a user see and use a web app their Agent runs, from a panel beside the chat.
It may be a dev server or a whole nested platform, with no SSH port-forwarding.
The app never runs in the user's browser: a Chromium inside the Agent's machine loads it, and the panel shows that browser's screen as video.
The panel shows only on an Agent that requires named connections, which a new Agent does by default.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/browser-panel-path.dark.svg">
  <img src="../diagrams/browser-panel-path.light.svg" alt="The panel watches the browser's state through the api-server and the agent-runtime, which follows Chromium's tabs; its stream socket is admitted by the api-server and relayed through the runtime to the Selkies stream server">
</picture>

## Why a remote browser

Whatever an Agent serves is untrusted: the Agent runs arbitrary code and can be steered by anything it reads.
Served into the user's browser, that code would need an origin of its own, or it could act as the user against the API.
It would also need a separate origin per Agent and port, or one Agent's app could read another's storage.
That takes wildcard DNS, certificates and routing that installs do not have.
Rendering inside the machine needs none of it.

It also removes the framing problems.
The app is never framed, so an app that forbids framing renders, and its sign-in redirects stay inside the machine.
The cost is fidelity: the screen arrives as compressed video, and each input takes a round trip before its effect shows.

## How it works

### One browser

The panel shows **the browser agent-browser drives**.
The image sets agent-browser's defaults to one headed Chromium on the machine's virtual display, with sound, on a profile in the Agent's home.
So every plain `agent-browser` command, the Agent's and the runtime's, runs on that one browser.
The user watches what the Agent does and shares its sign-ins, and the Agent sees what the user does.
An Agent that asks agent-browser for a session or profile of its own gets a browser the panel does not show, and its instructions say not to.

Chromium is launched with its automation report turned off, so pages do not see an automated browser and refuse the user's clicks.
The DevTools port stays open, so the Agent and the panel still control the browser.
A site may still tell the browser apart by other signs.

The browser is quiet in the background.
A managed policy and launch switches turn off its own calls to Google's services, such as sync, translation, search suggestions and component updates.
Each such call would otherwise be egress held for the user's approval, though no page asked for it.
The price is that the browser gets no security data updates, so Safe Browsing's lists age.

### Tabs

The one browser has tabs, and the panel shows them in a tab bar across its top, from the first tab on, with the new-tab button after the last one.
The address row under it holds back, forward and the address, with reload inside the address box.
The user selects, opens and closes tabs there.
A tab the Agent or a page opens, selects or closes shows in the bar as Chromium reports it.

The tab on screen is the **active tab**, and the user and the Agent share it both ways.
A tab the Agent brings to the front comes on screen.
A tab the user selects becomes the Agent's tab too, so the Agent's next command acts on the page the user sees.
Every tab is known by Chromium's own id, never by its position, so an action on a tab that has closed is refused rather than run on another one.
The tab list is the browser's, never the panel's: a panel that reconnects is sent the tabs as they are.

### The display

`platform-display` is the display stack inside the machine.
It runs a virtual X display, a window manager that keeps every window full-screen, PipeWire for sound, and [Selkies](https://github.com/selkies-project/selkies), a stream server for Linux displays.
agent-runtime starts it on first use, or shortly after the machine is up, so it does not slow the machine's start.
When any part dies the whole stack exits, and agent-runtime starts it again with a growing delay.

Selkies captures the screen, encodes it as VP8, and sends it over a WebSocket to its web client in the panel.
The client sends pointer and keys back as X input.
The display takes the panel's size, so the page lays out at that size, and the Agent's screenshot pixels match the panel's.
Sound travels on the same socket.

The web client is Selkies' own, served by the api-server from the same origin as the app.
Only its socket reaches the Agent.
No code from the machine runs on the platform's origin.

### The path

The panel uses two connections, as the picture shows.

1. **The control** is the runtime's `browser` procedures, on the same agent connection the UI uses for files and sessions.
   One supervisor in agent-runtime serves every panel.
   It launches the browser if it is not running, follows its tabs over the DevTools Protocol, and runs the toolbar's actions directly on the tab they name.
   It relaunches a browser that is gone or stops answering, while the panels stay connected and show its state.
2. **The stream** is one more agent relay beside chat, terminal and SSH, with the same admission ([cli](cli.md)).
   The api-server relays it to agent-runtime, which hands it to Selkies on the machine's loopback.

Both halves refuse an Agent that does not require named connections.
The user may open any web address, so the panel is offered only where the Agent's guest names its Connections ([connections](connections.md#addressing-a-connection)).
No Connection credential is added to browser traffic that names no Connection, on every Agent.

### The Agent opens a page

An Agent shows the user a page by opening it with agent-browser and writing a `platform://browser` link into its reply, as the `agent-browser` skill teaches.
The chat renders that link as a **Browser Card**: the page's address, "Browser" under it, and a menu that restarts the browser or clears its data.
The card opens the panel on the tab that shows that page, or a new one, and is selected while shown.
On an Agent that does not offer the browser, or a disabled one, the card is muted and says why.
A fresh link opens the panel by itself, once; a conversation opened later opens nothing.
The link carries only an address, and the click is the user's.

### When the chat offers it

The agent menu lists Browser while the browser has a page open, a tab whose address is not blank, in every chat of the Agent ([chat-view](chat-view.md#the-agent-menu)).
The runtime reads the running Chromium's tab list through the pid and DevTools port its launcher keeps.
Asking launches nothing and holds no viewer, so a closed browser has no page open.
A server in the machine that no tab shows does not count.
The command palette's *toggle browser* opens the panel whatever is open, so a user can sign in before the Agent opens a site.
A runtime too old to answer keeps Browser listed.

### Sign-ins and lifetime

The browser's profile lives in the Agent's home, so sign-ins survive sleep and a closed panel.
The Agent can use them, and the panel says so once, with a link to the Agent's settings, where they are cleared.
While the browser starts again or the panel reconnects, the panel shows a spinner, not an error.
"Clear browser data" stops the browser and deletes the profile, and "Restart browser" starts a fresh one on the same profile.

The browser keeps running when the last panel closes, since the Agent may be using it.
An open panel keeps the Agent awake as an open chat does.
The panel never wakes a sleeping Agent, and a running Chromium never keeps the Agent awake on its own.

### Licences and codecs

The platform's own code links none of the display stack: agent-runtime starts it, and talks to Selkies over a socket.
Every part is a released package, pinned by hash.
The GPL codec libraries bundled with Selkies run only inside Selkies' own process.
The image names each component and where its source is.
Selkies streams VP8 alone, which is royalty-free and light to encode; the patent-pooled H.264 and H.265 encoders are never offered.

## Guarantees

- The app an Agent serves never runs in the user's browser; the browser only draws pixels and runs the platform's own code.
- The panel and its stream work only on an Agent that requires named connections.
- Only http and https addresses open, from the toolbar or from a link.
- The panel never wakes a sleeping Agent.
- Asking whether the browser has a page open never starts it.
- The tab on screen is always the active tab, shared by the user and the Agent.

## Limits

- A page can still name one of the Agent's connections on purpose and have its credential added, as the Agent's own code can.
  That needs the connection's id, and is accepted.
- The machine renders and encodes without a GPU, so heavy pages and video play less smoothly than locally.
- Opening in a new tab, file transfer and sharing beyond the owner are not built.

## Related

- [connections](connections.md#addressing-a-connection): named connections and ambient injection.
- [chat-view](chat-view.md): where the panel docks.
- [agent-images](agent-images.md): the base image that carries the display stack.
- [credential-gateway](credential-gateway.md): egress held for approval.
