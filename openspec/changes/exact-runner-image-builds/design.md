# Design assessment

## Context and grounding

`buildImages` in `tooling/dev/vm-provision.cjs` builds the app image (`runtime` target), the guest image, and the runner from both. `loadRunner` pipes `docker save` into the guest's `docker load`. `vm:setup` (`ensureImages`, `ensureRunnerLoaded`) and the `pnpm dev` refresh (`startLocalBuild`, `refreshRunner`) in `tooling/dev/vm-setup.cjs` call them. `sourceDigest` in `tooling/dev/runner-digest.cjs` hashes the build's inputs, and each image carries the result as a label.

## Goals and constraints

- A runner labelled with a digest holds exactly the sources that digest covers, whatever other builds run on the same engine.
- The guest gets the image the run built or checked.
- No tags are left behind on either engine.
- The digest covers the files Docker sends, no more and no fewer.

## Decisions and alternatives

### Build-unique base tags

`buildImages` tags the app and guest images `bench-intake-app:build-<random>` and `bench-intake-personal-guest:build-<random>`, passes those tags to the runner build, and removes them in a `finally`. The runner build writes its image ID with `--iidfile`, and `buildImages` resolves with it. Only the runner tag is checked to decide whether a build is needed, because the runner's label already covers every input.

Rejected: per-checkout tags. Two runs in one checkout (`pnpm dev` and `pnpm vm:setup`) would still share them.

### Load by image ID through a transfer tag

`currentLocalRunner` reads a runner's ID and labels in one `docker image inspect`, so the ID it returns carries the digest it checked. `loadRunner(context, imageId)` tags that ID `bench-intake-runner-transfer:load-<random>` on the host and saves that tag. In the guest it loads the archive, tags the transfer tag as the runner tag, and removes the transfer tag. The host's transfer tag is removed in a `finally`.

The refresh loads the ID that `startLocalBuild` built if it built the digest the refresh computed. Otherwise it loads a current local runner, and builds only when there is none. Setup loads the ID its images step found or built.

Rejected: `docker save <ID>`. The archive has no tag, and the guest's containerd store names the loaded image by a digest the host doesn't know.

These tag repositories are reserved: a runner tag in one of them is refused.

### Inputs from the build contexts

`sourceDigest` walks each copy source of the runner chain's stages, plus the guest directory, and keeps what that context's `.dockerignore` sends. `ignoreMatcher` follows Moby's rules:

- Patterns are cleaned and lose a leading `/`.
- `**` spans directories; `*` and `?` stay within one.
- A pattern matches a path or any of its parents, and the last pattern to match decides.

The walk skips an ignored directory unless a `!` pattern could re-include something under it. Each Dockerfile and its ignore file are always inputs.

The tests inject a digest computed once (`digestOf`). Other test files add and remove files under the inputs while they run, and the digest now sees those files as Docker would.

Rejected: a dependency for the matcher (see the proposal).

## State, authority and failure behavior

If tag removal fails, the run is not stopped: a tag left by a crash names an image no build reads again. A failed guest re-tag fails the load, and the transfer tag is still removed.

## Verification strategy

- **Fake host and guest:** the runner must be built from that build's own base tags, and no build or transfer tag may remain. A runner tag moved by another build between the build and the load must not change what is loaded. Running this test against code that loads the image the runner tag names makes it fail.
- **Digest tests:** cover the matcher rules, the walk, and the digest's response to Git-ignored and Docker-ignored files.
- **Against BuildKit:** the walk's listing is compared with what BuildKit actually sends, for each real ignore file.
- **Live:** a refresh against the developer's VM, with the tags afterwards checked on both engines.
