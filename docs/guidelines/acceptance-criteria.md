# Acceptance Criteria Guidelines

Rules for writing the spec of a change: its Rules, Examples and Questions, in the acceptance suite's feature files.

The feature files in [`packages/e2e/acceptance/features/`](../../packages/e2e/acceptance/features/) are the spec of what the product does, and every Example in them runs on every pull request ([acceptance suite](../architecture/acceptance-suite.md)).
An issue carries no spec: it states the problem and the goal, so a person or an agent can file it fast ([issue guidelines](issue-guidelines.md#acceptance-criteria)).
The developer who picks the issue up writes the spec, in a pull request, and grills the person who asked while writing it.
"Acceptance criteria" is the collective name for a change's Rules and Examples; it is not the [Acceptance](../ubiquitous-language.md#terms-bounded-context) a user gives the Terms.

## The parts

- **Rule** — one sentence that states a behaviour in general: "Only the agent's owner can change its setup."
- **Example** — one concrete case that illustrates a Rule, in Given/When/Then form, with named people, names and values.
- **Question** — something nobody has decided yet.
  A spec pull request with an open Question is not approved: its Examples would encode a guess.

## Which changes carry them

- **Feature** — a spec pull request of its own: new Rules and their Examples, grilled with the person who asked.
- **Bug** — the Example that reproduces it, in the pull request that fixes it: what should happen, stated so that it fails before the fix.
- **A new Example under an existing Rule** — in the pull request that makes it pass.
- **Task** — none; every existing Example stays green.
- **Epic** and **research task** — none; their child issues follow the rows above.

## Where

In the capability's feature file, `features/<area>/<capability>.feature`; a new capability adds a file, in the area a person would look for it.
The open Questions go in the pull request's body until each has an answer, which becomes an Example or drops the Rule.
Until the spec pull requests replace per-ticket testing, the QA agent tests an issue that carries `qa:ready` from the issue's body.

## Format

```gherkin
Rule: Only the agent's owner can change its setup

  Example: Ben cannot change the setup of Ada's agent
    Given Ada owns the agent "triage" and Ben is a member of it
    When Ben opens the setup of "triage"
    Then Ben sees the setup read-only, with Ada named as the one who can change it
```

And in the pull request's body:

```markdown
## Questions

- Can an owner hand the setup to a member?
```

## Writing an Example

- **Concrete.** Name the people, the agents and the values: "Ada", "triage", "Hello Ada", never "a user" or "an agent".
  The suite's personas are Ada, Ben and Jo, and Kim, a newcomer who has never accepted the Terms of Use.
  Concrete data is what makes an Example check one thing.
- **One action.** One When; the Given steps set the state up, the Then steps check the outcome.
  A long story is a journey, not an Example (see [Journeys](#journeys)).
- **The domain's words, never the screen's.** Write in the words of the [glossary](../ubiquitous-language.md): "Ben opens the setup", not "Ben clicks the gear button".
  No click, tap, press, button, field, textbox, dropdown, checkbox, hover, scroll, modal, dialog, sidebar, menu or icon: a redesign changes how a step is driven, not what the Example states.
  `check:features` refuses these words in the feature files.
- **Any start a public interface can make.** A Given is a state, set up the fastest way through the web UI, the API or the CLI, never a seeded table or an edited config map.
- **An outcome a user or a client can see.** Text or state in the web UI, an answer of the API or the CLI, a message in Slack, an issue or a pull request on GitHub.
  Pods, database rows, logs and environment variables are no outcome; the pull request's own tests check them.
- **The surface, when it matters.** Every Example runs through the API; mark one `@ui` or `@cli` when the behaviour lives on that surface too.
- **Measurable.** Give a time limit for anything that takes time ("within five minutes"); "works", "faster" and "as expected" give no verdict.
- **No instructions to the tester.** Every line describes the product.

## Spec, then implementation

A feature's Examples merge first, in the spec pull request: it adds them to the capability's feature file, tagged `@wip`, and a developer of the feature files' code owners approves what they mean.
No sign-off from product is needed: the grilling with the person who asked, and the review, are where the spec is agreed.
A pull request that writes the Examples of a Rule tagged `@todo` removes the tag.
A `@wip` Example runs as an expected failure until the implementation pull request removes the tag and makes it pass.
A scenario that cannot pass where the suite runs, such as one that needs a real model, is tagged `@skip` instead, with a comment that says why, so it costs no run its time.
A bug's Example and its fix share one pull request, whose body shows the Example failing before the fix.

## Journeys

A journey is a user's story across several actions, such as a new owner's first use.
It lives in `features/journeys/`, is built from the Examples' steps, and names the surfaces it runs on.
The QA profile's Markdown journeys are a bridge that shrinks as Gherkin journeys replace them ([smoke regression suite](smoke-regression-suite.md)).

## A bad Example

```gherkin
Rule: Slack works

  Example: the agent answers
    Given an agent
    When a user clicks the mention button and the agent replies and the task is listed
    Then everything works properly and fast
```

- The Rule states no behaviour, and the Example names nobody and nothing.
- "Clicks the mention button" names the screen.
- The When holds three actions, and the Then can give no verdict.
