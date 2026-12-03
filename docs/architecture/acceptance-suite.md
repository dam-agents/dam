# Acceptance suite

Last verified: 2026-12-02

The **acceptance suite** states what the product does, as Gherkin feature files, and runs every Example against a real install.
It is the spec of the product's behaviour: a pull request that changes behaviour changes an Example.
It runs beside the integration suite on every e2e run ([e2e](e2e.md)), through the API, the web UI and the CLI.

## How it works

### Feature files

A feature file is one **capability**: something a person does and would name, such as sharing an Agent or scheduling a task.
It sits in the folder of its **area**, so the folders are the list of what the product does.
A file holds **Rules**, and each Rule has concrete **Examples** in Given, When and Then form.
They use the words of the [glossary](../ubiquitous-language.md), never the words of a screen.

A capability nobody has written Examples for yet is still a file.
It holds its Rules with no Examples, tagged `@todo`, so a gap shows where the suite is read.
The pull request that writes its Examples drops the tag.
A coverage report lists the Rules and Examples of each capability, and the capabilities still to do.

A check holds the files to the writing rules.
An Example sits under a Rule, shows one action, keeps Given, When and Then in that order and ends in a Then.
It stays short and names no part of the screen, so a redesign changes a Driver and not the spec.
Another check refuses a step that no step definition serves, and a step definition that no file uses.
A team of people owns the feature files, so a change to what an Example means needs a person's approval.

An Example tagged `@wip` states behaviour the product does not have yet, and is expected to fail.
It turns the run red when the behaviour arrives, and the tag goes then.
A scenario tagged `@skip` cannot run where the suite runs, such as one that needs a real model.
It never runs, and a comment above it says why.
The coverage report lists it, since Playwright's report leaves it out.

### Surfaces and Drivers

Each step definition is one call into a **Driver**, and each surface has its own Drivers: the API, the web UI and the CLI.
A Driver is split by capability, so its code grows with the product and not with the number of Examples.
Every Example runs through the API, with chats on the same relay the web UI uses.
An Example tagged `@ui` or `@cli` also runs on that surface, as a test of its own.

Given steps always set up state through the API, whatever the surface.
On another surface, a Given step only opens the page that the When step acts on, and a check holds the step definitions to that.
Every name and text that an Example writes gets a suffix unique to the run.
An implementation that special-cases an Example's literal values then fails, and no test mistakes another test's state for its own.

The suite's **journeys** are a few standalone stories, such as a new owner's first use from sign-in to their first Agent's answer.
A journey uses only the steps that the Examples use, and it runs on the surfaces its tags name.
A journey depends on no other test.

### Accounts and Agents

The Examples act as a few **personas**, each an account of its own that nothing else uses.
One persona never accepts the Terms of Use, so the Examples of the Terms gate find the gate standing.
The others accept the Terms and connect a model provider at their first use.

A booted Agent costs a machine boot, so the suite keeps **warm** mock Agents and reuses them.
A Given step renames a warm Agent, scripts its answer, and waits until the Agent reports the script.
A script can also make the mock call a platform tool or run a command in its machine on every turn.
The call goes through the Agent's platform MCP server, as a real harness's call does.

Every owner gets a VM runner that reserves memory.
The suite therefore runs one worker, and each CI job runs on a cluster of its own.
A start the platform holds for memory makes the suite put its idle warm Agents to sleep, and an Agent that still cannot start fails its Example within a minute.
The Examples are split across a few CI jobs, so a pull request waits for one share of them on top of one cluster's start.

### Its boundary

The suite's package depends only on the API contract and its test tools.
A check refuses any other dependency, and any import that leaves the package.
A test therefore sees the product only from outside, as a person or a client does.

A failed test carries its own evidence in the report.
It holds the trace, a screenshot of every persona's page, the chat frames the API Driver saw, and the state of every Agent it named.

## Guarantees

- Every Example runs on every pull request that runs the e2e suite.
- An Example reads no state that another test made.
- Given steps set up state only through the API.
- A feature file names no part of the screen.
- A change to a feature file merges only with a person's approval.
- The suite imports nothing from the product but its API contract.

## Related

- [e2e](e2e.md): the install, lanes and CI runs the suite shares with the integration suite.
- [acceptance criteria](../guidelines/acceptance-criteria.md): how a pull request writes its Rules and Examples.
- [ubiquitous language](../ubiquitous-language.md): the words a feature file uses.
- [vm-memory](vm-memory.md): why each owner's runner limits how many Agents the suite boots.
