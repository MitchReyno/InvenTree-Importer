# Implementation and delivery tasks

## Plan context

- Change name: `bi-083-sign-in-with-inventree` (appears in every delivering branch and commit/PR subject).
- Related changes: follows [`bi-042-write-to-real-inventree`](../archive/2026-12-23-bi-042-write-to-real-inventree/proposal.md); coordinates with [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/proposal.md) on the live channel.
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`access-identity`](specs/access-identity/spec.md), [`approval-preparation`](specs/approval-preparation/spec.md), [`live-updates`](specs/live-updates/spec.md) and [`operations-backup-restore`](specs/operations-backup-restore/spec.md) deltas.
- Reuse decision: `openid-client` for the protocol, and `@fastify/cookie` with an application-owned session row.
- Review scope: one owner on a loopback or tailnet origin. A finding blocks when someone can see workspace data or approve without a granted check, when a secret leaks, or when the owner loses saved work in normal use.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                   | Outcome                                                   | Prerequisites               |
| ---- | ---------------------- | --------------------------------------------------------- | --------------------------- |
| 1    | Investigation, tooling | InvenTree's provider is proved, or the change stops       | None                        |
| 2    | Behavior               | Sign-in creates a session for the configured owner only   | Task 1; PM-3, PM-4 and PM-5 |
| 3    | Behavior               | No workspace data or approval without a granted check     | Task 2; PM-1 and PM-2       |
| 4    | Behavior               | The operator can sign in, recover and sign out in the app | Task 3                      |
| 5    | Tooling, documentation | The mode can be set up, run locally and restored          | Task 4                      |
| 6    | Sync and archive       | Specs synced and change archived                          | Every other PR merged       |

## PR delivery map

| Bundle | Outcome and included work                               | Task/checklist coverage | Why this boundary is sensible                                              | Prerequisites and merge order | Base, branch and subject                                                                                                                  | Verification and merge gates                                         |
| ------ | ------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| PR-A   | Local InvenTree provider setup and the repeatable check | Task 1                  | Decides whether the rest is worth building; touches no application code    | None                          | Base `main`; `chore/bi-083-sign-in-with-inventree-provider`; `chore(bi-083-sign-in-with-inventree): prove InvenTree sign-in locally`      | Check results on the PR, review, CI green                            |
| PR-B   | Protocol, owner binding and sessions                    | Task 2                  | The security-critical part, reviewed alone; startup still refuses the mode | PR-A                          | Base `main`; `feat/bi-083-sign-in-with-inventree-sessions`; `feat(bi-083-sign-in-with-inventree): create sessions from InvenTree sign-in` | Task 2 checks, security-focused review, CI green                     |
| PR-C   | Access check, route gate, approval and live updates     | Task 3                  | One rule applied at every entry point                                      | PR-B                          | Base `main`; `feat/bi-083-sign-in-with-inventree-access`; `feat(bi-083-sign-in-with-inventree): require InvenTree permissions`            | Task 3 checks, sequence test at the deep profile, review, CI green   |
| PR-D   | Pages, account menu and recovery; the mode is allowed   | Task 4                  | The first point where the mode works for a person                          | PR-C                          | Base `main`; `feat/bi-083-sign-in-with-inventree-pages`; `feat(bi-083-sign-in-with-inventree): add sign-in and access pages`              | Task 4 checks, demo recording, review, CI green                      |
| PR-E   | Launcher, gateway, setup guide, readiness and restore   | Task 5                  | Operation of a finished feature                                            | PR-D                          | Base `main`; `feat/bi-083-sign-in-with-inventree-setup`; `feat(bi-083-sign-in-with-inventree): support sign-in in setup and restore`      | Task 5 checks and walkthrough, review, CI green                      |
| PR-Z   | Sync delta specs into main specs and archive the change | Task 6                  | Closes the change once all delivered work has merged                       | Every other bundle merged     | Base `main`; `docs/bi-083-sign-in-with-inventree-archive`; `docs(bi-083-sign-in-with-inventree): sync specs and archive`                  | Overlap check, strict validation, no unchecked box, review, CI green |

