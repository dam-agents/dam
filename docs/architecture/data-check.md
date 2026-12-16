# Data check

Last verified: 2026-12-16

The company security policy can also say which data may leave, such as "Personal data may not leave the company.".
Such **data rules** are Sentry's own.
The gate asks **Sentry's data check** about them, once the policy allows a call and before any approval.

## How it works

Data rules are not stored in the database, not shown in any screen and not sent to the policy.
The gate asks Sentry's data check about them instead, for an Agent with Sentry on.
It does so on an install with Sentry ([sentry](sentry.md)), or one whose Helm `apiServer.sentry.dataCheck.url` names a check installed apart.

Once the policy allows a call, or before it asks for an approval, the gate sends each tool call of the body to the check.
It calls `POST /v1/data-check` with the install's data check token as a bearer (Helm `apiServer.sentry.dataCheck.tokenSecret`).
The question names the Agent by id and name, and the Connection whose grant decided the call by id and name.
It also names the host, the tool, its operations, and the people the Agent acts for, by user name and realm roles, or null.
It carries the call's arguments as the body the gateway sent carries them.

The check answers `{"verdict": "allow"}`, `{"verdict": "deny", "policy": [sentences], "carries": what}` or `{"verdict": "undecided"}`.
A deny refuses the call, quoting the policy's sentence and what the call carries.
An example is `the company security policy says: "Personal data may not leave the company." and this call carries personal contact details`.
The refusal says only an Operator changes the policy.
A company policy with no data rule refuses nothing here.

The check runs before the approval, so nobody is asked about a call it refuses.
An approval never releases data it would refuse, and the approved call then still passes the egress rules.
A call the policy refuses never reaches the check, and an Agent with Sentry off is not checked.
An Agent has Sentry on when its own switch or that of the Agent that launched it is on ([tool-rules-from-description](tool-rules-from-description.md#the-sentry-switch)).
Whether it has is the one answer the gate decided the request with; the check does not read the switch again.
With Sentry on, a request is decided on every host it names, and the check is asked only once every host has allowed or held the call.
It is then asked about the call on each of those hosts, with that host's Connection.
It is asked once per request: the checks made again before a released request goes do not ask it again, since the body is the same.
A request of more than 16 tool calls is refused before the check is asked, since the check reads one call at a time for every Agent.
That refusal asks for no retry: it says how many calls one request may carry.
A call whose data the check says is too large to read is refused without a retry too, since the same call is refused again.
The check fails closed, and refuses the call with a retry.
That happens on an answer that is undecided, an error status, or an answer that is not a verdict.
It also happens on no answer within the timeout (Helm `apiServer.sentry.dataCheck.timeoutSeconds`, 6 seconds).
So does a check that cannot be reached, an Agent that cannot be read, or an install with no token.
With Sentry installed, the check cannot be reached while Sentry's pod is not ready, as while it starts or upgrades ([sentry](sentry.md#the-data-check)).
Every checked call of an Agent with Sentry on is then refused with a retry, which is the intended behaviour.
The question goes to the check's own address only: a redirect is not followed and refuses the call.

## Guarantees

- With Sentry on and a data check installed, no tool call the tool-access step decides is sent or held for approval without the check's allow.
- While the check cannot be reached, its calls are refused with a retry, never let through.
- Data rules never reach the platform's database.

## Related

- [sentry](sentry.md): the extension that answers the data check.
- [company-security-policy](company-security-policy.md): where the data rules are written.
- [policy-decisions](policy-decisions.md): the decision that runs before the check.
- [security-and-credentials](security-and-credentials.md): the egress gate that asks it.
