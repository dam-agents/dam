# Connection presets

Last verified: 2026-12-02

A **preset** is a shipped Connection Template: what it asks for, which hosts it reaches, how the gateway adds its credential, and what a grant puts into the agent.
This page goes through the presets whose shape needs explaining.
The model they all share, from template to grant to Contribution, is on [connections](connections.md).

## How it works

Every preset follows one pattern.
The owner supplies a credential and the few inputs the service needs.
The credential lands in the Connection's Secret on the gateway pod.
The agent receives placeholders and config that point its clients at the real hosts, and the gateway adds the real credential on the way out.

### App preset: GitHub Enterprise

A GitHub Enterprise Connection names one Enterprise host.
The gateway adds its token on that host's API and on the host itself, in the shape `git` over HTTPS expects.
The agent gets the host and a placeholder token in the form `gh` reads for an Enterprise host.
Sign-ins, App installations and several accounts are on [github-connections](github-connections.md).

### Custom MCP server

An MCP endpoint allows its host and adds an MCP entry with the server's address.
With OAuth, the entry carries a placeholder in its authorization header.
With a static header credential, the gateway adds the header instead, as for a Custom Header credential.
How the OAuth client and scopes are found is on [connections](connections.md#mcp-servers).

### Shared knowledge base

A hidden template behind [knowledge-base sharing](knowledge-bases.md#sharing-a-snapshot), shown only in an agent's Knowledge settings.
The owner pastes a share string, and the platform checks it against a live share.
The Connection is identified by the knowledge base it reaches, not by the link it came from.
So a fresh link to a knowledge base already connected updates the existing Connection, one per knowledge base per owner.
These Connections add no MCP entry of their own.
One built-in entry serves all of an agent's shares, and the platform serves the reads inside the cluster, so the agent needs no egress for them.
An owner may hold only a limited number of them.

### App preset: Kubernetes / OpenShift

The owner supplies the cluster's API endpoint, a service account token and, only when the cluster's certificate is not publicly trusted, its CA.
The gateway adds the token on the endpoint, including on streaming connections such as `kubectl exec`.
The agent gets a ready kubeconfig per Connection, holding a placeholder token, and `kubectl` merges the kubeconfigs of all its clusters.
The CA never reaches the agent; the gateway uses it to check the cluster.
The token is tried against the cluster when it is saved.

### Platform preset: this install itself

The **DAM Connection** lets an agent call this install, through the `dam` CLI in its image ([cli](cli.md#agent-skill)).
Each owner has at most one, and the catalog offers it to everyone.
The platform mints its credential, an **owner API key** the owner sees in Settings, and the owner fills in nothing.
The key carries every scope a person's own key can, but no satellite scope and never the operator role.
Deleting the Connection revokes the key, and a sweep revokes any minted key that no Connection names.
A key the owner revokes by hand stays revoked until the owner rotates the Connection.

The agent dials the api-server's own Service name, and its gateway takes the request to that Service inside the cluster ([credential-gateway](credential-gateway.md)).
So the route needs no public address and works on every install.
No other Connection may name that host.
A grant also delivers the `dam` skill as files, so only an agent that holds the Connection reads it.

Every Agent with a harness holds this Connection **as itself**.
Its grant carries a scope, so its gateway sends a key of the Agent's own, not the owner's ([grant-scopes](grant-scopes.md#the-platform-connection)).
Such an Agent reads itself and drives sub-agents of its own, and changes nothing else ([api-keys](api-keys.md#sub-agents-an-agent-creates)).
The owner may let one Agent act **as its owner** instead, and then anyone who can drive that agent acts as the owner too.
The agent the [assistant](assistant.md) creates acts as its owner from the start.

### App preset: IBM LiteLLM proxy

A model proxy fronting models for IBM-internal use.
The Connection gives each harness its base address and a placeholder key, so the provider an agent runs on follows from its grants.
Bob prefixes every call with a fixed path, so the Connection also declares a path rewrite the gateway applies.
The [model catalog](harness-config.md#the-model-catalog) lists the proxy's models under the Connection's alias, and every harness reaches them through the [Model Router](harness-config.md#the-model-router).

### App preset: CurveBender (own key)

A second LiteLLM proxy, fronting open models, connected with the user's own key.
It uses the same routing and credential scheme as the IBM LiteLLM proxy, aimed at its own host.
The Connection pins its work model and tells the model catalog each model's context window, which the endpoint's model list does not say.
Settings names it `CurveBender (own key)`, so it is not confused with the deployment's own.

### Deployment preset: CurveBender

The same proxy, reached with a key the install sets in its chart values ([`helm/values.yaml`](../../helm/values.yaml)).
Without that key the preset does not exist.
With it, every user holds this Connection, and an agent that holds no provider takes it before its first prompt goes out.
The Connection belongs to the deployment: it follows the deployment's key, and the user cannot create, change or delete it.

One key serves every user, so the gateway adds it only on the inference paths the runtime calls.
The proxy's management routes and its routes that store data under one identity never get the key.
The gateway's scope does not make the key itself safe: the operator must still mint it for inference only.
Both CurveBender presets share one provider alias, so an Agent holds at most one of them.

### App preset: AWS Bedrock

Models an organization hosts in AWS Bedrock, reached with a **Bedrock API key**.
The key is a bearer token, so this is an ordinary header Connection.
The region is a required input and decides the hosts, so one Connection serves one region.
The gateway adds the key on the region's runtime host and its control-plane host.
The control-plane host lists the inference profiles the region can run, and an agent is offered only those.
The key check lists the same profiles before the key is saved.
IAM access keys are not accepted, because Bedrock wants those to sign each request, and the gateway signs requests for object storage only.
Claude Code and Pi run on it in their own Bedrock mode, through the Model Router.

### App preset: S3-compatible storage

Shown to users as **Object Storage**: a bucket on AWS S3, Cloudflare R2, IBM Cloud Object Storage, MinIO or Ceph.
The user supplies an HMAC key pair, the HTTPS endpoint, a signing region and, optionally, one bucket.
S3 signs each request with the secret key, so the gateway cannot just swap a header.
Instead it **re-signs** the agent's requests with the real pair ([credential-gateway](credential-gateway.md#request-signing)).
The pair is proven by a request to the endpoint before it is stored, at create and at rotation.
A named bucket narrows the egress rules and the signing to that bucket.
The key's own permissions upstream are the real limit.

The agent gets one AWS profile per storage Connection, named after it, with a placeholder key.
The active profile is the grant the owner marked preferred, else the earliest.
The profiles merge into the agent's own AWS files, so a profile the user wrote survives.
No S3 client ships in the images; the `platform-s3` skill tells the agent how to install one and what does not work.

### Custom Header credential

The user names a host, a header and a secret value.
The gateway adds the header on that host, and the agent sees nothing of the secret.
It sets no env, so the agent holds no placeholder for it ([connections](connections.md#addressing-a-connection)).

## Guarantees

- No preset puts a real credential into the machine; the agent holds placeholders only.
- A DAM Connection's key is revoked when the Connection is deleted.
- An Agent acts as its owner on this install only where the owner chose it, or as the assistant's agent.
- The deployment's shared CurveBender key reaches only the inference paths.
- A storage key pair is proven by use before it replaces a working one.
- A cluster CA configures the gateway only and never reaches the agent.

## Related

- [connections](connections.md): templates, grants, Contributions and addressing.
- [grant-scopes](grant-scopes.md): how an Agent holds the platform's Connection as itself.
- [github-connections](github-connections.md): the GitHub presets.
- [credential-gateway](credential-gateway.md): header injection, request signing and the chain to the install's own Service.
- [harness-config](harness-config.md): the model catalog and the Model Router.
- [knowledge-bases](knowledge-bases.md): sharing a knowledge base.