## 1. Prove InvenTree's provider

- PR delivery: PR-A.

- Outcome: a repeatable check shows what InvenTree 1.5.0's OAuth2/OIDC provider really does, and Mitch decides whether to continue.

- Scope and approach: `tooling/inventree-dev` turns on the `OIDC` flag, and creates a confidential RS256 client, an owner test user and an underprivileged test user. A script then runs the flow. Client values stay in private state, like the existing tokens.

- Prerequisites: None. Applying the setup recreates `inventree-server`, so agree a time with other sessions first, as `docs/development.md` asks.

- Acceptance: each check below has a recorded result.

- TDD approach: not test-first, because this observes another system. The script is the evidence and stays for upgrade checks.

- Verification: the script against the local InvenTree, plus the existing `tooling/inventree-dev` tests. Never run it against a real InvenTree.

- Risks and decisions: PM-5. If a needed behavior is missing, stop here.

- [ ] 1.1 Enable the flag and create the client and test users idempotently, keeping existing data and tokens.

- [ ] 1.2 Write the check script and record results for:
  - [ ] 1.2.1 Discovery, issuer and signing keys, and the code flow with PKCE, `state` and `nonce`.
  - [ ] 1.2.2 Return to the authorization request after InvenTree's own login page, starting signed out, with and without MFA.
  - [ ] 1.2.3 `sub` equal to `pk` from `/api/user/me/`, and roles from `/api/user/me/roles/`, using an OAuth token.
  - [ ] 1.2.4 Role and scope enforcement: a role without the scope, a scope without the role, and each endpoint the app reads.
  - [ ] 1.2.5 Refresh rotation, reuse of an old refresh token, concurrent refresh and revocation.
  - [ ] 1.2.6 A deactivated user and a removed role, with tokens that were valid before.
  - [ ] 1.2.7 `prompt=login` for using another account.

- [ ] 1.3 Update the design where results differ from it, and record Mitch's decision on PM-5.

## 2. Create sessions from InvenTree sign-in

- PR delivery: PR-B.

- Outcome: a completed sign-in by the configured owner creates a session. Nothing else does.

- Scope and approach: a new `intake-server/src/access` module with its service, repositories and routes; the migration; the session contracts; bootstrap's access states, with `permission_gate: not_checked` replacing `deferred_T11` in development-key mode; `INTAKE_ACCESS_MODE` and its settings. Startup refuses `inventree-login` outside tests.

- Prerequisites: PR-A merged, and decisions PM-3, PM-4 and PM-5.

- Acceptance: "Sign in with InvenTree", "Only the configured owner may sign in", "Sessions expire and can be ended" and "Sign-in secrets stay on the server".

- TDD approach: RED with integration tests against a test issuer for each protocol failure and for a different user. They fail because no route exists.

- Verification: `pnpm test`, `pnpm contracts:check`, and the new integration files run individually. The full PostgreSQL tiers run in CI.

- Risks and decisions: update the table ownership, database grants and module architecture with the migration.

- [ ] 2.1 Confirm that `openid-client` and `@fastify/cookie` work with the pinned Node and Fastify, and review their advisories.

- [ ] 2.2 RED: protocol, owner, cookie, expiry and log-redaction tests.

- [ ] 2.3 GREEN: configuration, migration, sign-in start, callback, owner binding, session creation, sign-out and token encryption.

- [ ] 2.4 Add single-flight refresh, with tests for a lost response and for concurrent requests.

- [ ] 2.5 Confirm that logs and errors carry no code, token, session ID or callback query.

## 3. Require permissions everywhere

- PR delivery: PR-C.

- Outcome: in sign-in mode, no workspace data, command, media, live update or approval is possible without a granted check.

- Scope and approach: move `REQUIRED_ROLES` into the shared manifest; add the access check; gate routes by default in `api/server.ts`; check afresh before approval; tie live connections to sessions.

