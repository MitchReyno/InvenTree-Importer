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

`buildImages` tags the app and guest images `bench-intake-app:build-<random>` and `bench-intake-personal-guest:build-<random>`, passes those tags to the runner build, and removes them in a `finally`. The runner also gets a tag of its own, `bench-intake-runner-transfer:build-<random>`, and `buildImages` resolves with that tag. It is kept until the run is done with the image: if another build moves the runner tag, the build tag is the image's last, and removing it earlier would delete the image before the load. `releaseRunner` removes it after the refresh's load, at the end of setup, and, for the build beside the VM boot, when `startManagedVm` settles that build. `--iidfile` was not used: it can give a config digest that a containerd store doesn't resolve for `docker image tag`. Only the runner tag is checked to decide whether a build is needed, because the runner's label already covers every input.

Rejected: per-checkout tags. Two runs in one checkout (`pnpm dev` and `pnpm vm:setup`) would still share them.

### Load the exact image through a transfer tag

A current local runner is pinned before it is checked: `pinCurrentRunner` tags the runner tag's image `bench-intake-runner-transfer:pin-<random>` and reads its labels through the pin, so the image it checked can't be deleted by another build moving the runner tag before the load. A stale pin is removed at once; a current one is released like a build tag. `currentLocalRunner`, which only compares digests, reads the ID and labels in one inspection. `loadRunner(context, reference)` tags the pin or build tag `bench-intake-runner-transfer:load-<random>` on the host and saves that tag. In the guest it loads the archive and moves the runner tag to the transfer tag only if the load exited 0 and its output reports no `Error unpacking` or `no space left on device`: the containerd store can report a failed unpack and still exit 0. A trap removes the guest's transfer tag however the script ends. The host's transfer tag is removed in a `finally`.

The refresh loads the runner `startLocalBuild` built if it built the digest the refresh computed. Otherwise it pins and loads a current local runner, and builds only when there is none. Setup loads the runner its images step pinned or built.

Rejected: `docker save <ID>`. The archive has no tag, and the guest's containerd store names the loaded image by a digest the host doesn't know.

These tag repositories are reserved: a runner tag in one of them is refused.

### Inputs from the build contexts

`sourceDigest` walks each copy source of the runner chain's stages and of the guest Dockerfile, and keeps what that context's `.dockerignore` sends. A source is read as BuildKit resolves it from the context root: `/LICENSE`, `./LICENSE` and `././LICENSE` are one path, and `..` stops at the root. `ignoreMatcher` follows Moby's rules:

- Patterns are cleaned and lose a leading `/`.
- `**` spans directories; `*` and `?` stay within one.
- A pattern matches a path or any of its parents, and the last pattern to match decides.

As in Moby, a pattern with no wildcard matches exactly, one ending in its only `**` matches a prefix, and one starting with `**` and no other wildcard matches a suffix (`**.ts` matches `src/main.ts`).

The walk skips an ignored directory unless a `!` pattern could re-include something under it. Each context's ignore file is the first that exists of `<Dockerfile>.dockerignore` and the context's `.dockerignore`, as BuildKit picks it; each Dockerfile and every candidate ignore file are inputs, so one appearing changes the digest.

Each entry is hashed as COPY reproduces it: a directory by its path and permission bits (so an empty one counts, and an excluded one Docker recreates for a re-included file under it is listed), a link by its target text, a file by its permission bits and content. Any other entry, such as a FIFO, is hashed by its kind and mode without being read, so it can't block. A link inside a copied directory stays a link. A source whose own path goes through a link is refused: BuildKit resolves that link inside the context, which the walk doesn't reproduce. A Dockerfile or ignore file is checked before it is read: one that is a link, or not a regular file, such as a FIFO that could block the read, is refused. A link is refused because Buildx sends the Dockerfile's directory as an input of its own, so a link there can resolve to something other than the checkout file. Files hard-linked together are hashed as one group, because COPY keeps them linked. A `RUN --mount` or heredoc is refused in the guest Dockerfile as in the runner chain. A wildcard or variable in a `COPY` source is refused, since the walk finds sources by path.

