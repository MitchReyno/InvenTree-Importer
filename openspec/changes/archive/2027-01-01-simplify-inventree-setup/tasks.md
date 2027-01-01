# Implementation and delivery tasks

## Plan context

- Change name: `simplify-inventree-setup` (appears in every delivering branch and commit/PR subject).
- Related changes: see the [proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`access-identity`](specs/access-identity/spec.md) and [`development-launcher`](specs/development-launcher/spec.md) deltas.
- Reuse decision: extend the launcher's settings. No new package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                         | Prerequisites         |
| ---- | ---------------- | --------------------------------------------------------------- | --------------------- |
| 1    | Behaviour        | InvenTree permissions decide who signs in                       | None                  |
| 2    | Behaviour        | One setting turns on sign-in for the local InvenTree            | 1                     |
| 3    | Behaviour        | Logging in to the local InvenTree leads to the authorise prompt | None                  |
| 4    | Behaviour        | A server can be connected, saved and used by plain `pnpm dev`   | 2                     |
| 5    | Sync and archive | Specs synced and change archived                                | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                              | Task/checklist coverage | Why this boundary is sensible                                   | Prerequisites and merge order | Base, branch and subject                                                                                                                             | Verification and merge gates                                                                                    |
| ------ | -------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | Sign-in by permission, local sign-in by one setting, and the way back after logging in | Tasks 1, 2 and 3        | The access rule is reviewed apart from the larger launcher work | The plan                      | Base `main`; branch `feat/simplify-inventree-setup-sign-in`; subject `feat(simplify-inventree-setup): let InvenTree permissions decide who signs in` | Access and launcher tests, security review, review, CI green                                                    |
| PR-B   | Connect, saved servers and the default                                                 | Task 4                  | One usable feature: saving is no use without choosing           | PR-A                          | Base `main`; branch `feat/simplify-inventree-setup-connect`; subject `feat(simplify-inventree-setup): connect and save a real InvenTree`             | Launcher tests on a terminal, security review, review, CI green                                                 |
| PR-Z   | Sync delta specs into main specs and archive the change                                | Task 5                  | Closes the change once all delivered work has merged            | Every other bundle merged     | Base `main`; branch `docs/simplify-inventree-setup-archive`; subject `docs(simplify-inventree-setup): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

## 1. Let InvenTree permissions decide who signs in

- PR delivery: PR-A.

- Outcome: any InvenTree user with the needed permissions can sign in, and no setting names an owner.

- Scope and approach: design S1 and S2. `intake-server/src/access/`, `intake-server/src/main.ts`, `contracts/src/access.ts` and the frontend's sign-in failures.

- Prerequisites: None.

- Acceptance: the `access-identity` delta.

- TDD approach: RED with a second user who has the permissions; sign-in refuses them today.

- Verification: the access unit and integration tests, `frontend/src/App.access.feature.test.tsx`, and a security review of the diff.

- Risks and decisions: IS-1. A session must still end when its server, client or target changes.

- [x] 1.1 RED: add two users at once, one without permissions, mismatched tokens, and the refused setting.

- [x] 1.2 GREEN: take the user from the tokens, compare the rest of the binding, and refuse the owner setting.

- [x] 1.3 Remove the sign-in failure only the owner rule used, and log the InvenTree user ID at sign-in.

- [x] 1.4 Correct the guides, the architecture and the `access-sign-in` register entry. Say who a reading app admits.

## 2. Turn on local sign-in with one setting

- PR delivery: PR-A.

- Outcome: `INTAKE_ACCESS_MODE=inventree-login` is enough with the local InvenTree.

- Scope and approach: design S3. `intake-server/src/dev/local-inventree.ts`, `tooling/dev.cjs` and `tooling/dev/stack.cjs`.

- Prerequisites: task 1, which removes the owner.

- Acceptance: "Local sign-in needs one setting".

- TDD approach: RED with the mode alone; the app reports `setup_required` today.

- Verification: unit tests, then one real start and sign-in against the local InvenTree.

- Risks and decisions: the secret never goes to a directory the operator named.

- [x] 2.1 RED: add the mode alone, a reset InvenTree, a client set by hand, and an operator's secrets directory.

- [x] 2.2 GREEN: read the local client, pass its ID and keep its secret in the app's folder.

- [x] 2.3 Shorten the local sign-in guide.

## 3. Return to the authorise prompt after logging in

- PR delivery: PR-A.

- Outcome: a browser logged out of the local InvenTree needs one press of **Sign in with InvenTree**.

- Scope and approach: design S7. `tooling/inventree-dev/proxy/` and `compose.yaml`, and the sign-in guide for real servers.

- Prerequisites: None.

- Acceptance: "Local InvenTree login returns to the authorise prompt".

- TDD approach: RED with a browser that logs in from an authorization request; it ends on the home page today.

- Verification: the browser check through the real proxy, and a check that other login addresses still reach InvenTree.

- Risks and decisions: an existing local stack must pick up the new proxy settings on its next start.

- [x] 3.1 RED: test the page on its own, and log in once through the real proxy in a browser, by hand. Change the existing sign-in check's four signed-out cases, which expect the home page and would now meet the rule.

- [x] 3.2 GREEN: add the rule and its page, and make `up` apply them to a stack that already runs.

- [x] 3.3 Give the rule for a real server's proxy in the sign-in guide, with its limit for outside login providers.

## 4. Connect and save a real server

- PR delivery: PR-B.

- Outcome: an operator sets up a real server by answering questions, and plain `pnpm dev` uses it.

- Scope and approach: design S4 to S6. New modules in `tooling/dev/` for saved servers, the checks and the command, and a step that applies the saved server in the commands S4 names.

- Prerequisites: PR-A.

- Acceptance: the remaining `development-launcher` requirements.

- TDD approach: RED with a saved server's folder, which nothing reads today, then with the command on a terminal.

- Verification: unit tests for choosing and translating, a functional test of the command on a terminal against a stand-in HTTPS server, and a security review. No real server is used.

- Risks and decisions: IS-2. Other checkouts must keep using the mock.

- [x] 4.1 RED: add the order in S5, each row of the settings table in S4, read-only from the shell and the env file, unknown options, other checkouts, damaged servers, and the same settings from an env file.

- [x] 4.2 GREEN: apply the saved server, hold its lock (kept through a pause, if #1743 has merged), and name what is used and what is ignored.

- [x] 4.3 RED: add each connect check, a wrong answer asked again, stopping part-way, a changed address, another writer, leftover folders, a server in use and no terminal.

- [x] 4.4 GREEN: add `pnpm dev:connect` and its designation step.

- [x] 4.5 Check every command that reads the launcher's settings, and every one that looks through the state directory.

- [x] 4.6 Rewrite the setup parts of the live app and sign-in guides around the command, and keep the settings as a reference.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change simplify-inventree-setup`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 5.2 Run `pnpm openspec:overlap --change simplify-inventree-setup`, then sync the delta specs into the main specs. Correct the `access-identity` purpose, which names one configured owner.

- [x] 5.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
