# Implementation and delivery tasks

## Plan context

- Change name: `bi-083-sign-in-with-inventree` (appears in every delivering branch and commit/PR subject).
- Related changes: follows [`bi-042-write-to-real-inventree`](../2026-12-23-bi-042-write-to-real-inventree/proposal.md); coordinates with [`bi-028-push-agent-activity-live`](../../bi-028-push-agent-activity-live/proposal.md) on the live channel.
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`access-identity`](specs/access-identity/spec.md), [`app-settings`](specs/app-settings/spec.md), [`approval-preparation`](specs/approval-preparation/spec.md), [`apply-execution`](specs/apply-execution/spec.md), [`batch-navigation`](specs/batch-navigation/spec.md), [`debug-mode`](specs/debug-mode/spec.md), [`header-workflow-status`](specs/header-workflow-status/spec.md), [`live-updates`](specs/live-updates/spec.md) and [`operations-backup-restore`](specs/operations-backup-restore/spec.md) deltas.
- Reuse decision: `openid-client` for the protocol, and `cookie` with an application-owned session row.
- Review scope: one owner on a loopback or tailnet origin. A finding blocks when someone can see workspace data or approve without a granted check, when a secret leaks, or when the owner loses saved work in normal use.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                    | Outcome                                                                 | Prerequisites         |
| ---- | ----------------------- | ----------------------------------------------------------------------- | --------------------- |
| 1    | Investigation, tooling  | InvenTree's provider is proved, or the change stops                     | None                  |
| 2    | Behavior                | Sign-in creates a session for the configured owner only                 | Task 1; PM-5 and PM-6 |
| 3    | Behavior                | No workspace data or approval without a granted check                   | Task 2                |
| 4    | Tooling, behavior       | The launcher, gateway and readiness support the mode                    | Task 3                |
| 5    | Behavior, documentation | The operator can sign in, recover and sign out, and the mode is allowed | Task 4                |
| 6    | Sync and archive        | Specs synced and change archived                                        | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                             | Task/checklist coverage | Why this boundary is sensible                                                               | Prerequisites and merge order | Base, branch and subject                                                                                                                  | Verification and merge gates                                         |
| ------ | ------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| PR-A   | Local InvenTree provider setup and the repeatable check                               | Task 1                  | Decides whether the rest is worth building; touches no application code                     | None                          | Base `main`; `chore/bi-083-sign-in-with-inventree-provider`; `chore(bi-083-sign-in-with-inventree): prove InvenTree sign-in locally`      | Check results on the PR, review, CI green                            |
| PR-B   | Protocol, public origins, owner binding, sessions, and their backup and restore rules | Task 2                  | The security-critical part, reviewed alone; startup still refuses the mode                  | PR-A                          | Base `main`; `feat/bi-083-sign-in-with-inventree-sessions`; `feat(bi-083-sign-in-with-inventree): create sessions from InvenTree sign-in` | Task 2 checks, security-focused review, CI green                     |
| PR-C   | Access rule, route gate, approval, run commands and live updates                      | Task 3                  | One rule applied at every entry point                                                       | PR-B                          | Base `main`; `feat/bi-083-sign-in-with-inventree-access`; `feat(bi-083-sign-in-with-inventree): require InvenTree permissions`            | Task 3 checks, sequence test at the deep profile, review, CI green   |
| PR-D   | Launcher settings, gateway origin and readiness                                       | Task 4                  | The mode can be started before anyone is offered it; startup still refuses it outside tests | PR-C                          | Base `main`; `feat/bi-083-sign-in-with-inventree-launcher`; `feat(bi-083-sign-in-with-inventree): start the app in sign-in mode`          | Task 4 checks, review, CI green                                      |
| PR-E   | Pages, account menu, recovery and setup guide; the mode is allowed                    | Task 5                  | The first point where the mode works for a person, with everything it needs already merged  | PR-D                          | Base `main`; `feat/bi-083-sign-in-with-inventree-pages`; `feat(bi-083-sign-in-with-inventree): add sign-in and access pages`              | Task 5 checks and walkthrough, demo recording, review, CI green      |
| PR-Z   | Sync delta specs into main specs and archive the change                               | Task 6                  | Closes the change once all delivered work has merged                                        | Every other bundle merged     | Base `main`; `docs/bi-083-sign-in-with-inventree-archive`; `docs(bi-083-sign-in-with-inventree): sync specs and archive`                  | Overlap check, strict validation, no unchecked box, review, CI green |

## 1. Prove InvenTree's provider

- PR delivery: PR-A.

- Outcome: a repeatable check shows what InvenTree 1.5.0's OAuth2/OIDC provider really does, and Mitch decides whether to continue.

- Scope and approach: `tooling/inventree-dev` turns on the `OIDC` flag, and creates a confidential RS256 client, an owner test user and an underprivileged test user. A script then runs the flow. Client values stay in private state, like the existing tokens.

- Prerequisites: None. Applying the setup recreates `inventree-server`, so agree a time with other sessions first, as `docs/development.md` asks.

