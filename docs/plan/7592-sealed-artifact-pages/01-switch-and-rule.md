# 01 — The switch and the rule

**Part of:** Sealed artifact pages — see [README](./README.md)

## Context

This slice adds the internal feature that turns sealing on, and writes the policy once, as a pure function that the later slices use.
Nothing is sealed yet after it.
It also settles the one condition the grilling left on the allowed hosts: whether `esm.sh` is safe for hand-written HTML.

## Implementation plan

Apply the `/typescript-engineering` skill.

1. **The feature id.**
   Add `"sealed-artifacts"` to `featureIdSchema` in `packages/api-server-api/src/modules/features/schemas.ts`.
   Add its entry to `FEATURES` in `packages/api-server-api/src/modules/features/modes.ts`: level `internal`, issue `7592`, and `since` set to the next release after the newest tag.
   Add the id to the list in `platform.internalFeatures` in `helm/templates/_validators.tpl`.
2. **The switch.**
   Add the row to `packages/ui/src/modules/features/lib/feature-rows.ts`.
   Label: "Sealed artifacts".
   Description: "Your artifacts load nothing from other sites and cannot send data to them.
   An artifact that needs an outside image or library shows gaps until its agent fixes it."
3. **The policy.**
   Create `packages/api-server/src/modules/artifact-library/domain/page-seal.ts` with:
   - `SEALED_LIBRARY_HOSTS`: `https://cdnjs.cloudflare.com`, `https://esm.sh`, `https://cdn.tailwindcss.com`.
   - `sealPolicy(opts: { self: boolean }): string`, which returns the directives of the policy.
     Start from `default-src 'none'`.
     Scripts and styles: inline, plus the library hosts.
     Fonts: `data:` plus the library hosts.
     Images and media: `data:` and `blob:` only, plus `'self'` when `opts.self` is true.
     `connect-src`: `'self'` when `opts.self` is true, else `'none'`.
     `frame-src 'none'`, `form-action 'none'`, `base-uri 'none'`.
   - `opts.self` is true on the content host, where an image artifact and the pieces of a public snapshot come from the same host, and false in the app's shell, which has no origin.
4. **Find the smallest set that the platform's own viewers need.**
   The React viewer compiles in the browser and imports modules; the Markdown and code viewers load scripts and styles from cdnjs.
   Render each kind under the policy and add only what the browser reports as blocked, for example `'unsafe-eval'` or `blob:` for scripts.
   Write down in the pull request body which additions were needed and why.
5. **Check `esm.sh`.**
   Read its documentation for any address form that makes it fetch from, or redirect to, a server that the caller names.
   If one exists, split the hosts: `esm.sh` stays in the policy for React artifacts only, and `sealPolicy` takes the artifact kind.
   Record the outcome in the pull request body.
6. **The tracking issue.**
   The features page requires the label `feature:internal` on the feature's tracking issue.
   Ask the person who drives this work to add it to issue 7592; do not add it yourself.

## Acceptance criteria

- [ ] "Sealed artifacts" is on the Internal features tab of Settings, off by default, and the choice survives a reload.
- [ ] An install whose `features` value names `sealed-artifacts` fails chart validation, as for every internal feature.
- [ ] `sealPolicy` is the only place that names the allowed hosts and the directives.
- [ ] The pull request body states the result of the `esm.sh` check and each directive added in step 4.
- [ ] No artifact renders differently with the feature on or off.

## Smoke test

Run `mise run //packages/api-server-api:check`, `mise run //packages/api-server:check`, `mise run //packages/ui:check` and `mise run check:comment-types`.
Run `mise run //packages/api-server:test` and `mise run //packages/ui:test`: the suites that read the feature contract pass with the new id.
On the local cluster, open Settings, find the Internal features tab, and turn "Sealed artifacts" on and off.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
