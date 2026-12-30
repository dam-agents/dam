# What a Restricted Agent shows

Last verified: 2026-12-27

A reply, a chat form and a file preview are loaded by the viewer's browser, not by the Agent.
No network rule and no approval sees what they load.
So what a [Restricted Agent](restricted-agents.md) wrote loads nothing from outside the platform when it shows, and asks before a link leaves the organization.
This page is for anyone who changes how the web UI shows what an Agent wrote.

## How it works

### Held and allowed content

Everything one Agent wrote is shown inside a scope that names the Agent.
The scope is **allowed** only when the Agent is known to the viewer and carries no restricted mark.
In every other case it is **held**: the Agent is restricted, the viewer's Agents have not loaded yet, or the Agent is not among them.
Content that no scope wraps is held too, so a new place that shows an Agent's text is closed until it names the Agent.

The mark alone decides.
No feature and no setting of the owner or the viewer is read, so a change for ordinary Agents cannot open a Restricted Agent's content.
The mark never changes, so an ordinary Agent's content never turns held once its mark is known.
While the mark is not known, the only difference a person sees is an outside image that shows a moment later.

Text the platform itself wrote, such as its terms or a catalog's skill page, names itself as such and is allowed.

### Images and media

The browser fetches the address of an image, a video, its poster or a sound as soon as it shows, and an address can carry data.
Held content loads such a file only when the page already carries it, as a `data:` or `blob:` address, or when the platform's own origin serves it.
Any other address shows as a link with the kind of file before it.
An address is resolved before it is judged, so `//host/path`, which names another site without a scheme, is outside.

This covers Markdown in replies, chat forms, files and the Agent's skill pages.
The image, video and audio parts of a [chat form](chat-forms.md) follow the same rule.

### Links

A link in held content carries no address of its own in the page.
So a middle click, the context menu or a drag cannot follow it past the question.
A link to the platform itself or a host inside the organization opens at once.
The install's list is read as the Agent's own network reads it ([restricted-agent-network](restricted-agent-network.md)).
Any other link first shows the person its whole address, as the browser will request it, with the host named apart.
It opens only when the person agrees.
An address that is no web address, such as `mailto:`, asks as well, and so does every outside link while the list of inside hosts is not known.
A chat form's button that opens an address goes through the same question, as does a pull request link the Agent's machine reports.

Allowed content keeps the links and images of an ordinary Agent.

### File previews

An HTML file runs scripts in the viewer's browser when it is shown as a page, and a PDF can hold scripts and links of its own.
In held content an HTML file is drawn as a static page, by the same cleaner as an artifact ([below](#artifacts)).
A line above it says when scripts or outside content were left out.
A Markdown file follows the rules above, and an SVG file is drawn as a picture, which runs no code and loads nothing.

### Read-only PDFs

A PDF is drawn one page at a time, with paging and zoom controlled by the platform.
Its scripts, links, forms and attachments never become actions in the viewer's browser.
The preview draws static page content, rather than rejecting files merely because they contain scripts.
An ordinary Agent keeps the browser's native PDF viewer.

The renderer lives in a sandboxed frame with no app origin or credentials.
A Content Security Policy refuses network requests and outside resources in that frame and its parser worker.
A trusted outer frame also prevents it navigating itself elsewhere.
The PDF bytes arrive over a private message port, never as HTML or a document address.
The renderer may ask that port for bundled fonts, character maps and image decoders only.
The app checks each exact name against its build's fixed asset list before returning bytes.
No resource address comes from the PDF.

A file change replaces the frame, destroying its worker and drawing state.
Loading or drawing for too long removes the preview and shows an error, never the native PDF viewer as a fallback.
Missing support assets stop the preview and show an error.

### Artifacts

A Restricted Agent publishes **static pages**: they run no script, and load nothing but the bytes they carry.
One cleaner decides what a static page is.
It reads the page with an HTML parser and keeps an allow-list of elements, attributes and styles.
A browser reads the written page again, and can read it otherwise than the cleaner left it.
So the cleaner reads its own output again until it comes out unchanged: what is shown is what was checked.

- **At publish**, a page the cleaner would have to change is refused.
  The refusal names each script, outside address, frame or form with its line, so the Agent can fix it.
  A React component and an interactive page are refused too, since nothing of them is left without code.
  An SVG image that runs or loads something is refused as well.
- **When shown**, the server draws the page through the cleaner, with Markdown and code rendered there.
  The browser gets a policy that allows no script and no request, and a frame that allows none either.
  This holds in the app, on a share link and on the raw file's address.
  The raw address shows a picture made of pixels and downloads every other file, an SVG included.
  Its header names one media type, never the stored text.
- **An uploaded file** small enough to be shown is copied to a place its upload link does not reach.
  The copy is what is checked and shown, so the bytes cannot change after the check.

The Agent chooses the text, and some texts take a parser minutes.
So the server reads and draws pages in a thread of their own, with a time limit, and refuses a page that takes too long.

The rule follows the Agent's mark, whoever writes the version and whatever the owner's sealed pages feature says.
The artifact keeps the mark from its creation, so it holds when the Agent's record is gone.

A static page has no script that could ask before a link opens.
So its outside links point to a page of the platform, which shows the whole address and opens it only when the person agrees.
The web app nests the page's frame in one that loads nothing by address, so no link moves it.

The artifacts are deleted with the Agent, and the question before the delete counts them.
Their share links end with the Agent's record, and a periodic sweep finishes a cleanup that was interrupted.

## Guarantees

- Showing a reply, a chat form, a file preview or a skill page of a Restricted Agent makes the viewer's browser contact no server outside the platform.
- An artifact of a Restricted Agent runs no script in the browser that opens it, and contacts no server outside the platform.
- No artifact of a Restricted Agent is left once the Agent is deleted.
- Whether content is held follows the Agent's mark, never a feature or a setting of its owner or its viewer.
- Content whose Agent is not known is held.
- A link in held content that leaves the organization opens only after the person saw its whole address.

## Known limits

- A file a person downloads and opens on their own machine is outside the platform.
- The read-only PDF preview has no text selection, search, interactive forms or accessibility text layer.
  Dynamic forms, unsupported content and some colour profiles may not be reproduced fully.
  An encrypted or unrenderable document can require the Agent to produce a static version.
- Its Slack messages are in [slack-outbound-reach](slack-outbound-reach.md#a-restricted-agent); its Apps are in [restricted-agents](restricted-agents.md#its-apps).
- A browser that prints a static artifact page prints the part in view.
- A download that started just before the Agent was deleted can still finish.
- A link to a host inside the organization opens without a question.

## Related

- [restricted-agents](restricted-agents.md): the mark, and what else it constrains.
- [restricted-agent-network](restricted-agent-network.md): the hosts inside the organization.
- [artifact-library](artifact-library.md): artifacts, and the hosts that serve them.
- [chat-forms](chat-forms.md): the forms an Agent writes into a reply.
- [chat-view](chat-view.md): the chat that shows a reply.
