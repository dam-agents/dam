# Icons and Tooltips

The goal is that one action looks and reads the same everywhere in the web UI (`packages/ui`).
A user who learns an icon on one screen recognizes it on the next.

## One icon per action

Icons come from `@carbon/icons-react`.

| Action                                                      | Icon                                           |
| ----------------------------------------------------------- | ---------------------------------------------- |
| Rename (agent name, artifact, file, folder, session, skill) | `Edit`                                         |
| Edit content (artifact, file, queued prompt, env var value) | `RequestQuote`                                 |
| Draft marker on a session row                               | `Pen`                                          |
| Delete, and remove an item from a list                      | `TrashCan` (use `RemoveButton` for a row)      |
| Close a modal, panel, tab or search                         | `Close`                                        |
| Composer's + menu (attach, skills, schedules, connections)  | `Add`                                          |
| New session, discuss with agent                             | `AddComment`                                   |
| New session on a group header of the left nav tree          | `Add`                                          |
| Generic add or new                                          | `Add`                                          |
| Create agent                                                | `Add`                                          |
| Create agent from a starter kit                             | `DataEnrichmentAdd`                            |
| Starter kits destination, a starter kit                     | `Gift`                                         |
| Channels destination                                        | `LogoSlack`                                    |
| Skills destination                                          | `ToolsAlt`                                     |
| Schedules destination                                       | `EventSchedule`                                |
| Open in new tab, in the app or outside it                   | `Launch` (any new-tab link, in the app or not) |
| Back                                                        | `ArrowLeft`                                    |
| Restart agent                                               | `Restart`                                      |
| Retry, update, reload                                       | `Renew`                                        |
| Files destination                                           | `Folder`                                       |
| Agent menu: Rename, Artifacts, File tree, Git Changes       | `Edit`, `DataCategorical`, `Folder`, `Branch`  |
| Agent menu: Browser, Processes                              | `Globe`, `Activity`                            |
| Agent menu: Add editors, Agent settings                     | `UserFollow`, `Settings`                       |
| Agent menu's button, after the name                         | `ChevronDown`                                  |
| Artifacts destination, an artifact (`ArtifactIcon`)         | `Folders`                                      |
| More actions                                                | `OverflowMenuVertical` (use `RowActionsMenu`)  |
| More actions on a + menu connection card, as designed       | `OverflowMenuHorizontal` (`horizontal`)        |
| "About X" hint                                              | `Information`                                  |
| How-to explainer popover                                    | `Help`                                         |

`TextCreation` and `NewTab` are not used.
A button that opens something inside the app in the same tab carries no `Launch` icon.

## Tooltips

Every icon-only button has a tooltip: pass `tooltip=` to `Button`, or wrap a plain element in `Tooltip`.
That includes the right rail's tiles, which name their panel.
The side panel's X is the exception: its aria-label names it and it carries no tooltip, because the glyph and its place on the panel's edge already say what it does.
Do not use a native `title=` on an icon-only button; a `title` that explains why a menu item is disabled stays.
The "More actions" (`RowActionsMenu`) trigger has no tooltip, only its `aria-label`.

The tooltip is the short verb phrase, in sentence case, with no trailing period.
The `aria-label` is the same phrase and may add the object name: tooltip "Remove", `aria-label` `Remove ${email}`.
A keyboard hint or side effect goes in parentheses in the tooltip only: "Stop (Esc)", "Send now (interrupts the agent)".

The same action uses the same words everywhere:

- Remove from a list: "Remove"; destroy: "Delete"; invalidate a credential or rule: "Revoke".
- GitHub: "Open on GitHub" on icon-only links, "View on GitHub" as menu text.
- Copy: "Copy <noun>".
- Back: "Back", or "Back to <place>" when the target is fixed.
