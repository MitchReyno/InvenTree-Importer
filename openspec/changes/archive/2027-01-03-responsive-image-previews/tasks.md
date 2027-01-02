# Implementation and delivery tasks

## Plan context

- Change name: `responsive-image-previews`.
- Related changes: none.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: the existing sizing rules, region-crop cache, `ModalFrame` and `PanZoomStage`.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                             | Prerequisites |
| ---- | ---------------- | --------------------------------------------------- | ------------- |
| 1    | Behaviour        | Reads list preview sizes, and photo views have them | None          |
| 2    | Behaviour        | Every image offers the sizes it has                 | Task 1        |
| 3    | Behaviour        | Every image shows a skeleton until it loads         | None          |
| 4    | Behaviour        | Small images open a larger view                     | Tasks 2 and 3 |
| 5    | Sync and archive | Specs synced and change archived                    | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible                                                              | Prerequisites and merge order | Base, branch and subject                                                                                                                         | Verification and merge gates                        |
| ------ | --------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| PR-A   | Sizes, skeletons and the larger view    | Tasks 1 to 4            | All four change the same image components, so splitting them would rewrite each file twice | None                          | Base `main`; branch `feat/responsive-image-previews`; subject `feat(responsive-image-previews): load, show and enlarge images at the right size` | Checks in tasks 1 to 4, exact-head review, CI green |
| PR-Z   | Sync delta specs and archive the change | Task 5                  | Closes the change once the work has merged                                                 | PR-A merged                   | Base `main`; branch `docs/responsive-image-previews-archive`; subject `docs(responsive-image-previews): sync specs and archive`                  | Overlap check, strict validation, review, CI green  |

## 1. List preview sizes in the API

- PR delivery: PR-A.

- Outcome: a client knows every size an image is served at without repeating the server's rule.

- Scope and approach: `contracts/src/media.ts` and the reads in DA-1; the route and cache in DA-2.

- Prerequisites: None.

- Acceptance: the delta scenarios of "Media preview renditions" and "Sized photo views in session history".

- TDD approach: failing contract, projection and route cases first.

- Verification: the contract suite with the client-level ledger, the touched unit files, and the PostgreSQL files for the inbox, history, figures and photo-view crops.

- Risks and decisions: DA-1's choice of expected sizes.

- [x] 1.1 Add the size list to the contracts, raise the client level and regenerate.

- [x] 1.2 Send sizes for pages, the batch thumbnail, history photos, figures and proposed crops.

- [x] 1.3 Serve and cache photo views by size.

## 2. Offer every size an image has

- PR delivery: PR-A.

- Outcome: each image loads a size that suits its box and screen.

- Scope and approach: `frontend/src/media/images.ts` and the surfaces in the proposal.

- Prerequisites: Task 1.

- Acceptance: the delta scenarios of "Media previews fit their surface" and "Frames take their size from listed dimensions".

- TDD approach: a failing component case for each surface without `srcset`.

- Verification: the touched frontend tests, and the history photo in a browser.

- Risks and decisions: None.

- [x] 2.1 Build `srcset` from the listed sizes.

- [x] 2.2 Use it for history photos, observation crops, the batch thumbnail, question pictures and proposed crops.

- [x] 2.3 Remove the unsized image from `PhotoStage`.

## 3. Show a skeleton until an image loads

- PR delivery: PR-A.

- Outcome: a loading image looks like one.

- Scope and approach: `LoadingImage`, as DA-3 says, in place of every `<img>`.

- Prerequisites: None.

- Acceptance: the delta scenarios of "Images show a skeleton until they load".

- TDD approach: failing cases for load, error, another picture and a sharper size.

- Verification: the touched frontend tests, `pnpm lint:frontend`, and a throttled load in a browser.

- Risks and decisions: None.

- [x] 3.1 Add `LoadingImage` and use it for every image.

- [x] 3.2 Refuse bare images by lint.

## 4. Open images larger

- PR delivery: PR-A.

- Outcome: small images can be looked at closely where they are.

- Scope and approach: `EnlargeButton` and `ImagePreviewDialog`, as DA-4 says.

- Prerequisites: Tasks 2 and 3.

- Acceptance: the delta scenarios of "Small images open a larger view".

- TDD approach: a failing component case for the dialog and for each surface.

- Verification: the touched frontend tests, and keyboard use in a browser.

- Risks and decisions: a dialog opened from a popover, which its own test covers.

- [x] 4.1 Share the zoom buttons and add the dialog and button.

- [x] 4.2 Use them on the surfaces the requirement names.

- [x] 4.3 Update the frontend, contracts and intake-server guides.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are in the main specs, every box is checked, and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change responsive-image-previews`, strict validation, and post-merge checkout cleanup.

- [x] 5.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 5.2 Run `pnpm openspec:overlap --change responsive-image-previews`, then sync the delta specs into the main specs.

- [x] 5.3 Record final open items in `notes.md`, archive the change and repair active links.

After PR-Z merges, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
