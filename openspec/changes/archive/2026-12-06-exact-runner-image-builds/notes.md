# Implementation notes

## Departures from the plan

- The first plan saved the runner by image ID. On the host that gives an archive with no tag (`RepoTags: null`). The guest's containerd image store names a loaded image by its manifest digest, so the guest couldn't tag it by the host's ID. The load uses a one-off transfer tag instead.

## Surprises

- Review found that `--iidfile` can name a config digest that a containerd image store won't resolve for `docker image tag`. The runner build now gets a tag of its own, which the load uses. Round 2 kept that tag until the load, and round 3 found the same gap for a runner found current, which is now pinned under a tag of its own before its labels are read.
- Moby compiles a pattern that starts with `**` and has no other wildcard as a suffix match, not a regex, so `!**.ts` re-includes `src/main.ts`. The matcher follows that.
- The containerd image store can report a failed unpack and still exit 0, so the guest checks the load's output before it moves the runner tag.
- Docker recreates the excluded parent directories of re-included files, with their modes, so the walk lists those too. Compared again with BuildKit's output for the three real contexts, directories included: no entry missing or extra.
- Review round 2 found that removing the runner's build tag inside `buildImages` could delete the image if another build had moved the runner tag. The fake now deletes an image with its last tag, which catches it.
- In Docker's rules a bare `node_modules` pattern matches only at the context root, unlike Git's. The test fixture needed `**/node_modules`.
- The fake world had listed only tracked files, because other test files add files under the digest's inputs while they run. Listing by the build contexts sees those files as Docker would, so the launcher tests now inject a digest computed once.
- Local review ran eight rounds. Rounds 5 to 8 found only Dockerfile and ignore-pattern edge cases absent from this repository's files, each fixed or refused; the user chose to stop there, so round 8's fixes had no review round of their own.

## Open items

- Developers' engines keep the old shared `bench-intake-app:dev` and `bench-intake-personal-guest:dev` tags, about 2.6 GB on the developer's host. Checkouts on older code still use them. Once none does, `docker image rm bench-intake-app:dev bench-intake-personal-guest:dev` frees that space.

## Archive

2026-12-06T19:15+1100 — Synced to the main specs and archived. Merged as #319. Added its three requirements to development-launcher. The developer-host tag cleanup above stays open.
