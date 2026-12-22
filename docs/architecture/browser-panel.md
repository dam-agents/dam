# Browser panel

Last verified: 2026-12-18

The **Browser Panel** lets a user see and use a web app their Agent runs, from a panel beside the chat.
It may be a dev server or a whole nested platform, with no port-forwarding.
The app never runs in the user's browser: a Chromium inside the Agent's machine loads it, and the panel shows that browser's screen as video.
The panel shows only on an Agent that requires named connections, which a new Agent does by default.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/browser-panel-path.dark.svg">
  <img src="../diagrams/browser-panel-path.light.svg" alt="The panel watches the browser's state through the api-server and the agent-runtime, which follows Chromium's tabs; its stream socket is admitted by the api-server and relayed through the runtime to the Selkies stream server">
</picture>

## Why a remote browser

An Agent runs arbitrary code and can be steered by anything it reads.
Running its apps in the user's browser would require isolated origins for each Agent and port, plus outbound network controls.
Rendering inside the machine keeps app code, sign-ins and network requests there instead.
An app that forbids framing still works because the platform streams its screen rather than framing its page.
The cost is fidelity: the picture is compressed and input takes a network round trip.

## How it works

### One browser

The panel shows **the browser agent-browser drives**: one headed Chromium on the machine's virtual display, with a persistent profile in the Agent's home.
The Agent and user share its tabs, sign-ins and actions.
An Agent must not choose a separate session or profile that the panel cannot show.

Chromium hides its automation report, and its DevTools port remains open for the Agent and panel.
Managed policy disables background Google services, including sync, suggestions and component updates, to avoid unrelated egress requests.
Safe Browsing's downloaded lists consequently age.

### Tabs

The panel's tab bar and address row control the same Chromium tabs the Agent uses.
Opening, selecting or closing a tab on either side appears on the other.
The active tab is shared, not a separate viewer selection.
Toolbar actions name Chromium's stable tab id; an action on a closed tab is refused rather than applied to its replacement.
Reconnecting reads the browser's current tabs rather than restoring a separate panel copy.

### The display

`platform-display` is the display stack inside the machine.
It runs a virtual X display, a window manager that keeps every window full-screen, PipeWire for sound, and [Selkies](https://github.com/selkies-project/selkies), a stream server for Linux displays.
agent-runtime starts it on first use, or shortly after the machine is up, so it does not slow the machine's start.
When any part dies the whole stack exits, and agent-runtime starts it again with a growing delay.

Selkies captures the screen, encodes it as VP8, and sends it over a WebSocket to its web client in the panel.
The client sends pointer and keys back as X input.
The display takes the panel's size, so the page lays out at that size, and the Agent's screenshot pixels match the panel's.
Sound travels on the same socket.

The web client is built from a hash-verified Selkies release and served by the api-server from the content origin, not the app origin.
Only its socket reaches the Agent.
The Agent controls that socket's messages, so the viewer is isolated even though its code comes from the platform.
The app and standalone viewer pages also use strict opener isolation, so an artifact that opens either cannot retain a window reference and traverse into the stream frame.
Safari uses the client's worker canvas renderer, which starts without a video autoplay permission.
The build applies that change to the copied client and refuses to build when the expected source no longer matches.

### Viewer boundary

The viewer holds a short-lived **stream ticket**, never the person's sign-in token.
A signed-in person gets a ticket only after the platform permits access to the Agent's sessions.
The ticket opens that Agent's stream alone and is not accepted by the API or other relays.
The socket still checks access and watches permission changes.
An existing connection stays open while access remains allowed; reconnecting after the ticket expires needs a new ticket.

A trusted shell on the app side frames the viewer and permits navigation only within that Agent's stream directory.
The viewer cannot change that parent policy or navigate the app.
Its own policy permits scripts and connections only under the stream path, plus the local worker and audio modules the client creates.
It cannot open popups, submit forms, or request the person's camera or microphone.

The content host also serves artifacts, so the client writes no cookies and uses frame-local storage rather than the origin's shared storage.
That storage survives the viewer's reloads so its retry limits still work.
Clipboard access remains available for copy and paste, together with the keyboard-layout and screen-wake permissions.
The viewer address follows the app's public or backchannel address set, so a backchannel page does not switch to the public endpoint.
The ticket also binds the origin of the page that requested it; the viewer permits that origin to frame it, including a UI alias or a local development origin.
Both the directory address and the explicit index address require a ticket and serve the same guarded page.

Connection sign-ins report popup results through the app's existing BroadcastChannel when opener isolation severs the window relationship.
A valid popup callback that arrives on a loopback alias first moves to the canonical app host, before consuming its state, so the result is broadcast on the app's origin.

### The path

The panel uses two connections:

1. **Control:** runtime `browser` procedures on the same Agent connection as files and sessions.
   The runtime supervises Chromium, follows its tabs through DevTools, and applies toolbar actions.
2. **Stream:** the content-host viewer opens a socket with its stream ticket.
   The api-server decides access and relays through agent-runtime to Selkies on loopback.

Both refuse an Agent without named connections.
Browser traffic that names no Connection receives no Connection credential ([connections](connections.md#addressing-a-connection)).

### The Agent opens a page

The Agent opens a page with agent-browser and replies with a `platform://browser` link, as the `agent-browser` skill teaches.
Chat renders a **Browser Card** with the address and controls for restarting the browser or clearing its data.
Clicking selects the page's existing tab or opens a new one.
A fresh link auto-opens the panel once; reopening an old conversation opens nothing.
An unavailable or disabled Agent shows a muted card with the reason.

### When the chat offers it

The Agent menu offers Browser when Chromium has a nonblank tab.
Checking the tab list starts nothing and does not keep the Agent awake.
A server running without a browser tab does not make the menu item appear.
The command palette's browser toggle opens the panel regardless, allowing the person to open the first page.
An older runtime that cannot report tabs keeps Browser listed.

### Sign-ins and lifetime

The browser's profile lives in the Agent's home, so sign-ins survive sleep and a closed panel.
The Agent can use them, and the panel says so once, with a link to the Agent's settings, where they are cleared.
While the browser starts again or the panel reconnects, the panel shows a spinner, not an error.
"Clear browser data" stops the browser and deletes the profile, and "Restart browser" starts a fresh one on the same profile.

The browser keeps running when the last panel closes, since the Agent may be using it.
An open panel keeps the Agent awake as an open chat does.
The panel never wakes a sleeping Agent, and a running Chromium never keeps the Agent awake on its own.

### Licences and codecs

Selkies and its web client are hash-pinned releases; the copied client carries the disclosed Safari rendering patch.
The image identifies the components and their sources.
GPL codec libraries run only inside Selkies' process.
The stream uses royalty-free VP8; H.264 and H.265 are not offered.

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
- Clipboard synchronization can read the person's clipboard when the viewer gains focus, after permission is granted.
  The Agent can use what reaches its clipboard.
- The address row and tab titles are reported by the Agent's machine, not verified by the viewer.
- Opening in a new tab, file transfer and sharing beyond the owner are not built.

## Related

- [connections](connections.md#addressing-a-connection): named connections and ambient injection.
- [chat-view](chat-view.md): where the panel docks.
- [agent-images](agent-images.md): the base image that carries the display stack.
- [credential-gateway](credential-gateway.md): egress held for approval.
