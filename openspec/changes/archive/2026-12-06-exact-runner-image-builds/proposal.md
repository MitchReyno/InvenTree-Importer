# Change proposal

## Problem and intended outcome

The `streamline-dev-vm-startup` change left two open items in its `notes.md`, both from independent review:

- **Concurrent builds share engine-wide tags.** Every runner build tagged its base images `bench-intake-app:dev` and `bench-intake-personal-guest:dev`, and the runner build read them back by those names. Two checkouts building at once on one Docker engine could therefore package the other checkout's app under their own digest. The load then sent whatever the runner tag named when it ran.
- **Git-ignored files the build still copies.** The digest listed its inputs with `git ls-files --exclude-standard`. A file that Git ignores but the build context still sends and a stage copies, such as one in a local exclude file, didn't change it. Editing only that file left the runner marked current.

A runner image carrying a digest should hold exactly the sources that digest describes, and the image loaded into the guest should be the one the run built or checked.

## Change identity and linked items

Change name: `exact-runner-image-builds`.

Linked BI items: None. This closes the open items of `streamline-dev-vm-startup`.

## Current behavior and evidence

- `buildImages` in `tooling/dev/vm-provision.cjs` tagged `bench-intake-app:dev` and `bench-intake-personal-guest:dev`, and passed those names to `runner.Dockerfile` as `APP_IMAGE` and `PERSONAL_TOOLS_IMAGE`. `loadRunner` ran `docker save` on the runner tag.
- `inputFiles` in `tooling/dev/runner-digest.cjs` ran `git ls-files --cached --others --exclude-standard` over the copy sources. Docker decides what a context sends with its `.dockerignore` instead. Both review findings are recorded in `openspec/changes/archive/2026-12-06-streamline-dev-vm-startup/notes.md`.

## Scope and non-goals

Included:

- Give each build's app and guest images tags of their own, pass those to the runner build, and remove them once the runner is built.
- Hold the runner under a tag of the run's own, the build's tag or a pin made before the digest check, until it is loaded, and load that exact image. On the host it gets a one-off transfer tag; in the guest the runner tag is moved to it and the transfer tag dropped.
- List the digest's files as each build context sends them, by its `.dockerignore`, rather than through Git.

Not included:

- Removing the old shared `bench-intake-app:dev` and `bench-intake-personal-guest:dev` tags from developers' engines. Checkouts on older code still use them.
- Edits made while a build runs. A build reads the files after the digest is computed, as before.

## Reuse and dependency assessment

| Option | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Per-build base tags, removed after the build | No two builds share a name, and nothing is left behind. | The images go once their tags do; BuildKit's cache keeps the layers, so a rebuild stays quick. | Docker `image rm` removes a tag and leaves an image other tags hold. | None. |
| Per-checkout base tags | One tag per checkout, overwritten in place. | Two runs in one checkout still share them, and each checkout leaves its own images behind. | — | Rejected. |
| `docker save <image ID>` | Exact. | The archive has no tag. The guest's containerd image store names a loaded image by its manifest digest, not the host's config ID, so the guest can't tag it by the host's ID. | `docker save` of an image ID on the host, 2026-12-04: `RepoTags` was `null`. | Rejected. |
| A one-off transfer tag for the load | Exact, and the guest re-tags what it loaded by name. | The guest must drop the transfer tag afterwards. | Live refresh on the developer's VM, 2026-12-04. | Chosen. |
| `@balena/dockerignore` | A port of Docker's matcher. | A new dependency for about 60 lines. Last released in 2020. | npm registry, 2026-12-04. | Not needed. |
| Own matcher following Moby's pattern rules | No dependency, and it is tested against BuildKit. | Must follow Docker's rules exactly. | Compared with what BuildKit sent for each of the three real ignore files, in a checkout with Git-ignored files, 2026-12-04: no file missing or extra. | Chosen. |

## Capabilities

### New capabilities

None.

### Modified capabilities

- `development-launcher`: a new requirement that each runner image holds exactly the sources its digest describes, and that the loaded image is the one the run built or checked.

## Impact and dependencies

Development tooling only: `tooling/dev/vm-provision.cjs`, `tooling/dev/vm-setup.cjs`, `tooling/dev/runner-digest.cjs`, their tests and `docs/development.md`. Runner tags in `bench-intake-app`, `bench-intake-personal-guest` and `bench-intake-runner-transfer` are now refused as reserved.

## Open decisions and assumptions

None.