- Acceptance: each check below has a recorded result.

- TDD approach: not test-first, because this observes another system. The script is the evidence and stays for upgrade checks.

- Verification: the script against the local InvenTree, plus the existing `tooling/inventree-dev` tests. Never run it against a real InvenTree.

- Risks and decisions: PM-5. If a needed behavior is missing, stop here.

- [x] 1.1 Enable the flag and create the client and test users idempotently, keeping existing data and tokens.

- [x] 1.2 Write the check script and record results for:
  - [x] 1.2.1 Discovery, issuer and signing keys, and the code flow with PKCE, `state` and `nonce`.
  - [x] 1.2.2 An ordinary request with and without an InvenTree session, MFA, earlier consent and `skip_authorization`. Record where the user ends in each case, and that a second request after signing in there completes.
  - [x] 1.2.3 `sub` equal to `pk` from `/api/user/me/`, and roles from `/api/user/me/roles/`, using an OAuth token.
  - [x] 1.2.4 What the token can read and do with different scopes and roles, for each endpoint the app reads.
  - [x] 1.2.5 Refresh rotation, reuse of an old refresh token, concurrent refresh and revocation.
  - [x] 1.2.6 A deactivated user and a removed role, with tokens that were valid before.
  - [x] 1.2.7 Signing out in InvenTree and continuing as another user.

- [x] 1.3 Update the design where results differ from it, and record Mitch's decision on PM-5.

## 2. Create sessions from InvenTree sign-in

- PR delivery: PR-B.

- Outcome: a completed sign-in by the configured owner creates a session. Nothing else does.

- Scope and approach:
  - A new `intake-server/src/access` module with its service, repositories, routes and `Bearer` identity client, plus the migration.
  - Settings: `INTAKE_ACCESS_MODE`, the issuer, client, owner and public-origin list. The server reads the gateway's origin header here.
  - Contracts: session endpoints and bootstrap's access states, with `permission_gate: not_checked` replacing `deferred_T11` in development-key mode.
  - Backup leaves out the new tables' rows, and restore deletes any.
  - Startup refuses `inventree-login` outside tests.

- Prerequisites: PR-A merged, and decisions PM-5 and PM-6.

- Acceptance: "Access mode is explicit", "Access development-key bootstrap", "Sign in with InvenTree", "Only the configured owner may sign in", "Sessions expire and can be ended", "Sign-in secrets stay on the server", "The return address comes from a fixed list" and "Sign-in records are not backed up or revived".

- TDD approach: RED with integration tests against a test issuer for each protocol failure and for a different user. They fail because no route exists.

- Verification: `pnpm test`, `pnpm contracts:check`, and the new integration files run individually. The full PostgreSQL tiers run in CI.

- Risks and decisions: update the table ownership, database grants and module architecture with the migration. No transaction or pooled connection may be held during a call to InvenTree, because the API has only two for HTTP.

- [x] 2.1 Confirm that `openid-client` and `cookie` work with the pinned Node and Fastify, and review their advisories.

- [x] 2.2 RED: protocol, sign-in start, owner, binding mismatch, cookie, return address, expiry and log-redaction tests.

- [x] 2.3 GREEN: configuration, migration, sign-in start, callback, owner binding, session creation, activity, sign-out and token encryption.

- [x] 2.4 RED then GREEN: refresh, with tests for concurrent requests, a request never sent, an unknown outcome, a crash after sending, and sign-out during a refresh.

- [x] 2.5 RED then GREEN: backup and restore of the new tables.

- [x] 2.6 Confirm that logs and errors carry no code, token, session ID or callback query.

## 3. Require permissions everywhere

- PR delivery: PR-C.

- Outcome: in sign-in mode, no workspace data, command, media, live update or approval is possible without a granted check.

- Scope and approach: move `REQUIRED_ROLES` into the shared manifest; add the design's single access rule and use it for bootstrap, routes and live connections; gate routes by default in `api/server.ts`; check afresh before a new approval and before starting or recovering a run.

- Prerequisites: PR-B merged. If `bi-028` has a live-channel PR open, whichever merges second adapts.

- Acceptance: "Permissions checked before workspace data", the server scenarios of "Access refusals name their cause", "Refusals reveal nothing about the workspace", "Access is rechecked while a session is open", "Only a granted check widens access", "Approval checks the approver's access", "Repeated approvals need ordinary access only", "Run commands check access", "Live connections end with the session", "Access server-configured attribution" and "Access command authorization".

- TDD approach: RED with a test over every registered route, signed out and denied, which fails because routes are open.

- Verification: `pnpm test`, the affected integration files individually, the sequence test at `TEST_PROFILE=deep`, and `pnpm test:obligations`.

- Risks and decisions: the approval check does network work, so it must finish before the transaction opens. A repeated approval must find the earlier approval first.

- [x] 3.1 RED: the route walk, manifest results, every row of the access and transition tables, overlapping checks including an unreachable one, approval, repeated approval, run command and live tests.

- [x] 3.2 GREEN: the manifest and check, with designation behavior unchanged.