The ignore file is read as Moby reads it: a leading BOM is dropped, and only a `#` in the first column starts a comment. Patterns compile as Moby compiles them: `^` is not escaped, so `[^a]` is a negated class; an escaped `-` in a class is a hyphen, not a range; and matching is by code point. A leading `/` is dropped before the matcher reads `!`, so `/!path` re-includes as it does in Docker. An escaped letter or digit, which Go's regexp reads as a class or control character, is refused. Quoted or escaped `COPY` sources are refused, since BuildKit unquotes them. Each part of a `COPY` source's path, and of each Dockerfile and ignore file, must be listed in its directory under exactly that spelling, so on a case-insensitive volume `LICENSE` doesn't find `license`. Inside a continued instruction, comment and blank lines are skipped, and the next line follows on directly with no space added, as BuildKit joins them. A parser directive setting another escape character, an `ONBUILD` trigger and a heredoc, numbered (`3<<EOF`) or not, are refused. A pruning prefix ends at a `^`, which Moby's compiler reads as an anchor, and `**` compiles to `[^\n]*`, as Go's `.` excludes only a newline. A comment line is skipped wherever it is, so one ending in `\` continues nothing, and a leading BOM is dropped before directives are read. Only an instruction's leading words are flags, as BuildKit stops at the first other. A `FROM` that stays unresolved after its `ARG` defaults are applied is refused, unless it is a plain reference to an `ARG` without a default, an image the build supplies. A pin whose `docker image tag` fails is removed too, in case the engine made it before the command failed. Each path is matched as Moby's `MatchesUsingParentResults` matches it while BuildKit walks: patterns in order, a pattern a parent directory matched carried over, a plain pattern checked only while the path is sent and a re-including one only while it is excluded. The walk passes each directory's result to what it holds. When pruning, only a re-including pattern after the last pattern the directory matched makes the walk go into it.

The tests inject a digest computed once (`digestOf`). Other test files add and remove files under the inputs while they run, and the digest now sees those files as Docker would.

Rejected: a dependency for the matcher (see the proposal).

## State, authority and failure behavior

If removing a host tag fails, the run is not stopped. Unless `docker image ls` answers and shows the tag gone, it is named on standard error with the command that removes it. The guest's cleanup checks the same way. A failed guest load or re-tag fails the load, and the guest reports a transfer tag it could not remove.

## Limits

- **Edits during a build.** The digest is read before the build reads the files. An edit saved after that is in the image under the earlier digest. Kept, the edit makes the next start rebuild, since the checkout's digest no longer matches. Reverted before the next start, the image keeps the edit under the checkout's digest. Closing that needs the build to read a staged copy of exactly the hashed files, which is out of scope.
- **Extended attributes.** The digest doesn't hash extended attributes. BuildKit can carry some through `COPY`, so changing only an attribute leaves the runner current. The builds run in Docker Desktop's Linux VM from a macOS checkout, where an attribute change alone isn't expected to reach the image (not tested); hashing them would rebuild for macOS metadata such as quarantine flags.
- **One runner tag per VM.** Two checkouts that share one VM and runner tag replace each other's runner and services by design, as before. The guarantee is per run: what a run loads is what it built or checked.

## Verification strategy

- **Fake host and guest:** the runner must be built from that build's own base tags, and no build or transfer tag may remain. A runner tag moved by another build between the build and the load must not change what is loaded. Running this test against code that loads the image the runner tag names makes it fail.
- **Guest script:** the real guest load script, run with a stub `sudo docker`, moves the runner tag only after a clean load, and drops the transfer tag after a failed load or a failed unpack reported with exit 0.
- **Digest tests:** cover the matcher rules, the walk, and the digest's response to Git-ignored and Docker-ignored files.
- **Against BuildKit:** the walk's listing is compared with what BuildKit actually sends, for each real ignore file.
- **Live:** a refresh against the developer's VM, with the tags afterwards checked on both engines.
