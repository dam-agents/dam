# Harness prompts in Slack

Last verified: 2026-12-08

A harness can stop to ask before a tool call, and nobody may be watching its session.
Such a prompt then waits for the owner like any other request, and the owner answers it from a card in Slack.
This page says how that prompt becomes a card and what the relay does with the answer.

## How it works

A prompt becomes a `background` row with one button per option the harness offered, and the click answers the harness.
On an addressed Slack turn of an owner who can get cards, the relay holds it as a `turn` request instead of refusing it.
At the end of the hold window the harness gets its reject option, and Stop or "Don't wait" ends the wait at once.

## Related

- [slack-owner-requests](slack-owner-requests.md): the cards a request reaches its owner on, and the buttons that answer it.
- [channel-turns](channel-turns.md): addressed turns and the permission prompts a relayed turn holds.
- [tool-approval](tool-approval.md): the approvals an owner answers in the web.