- Prerequisites: PR-B merged, and decisions PM-1 and PM-2. If `bi-028` has a live-channel PR open, whichever merges second adapts.

- Acceptance: "Permissions checked before workspace data", "Access refusals name their cause", "Access is rechecked while a session is open", "Approval checks the approver's access" and "Live connections end with the session".

- TDD approach: RED with a test over every registered route, signed out and denied, which fails because routes are open.

- Verification: `pnpm test`, the affected integration files individually, the sequence test at `TEST_PROFILE=deep`, and `pnpm test:obligations`.

- Risks and decisions: the approval check does network work, so it must finish before the transaction opens.

- [ ] 3.1 RED: the route walk, manifest results, grace period, approval and live tests.

- [ ] 3.2 GREEN: the manifest and check, with designation behavior unchanged.

- [ ] 3.3 GREEN: the gate, the approval check and the end of live connections.

- [ ] 3.4 Add the seeded sequence test described in the design.

- [ ] 3.5 Add the `access-sign-in` flow to the register with its server evidence.

## 4. Add the pages and recovery

- PR delivery: PR-D.

- Outcome: the operator can sign in, understand a refusal, recover from an expired session and sign out.

- Scope and approach: pages chosen by the bootstrap state, an account menu in the masthead, and the frontend's existing refusal handling. Remove the startup refusal of `inventree-login`.

- Prerequisites: PR-C merged. Agree the page designs with Mitch before building them.

- Acceptance: the page scenarios of "Access refusals name their cause", and "An expired session keeps unsaved edits" and "Signing out clears the browser".

- TDD approach: RED with feature tests for each bootstrap state, and for expiry with an unsaved edit.

- Verification: frontend typecheck, lint, tests and build; `pnpm test`; and a demo recording on the PR.

- Risks and decisions: a query cache kept after sign-out would show data to the next person. Clear memory and session storage together.

- [ ] 4.1 RED: feature tests for sign-in, denied, unverified, expired and signed-out states.

- [ ] 4.2 GREEN: the pages and account menu, with keyboard and screen-reader checks.

- [ ] 4.3 GREEN: recovery after expiry, and clearing stored reads at sign-out.

- [ ] 4.4 Allow the mode at startup and add the UI evidence to the `access-sign-in` flow.

## 5. Support setup, local development and restore

- PR delivery: PR-E.

- Outcome: an operator can set up sign-in from the guide, run it locally and restore a backup safely.

- Scope and approach: launcher settings, the gateway's public-origin header, readiness, restore, `docs/development.md` and the deployment guide.

- Prerequisites: PR-D merged.

- Acceptance: "The return address comes from a fixed list", "Operations liveness and readiness" and "A restore revives no session".

- TDD approach: RED with launcher, gateway, readiness and restore tests.

- Verification: the affected `tooling/dev` and operations tests, `pnpm docs:check`, and a full walkthrough against the local InvenTree on loopback. Sign-in from a phone needs an InvenTree the phone can reach, so record it as not tested if none is available.

- Risks and decisions: enabling the flag on a real InvenTree is the operator's action and isn't part of this task.

- [ ] 5.1 RED then GREEN: launcher mode and origins, with the gateway overwriting any incoming origin header.

- [ ] 5.2 RED then GREEN: readiness identity, and removal of sessions on restore.

- [ ] 5.3 Write the setup guide: flag, client values, owner ID, key file, going back to development-key mode and the loopback cookie note.

- [ ] 5.4 Do the walkthrough: sign in, approve, lose a role, stop InvenTree, expire, sign out and restore.

- [ ] 5.5 If PM-1 was accepted, create the follow-up change for writing as the signed-in user, and link it here.

## 6. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-083-sign-in-with-inventree`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 6.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 6.2 Run `pnpm openspec:overlap --change bi-083-sign-in-with-inventree`, then sync the delta specs. Rewrite the `access-identity` Purpose, which describes only the development mode.

- [ ] 6.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