- [x] 3.3 GREEN: the rule in bootstrap and the gate, the approval and run command checks, and the heartbeat check on live connections.

- [x] 3.4 Add the seeded sequence test described in the design.

- [x] 3.5 Add the new server evidence to the registered flows it extends. The `access-sign-in` flow itself is added in task 5, because the register takes a new flow only with tests for both sides.

## 4. Start the app in sign-in mode

- PR delivery: PR-D.

- Outcome: `pnpm dev` can start the server in sign-in mode against the local InvenTree, on loopback and behind the gateway.

- Scope and approach: launcher settings in `tooling/dev/environment.cjs` and `settings.cjs`, the gateway's public-origin header in `tailnet.cjs`, and readiness.

- Prerequisites: PR-C merged.

- Acceptance: "Operations liveness and readiness", and "Sign-in through the tailnet gateway".

- TDD approach: RED with launcher, gateway and readiness tests. One proves that a requested sign-in mode is never dropped into development-key mode.

- Verification: the affected `tooling/dev` and operations tests, and `pnpm test`.

- Risks and decisions: outside tests, startup still refuses the mode, and the launcher shows that refusal. The permissions needed depend on whether approvals can write, which an approval reads each time. The server must not go on using the read-only list after a deployment becomes writable while it runs.

- [x] 4.1 RED then GREEN: launcher mode, sign-in settings and public origins.

- [x] 4.2 RED then GREEN: the gateway overwrites any incoming origin header with its own.

- [x] 4.3 RED then GREEN: readiness identity for both modes.

## 5. Add the pages and allow the mode

- PR delivery: PR-E.

- Outcome: the operator can set up sign-in from the guide, sign in, understand a refusal, recover without losing edits, and sign out.

- Scope and approach: full access pages for a tab that has shown no workspace, the open-page behavior in the design's table, an account menu in the masthead, the activity request, `docs/development.md` and the deployment guide. Remove the startup refusal last.

- Prerequisites: PR-D merged. Agree the page designs with Mitch before building them.

- Acceptance: the page scenarios of "Sign in with InvenTree" and "Access refusals name their cause", "Losing access keeps unsaved edits" and "Signing out clears the browser".

- TDD approach: RED with feature tests for each bootstrap state in a new tab and on an open page with an unsaved edit.

- Verification: frontend typecheck, lint, tests and build; `pnpm test`; `pnpm docs:check`; a demo recording on the PR; and a full walkthrough against the local InvenTree on loopback. Sign-in from a phone needs an InvenTree the phone can reach, so record it as not tested if none is available.

- Risks and decisions: a query cache kept after sign-out would show data to the next person, so clear memory and session storage together. Enabling the flag on a real InvenTree is the operator's action and isn't part of this task.

- [x] 5.1 RED: feature tests for signed-out, denied, unverified and setup-required pages.

- [x] 5.2 RED: every row and state of the design's open-page table, overlapping bootstrap answers in either order, an allowed answer that arrives after a sign-out, and what makes the page ask again. An unsaved edit also survives each of these with no save attempted.
  - [x] 5.2.1 The session expires and the live connection closes.
  - [x] 5.2.2 InvenTree stops and the live connection is replaced after five minutes.
  - [x] 5.2.3 Access is denied, then refused for each other reason, then restored. The workspace stays covered until it is restored.
  - [x] 5.2.4 The owner signs out in another tab, with an edit and with an unconfirmed message, then each refusal follows. The workspace stays covered.
  - [x] 5.2.5 The server restarts with incomplete sign-in settings.

- [x] 5.3 GREEN: the pages, the sign-in tab and its blocked-tab link, account menu and activity request, with keyboard and screen-reader checks.

- [x] 5.4 GREEN: open-page recovery, and sign-out across tabs as the design describes.

- [x] 5.5 Write the setup guide: flag, client values, owner ID, key file, the second press when signed out of InvenTree, optional consent skipping, stopping a started run by revoking the writer token, going back to development-key mode and the loopback cookie note.

- [x] 5.6 Allow the mode at startup, and add the `access-sign-in` flow to the register with its server and UI evidence.

- [x] 5.7 Do the walkthrough: sign in both ways, approve, lose a role, stop InvenTree, expire, sign out and restore. Also revoke the writer token with one run writing and another queued, and record what happens to each.

- [x] 5.8 Create the follow-up change for writing as the signed-in user, and link it here: [`bi-084-write-as-signed-in-user`](../../bi-084-write-as-signed-in-user/README.md).

## 6. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-083-sign-in-with-inventree`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 6.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 6.2 Run `pnpm openspec:overlap --change bi-083-sign-in-with-inventree`, then sync the delta specs. Rewrite the `access-identity` Purpose, which describes only the development mode, and name the sign-in tables beside `agent_session_raw_output` in "Operations coherent archive". The delta leaves that requirement alone because `bi-029-capture-agent-raw-output` has a pending edit to it. If that change is still open then, update its delta in the same PR.

- [x] 6.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
