# Agent policy, and policies that grant

**Status: proposed (2026-12-08), on branch `dam_integration`.**
It extends [Tool access on OPA](tool-access-on-opa.md); the user agreed the model below.

## Problem Statement

The company security policy holds two kinds of rule that belong apart: rules for every Agent, and rules for one Agent, such as "the QA sign-off agent is used by testers only".
An owner has no place to write a rule for their own Agent, so it ends up in the company policy, which an Operator writes for everyone.
And a policy can only restrict: a company that wants testers to be able to do something an Agent's description leaves out has no way to say so.

## Solution

- **Agent policy:** each Agent has a policy of its own, written by its owner in plain language in the Agent's settings.
  Sentry splits it into rules for that Agent alone, as it splits the company policy, and enforces them the same way.
- **Policies grant and restrict:** a policy sentence either grants an operation to people with a role ("Developers and testers may label issues"), or restricts it to them ("Only testers close an issue").
- **Precedence:** both policies win over the Agent's description.
  Between the two policies, a restriction always beats a grant: an agent policy can make the company policy stricter for its Agent, but never looser.
- **Editing:** the owner may change any rule that came from the description, in any direction.
  Where a policy decides, the owner may only choose something at least as strict as the policy's outcome.

## User Stories

1. As an owner, I want to write a policy for my Agent in plain language, so that I can set rules for it without the company policy.
2. As an owner, I want my Agent's policy to be split into rules I can see on its tool access screen, so that I can check it was understood.
3. As an owner, I want my Agent's policy rules to be read-only on the tool access screen, so that it is clear they change only with the policy's text.
4. As an owner, I want my Agent's policy to grant an operation to people with a role, so that testers can do something the description leaves out.
5. As an owner, I want my Agent's policy to restrict an operation to people with a role, so that only testers can use this Agent, or close from it.
6. As an owner, I want my Agent's policy to hold data rules for this Agent, so that I can keep personal data from leaving through it.
7. As an Operator, I want no Agent's policy to loosen a restriction of the company policy, so that the company's restrictions hold everywhere.
15. As an owner, I want my Agent's policy to restrict what the company policy grants, for my Agent only, so that I can tighten my Agent below the company's grants.
8. As an owner, I want a policy to win over the description where they disagree, so that a policy can open or close what the description implies.
9. As an owner, I want to make a rule a policy decides stricter, but never looser, so that I can tighten my Agent without undoing a policy.
10. As an owner, I want the tool access screen to grey out the modes a policy doesn't let me choose, with the reason, so that I see why.
11. As an editor, I want to see the Agent's policy and its rules, so that I know how the Agent is limited; only the owner changes it.
12. As a security reviewer, I want every change of an Agent's policy, and its split, in the security log, so that I can tell who changed what.
13. As a security reviewer, I want a call with nobody signed in behind it to get no grants and every restriction, so that it fails closed.
14. As a security reviewer, I want a grant to apply only when every person behind the call holds one of its roles, so that a shared turn never widens anyone's access.

## Implementation Decisions

- **Two kinds of policy rule.**
  Each rule from either policy is a *grant* or a *restrict*, with the operations or Agents it covers, the realm roles it names, and the policy's own clause, verbatim.
  - A grant: a person who holds one of its roles is allowed the operation.
  - A restrict: a person who holds none of its roles is refused the operation.
  - Each affects only the people inside (grant) or outside (restrict) its roles; everyone else falls through to the lower sources.
  - Sentry's split decides the kind from the sentence ("may" grants; "only" restricts), and reports a sentence it can't classify.

- **The decision, for each operation of a call:**
  1. The base: the owner's rule, else the description's, else the group's Default.
  2. Every grant, from the agent policy and the company policy, opens the operation for a person who holds one of its roles.
  3. Every restrict, from either policy, refuses it for a person who holds none of its roles.
     So a company restrict binds every Agent, and an Agent's restrict narrows even the company's grants: between the policies, restrict beats grant.
  4. The owner's own rule, where it is stricter than the result, still stands: a policy grant never loosens what the owner chose.
  5. With several people behind the call, a grant applies only if every person holds one of its roles, and a restrict refuses if anyone lacks them.
     Nobody at all gets no grant and every restrict.
  6. As built: the owner's own rule of step 4 is the grant's own rule of the operation, or of the tool an operation without its own rule follows; a grant of one operation never opens the unknown operation, which could be another one; and a grant with no access of its own, which follows the Connection's tool mode, is opened only when every operation of the call is.

- The strictest outcome over the call's operations decides it, as today.

- Ask always, Ask once and remembered answers apply where the outcome is an ask.

- **Examples (prototype of the agreed model):**

  | Case                                                                                                       | Outcome                                                      |
  | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
  | qa-signoff `issue_write` label: the description blocks it, the company grants it to developers and testers | allowed for them                                             |
  | issue-workbench `issue_write` close: the description blocks it, the company restricts it to testers        | still blocked; a restrict never grants                       |
  | Agent policy grants close to developers; company restricts close to testers                                | a developer is refused: a company restrict can't be loosened |
  | Company grants label to developers and testers; qa-signoff's policy restricts label to testers             | a developer is refused on qa-signoff only                    |
  | The owner blocks close; the company grants testers close                                                   | blocked: the owner's stricter choice stands                  |

- **The agent policy** is stored per Agent with versions, like the company policy, and written only by the Agent's owner, in the Agent's General settings under its description.
  Saving a version replaces that Agent's policy rules once Sentry has split it.

- **Agent policy rules** are stored in DAM's database beside the company rules, scoped to their Agent, and written only by Sentry's split through the internal endpoint.
  No API, CLI or screen edits one.

- **Company policy rules** gain the same kind (grant or restrict).
  A company sentence that names one Agent still applies, as today.

- **Data rules** from an agent policy go to Sentry's data check, scoped to that Agent; company data rules apply to every Agent with Sentry on, as today.

- **The tool access screen** shows, read-only under the lock, the agent policy's rules ("Agent policy · …") above the company's, on the rows they cover.
  On a row a policy decides, the modes looser than the policy's outcome are greyed out, with the reason in their tooltip.
  As built: under the decision above no mode is looser than a policy's outcome on a row, since a grant's outcome is allow and a restrict refuses only people the row's own rule never reaches, so the screen greys out no mode and every mode stays choosable; which modes to grey out needs a rule beyond this model.

- **The fixed policy (Rego)** evaluates both kinds of rule from data, in the order above; no Rego is generated.

## Testing Decisions

- The policy's table tests cover every example above, grants and restricts at both levels, several people, nobody, and an owner's stricter rule.
- The fake-vs-real-OPA comparison covers the new kinds and both policies.
- The internal endpoint is tested over HTTP for agent policy rules, scoped to their Agent, refused without the token.
- The UI is tested on the agent policy text in the Agent's settings (owner only), the read-only agent policy lines, and the greyed-out modes.
- Sentry's split is tested on classifying grant and restrict, scoping an agent policy's rules and data rules to its Agent, and reporting what it can't classify.
- The data check is tested on a data rule scoped to one Agent.

## Out of Scope

- Who besides the owner may write an agent policy (part of s-and-p-team/dam#10).
- Policies that grant across Agents ("the workbench may do what qa-signoff does").
- Moving the data check into dg (s-and-p-team/dam#20).

## Further Notes

- This changes the meaning of the company policy: a "may" sentence now grants.
  The demo's company policy has to be rewritten so its grants are meant, and its rule for one Agent moves into that Agent's policy.
