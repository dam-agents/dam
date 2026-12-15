# 02 — Sealed on a share link

**Depends on:** 01-switch-and-rule
**Part of:** Sealed artifact pages — see [README](./README.md)

## Context

A share link is two documents: the share page on the share host, and the artifact in a frame from the content host.
This slice seals that frame when the artifact's owner has the feature on.
The content host sends the policy with the artifact, which stops its requests.
The share page limits where its frame may go, which stops the artifact from sending itself to another address.
It also adds the one function that answers "is this owner's artifact sealed", which slice 03 reuses.

## Implementation plan

Apply the `/typescript-engineering` skill.

1. **The owner check.**
   In `packages/api-server/src/bootstrap.ts`, next to `ownerRequestsOnFor`, add `sealedArtifactsOnFor(ownerSub)`.
   It reads the owner's stored flag with `composeFeaturesForOwner` and applies `featureOnForUser` with the mode of `sealed-artifacts` from `config.featureModes`.
   Pass it into the content app and the share page app as a new dependency, `sealed: (ownerSub: string) => Promise<boolean>`.
2. **The content host.**
   In `packages/api-server/src/modules/artifact-library/viewer/content-app.ts`, the middleware sets one `Content-Security-Policy` header after every response.
   For the artifact page route (`/a/:slug`, live or snapshot), when `deps.sealed(artifact.owner)` is true, the header becomes `sealPolicy({ self: true })` followed by the existing `frame-ancestors` directive.
   The handler knows the artifact and the middleware writes the header, so pass the fact through the request context.
   Leave the raw bytes route and the snapshot piece route as they are: they already send `sandbox`.
3. **The share page.**
   In `packages/api-server/src/modules/artifact-library/viewer/viewer-app.ts`, the middleware sets the share page's policy.
   When the artifact on the page is sealed, add `frame-src <content origin>` to it, from `deps.contentBaseUrl`.
   The share page frames nothing else, so this stops the artifact frame from going to any other host.
4. **Keep what must keep working.**
   A public interactive page's snapshot reads its pieces with `fetch` from the content host: `connect-src 'self'` covers it.
   An image artifact shows its raw bytes from the content host: `img-src 'self'` covers it.
   The share page's own relay scripts are on the share host and are not under the artifact's policy.
5. **The spec.**
   Create `packages/e2e/acceptance/features/artifacts/sealed-pages.feature` with the capability's description and this Rule: "A sealed artifact's share link loads nothing from another site".
   Give it one Example with a public artifact of Ada's that shows an image from another site, opened by Ben.
   No step of the suite opens a share link in a browser yet, so tag the Rule as the Rules in `sharing.feature` that wait for those steps are tagged, with the same kind of comment above it.

## Acceptance criteria

- [ ] With the owner's feature off, the content host and the share page send exactly the headers they send today.
- [ ] With it on, the response of the artifact page on the content host carries the sealed policy and `frame-ancestors` for the share origin.
- [ ] With it on, the share page's policy carries `frame-src` for the content origin only.
- [ ] The flag is read from the artifact's owner: a signed-out visitor of a public link gets the sealed page.
- [ ] A public interactive page's snapshot still shows its page data, and an image artifact still shows its image.
- [ ] `mise run //packages/e2e/acceptance:check:features` accepts the new feature file.

## Smoke test

Run `mise run //packages/api-server:check`, `mise run //packages/api-server:test` and `mise run check:comment-types`: the existing `share-viewer-app` and `artifact-library` suites pass.
On the local cluster, publish an HTML artifact with an outside image and a script that calls `fetch` on an outside address, and make it public.
With the feature off, `curl -sI` on the frame's address shows only `frame-ancestors` in the policy.
Turn the feature on, repeat the `curl`, and see the sealed policy.
Open the share link in a private window: the image is empty and the network panel shows no request to the outside address.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
