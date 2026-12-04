# Implementation notes

## Departures from the plan

- The first plan saved the runner by image ID. On the host that gives an archive with no tag (`RepoTags: null`). The guest's containerd image store names a loaded image by its manifest digest, so the guest couldn't tag it by the host's ID. The load uses a one-off transfer tag instead.

## Surprises

- In Docker's rules a bare `node_modules` pattern matches only at the context root, unlike Git's. The test fixture needed `**/node_modules`.
- The fake world had listed only tracked files, because other test files add files under the digest's inputs while they run. Listing by the build contexts sees those files as Docker would, so the launcher tests now inject a digest computed once.

## Open items

- Developers' engines keep the old shared `bench-intake-app:dev` and `bench-intake-personal-guest:dev` tags, about 2.6 GB on the developer's host. Checkouts on older code still use them. Once none does, `docker image rm bench-intake-app:dev bench-intake-personal-guest:dev` frees that space.
