# Implementation notes

Delivered in #1315, #1350, #1370, #1375 and #1394, after the plan in #1306.

## Changes to the plan

- **2026-12-24T01:40+11:00, task 1 (PR-A):** The app now asks only for `openid g:read` and doesn't check token scopes. InvenTree 1.5.0 doesn't limit tokens to their scopes, and the app never uses the token for inventory, so asking for role scopes would add consent text and no protection. The design, proposal and `access-identity` delta were updated.

- **2026-12-24T01:40+11:00, task 1 (PR-A):** An error answer from InvenTree no longer counts as an outage, because 1.5.0 answers 500 for a deactivated user. The design and `access-identity` delta were updated.

- **2026-12-24T01:58+11:00, PR-A review round 1:** An unusable answer now ends the earlier grant for good. Without that, an outage soon after it would have brought the grant back.

- **2026-12-24T02:12+11:00, PR-A review round 2:** Two rounds found gaps in which check result replaces which. The design now states one rule, that only a granting check widens access, with a table of every transition, instead of a list of cases. A covered page also stays covered until access is granted.

- **2026-12-24T02:24+11:00, PR-A review round 3:** The page has the same rule as the server. The design now gives an open page three states and a table of what moves it between them, because a tab covered by a sign-out could have been uncovered by the next refusal.

- **2026-12-24T04:30+11:00, task 2 (PR-B):** `cookie` replaces `@fastify/cookie`. The plugin parses cookies in a hook that runs after the server's own access check, and its helpers don't work until it has loaded.

- **2026-12-24T04:30+11:00, task 2 (PR-B):** The access-result columns move to task 3's migration, beside the code that uses them.

- **2026-12-24T04:30+11:00, task 2 (PR-B):** The gate already refuses every workspace route by default, with `access_unverified` for a signed-in owner. Task 3 replaces that last answer with the permission check.

- **2026-12-24T10:40+11:00, task 3 (PR-C):** Signing in now ends with a permission check, so the callback's limit for InvenTree's answers dropped from nine seconds to six. Together they stay under the server's ten-second connection limit.

- **2026-12-24T10:40+11:00, task 3 (PR-C):** **Check again** is its own session command, `POST /api/v1/session/check`. The page reads bootstrap for the result, so there is one place that says what access is.

- **2026-12-25, task 6 (PR-Z):** Added deltas for the masthead: the Dev mode pill shows only in development-key mode, and the account shows in sign-in mode (`debug-mode`, `app-settings`, `batch-navigation` and `header-workflow-status`). "Access command authorization" now names the 401 and 503 answers of sign-in mode. "Operations coherent archive" was edited in the main spec and in BI-029's pending delta, not through this change's delta, because both changes modifying it is a sync conflict.

## Unexpected challenges

- **2026-12-24, task 5 (PR-E):** Hiding a covered page with the app's global stylesheet failed once the app had been mounted before in the same document, and moving focus to the cover closed an open menu, losing its edit. The cover now carries its own rule and attaches its guards before taking focus.

- **2026-12-24T01:40+11:00, task 1:** Changing "Enforce MFA" signs every InvenTree user out, so the check never touches it. It covers an account that has a second factor set up. From source only: with enforcement on, a user without one gets 401 from `/o/authorize/`.

- **2026-12-24T01:40+11:00, task 1:** Two refreshes sent together sometimes both succeed and sometimes one fails, so the check doesn't assert either. The design already allows one refresh at a time.

- **2026-12-24T01:58+11:00, task 1:** Scopes were tried by hand with tokens for `openid`, `openid g:read`, the view scopes and the write scopes, on both accounts. Every inventory list the app reads answered 200 whatever the scope. The check keeps one of these as a note, which should change on 1.7.0 or later.

- **2026-12-24T04:30+11:00, task 2:** InvenTree's discovery document leaves out the revocation endpoint. The test issuer had included it, so the tests passed while the real server was refused. Running the server's own client against the local InvenTree found it, and the test issuer now matches.

- **2026-12-24T05:05+11:00, task 2, before review round 1:** Trying to break the change found two faults, both fixed with tests. A request that read the session during a refresh could be given the token about to end. A browser signing in with an old session cookie had that session's tokens revoked without checking they came from this InvenTree.

- **2026-12-24T06:40+11:00, PR-B review round 1 (`16f779410`):** No blocking finding, and seven lesser ones, all fixed. The main one: any web page could open the callback and make the server redact ordinary text from its own logs, because the code was registered as a secret before the attempt was checked.
  - The callback now has one 9-second limit and revokes tokens afterwards. Before, a slow InvenTree could outlast the 10-second connection limit and leave a session nobody held.
  - Startup forgets sign-ins in progress. Tokens read back from the database are registered for redaction.
  - Refresh outcomes are stricter: only `invalid_grant` ends a session, a refused client leaves the token unspent, and an unreachable network counts as unsent only while connecting.
  - The test issuer lacked the challenge header the real server adds to `invalid_client`, which hid a wrong answer.

- **2026-12-24T06:40+11:00, impact check of the round 1 fixes:** Every reader of `RefreshOutcome` (`settle` only), every caller of `completeSignIn`, `exchange` and `userId` (the callback only), and every awaited `revokeTokens` (only a refresh that finishes after sign-out, where no browser waits) was read. Startup clears sign-ins before the server listens, so none can start in between.

- **2026-12-24T07:20+11:00, PR-B review round 2 (`0a525b8a7`):** One finding met the bar. After a refresh, `openid-client` fetched the signing keys, and a failure to connect then looked like a refresh never sent, so the spent token was sent again.
  - Round 1 also had findings about proving a refresh was never sent, so the design changed instead of the case: a refresh now makes one request, and a test holds it to that. The sequence test fails every request for the keys.
  - Also fixed: a run of unsent refreshes is logged once with its reason, a failure storing the session revokes its tokens, and a failure ending the replaced session no longer refuses the sign-in.
  - Left: when an ID token fails its checks, the library doesn't return the tokens that came with it, so they can't be revoked. Nobody holds them.
  - The redactor's growth from sign-in attempts was added to #830.

- **2026-12-24T07:20+11:00, impact check of the round 2 fixes:** `client()` has four users. Only `exchange` reads an ID token, and it still checks the signature. `settle` is the only reader of the new reason.

- **2026-12-24T08:00+11:00, PR-B review round 3 (`95c7e0c96`):** No blocking finding. A refreshed pair that can't be stored is now revoked, as a new session's pair already was. Two rare limits are accepted, and neither gives anyone access:
  - If ending the replaced session fails at sign-in, that session lasts until its 12-hour limit.
  - If two tabs finish signing in at the same moment, the session whose cookie lost also lasts until that limit.

- **2026-12-24T08:00+11:00, impact check of the round 3 fix:** `storeRefreshed` and `createSession` are the only writers of sealed tokens, and both now revoke a pair they couldn't store.

- **2026-12-24T10:40+11:00, task 3 (PR-C):** The first version of the sequence test passed with the order rule removed, because a later check rarely overtook an earlier one with a different answer. The generator now does that often, and removing any of the three rules makes it fail within CI's 60 seeds.

- **2026-12-24T11:30+11:00, PR-C review round 1 (`f42a4ee59`):** No blocking finding. Fixed: an error page too large to read, or an answer cut off, counted as an outage and kept a grant for up to 15 minutes. The status alone now decides, except for a 200.
  - Also fixed: a clock set back no longer extends a grant or hides a later denial, a live connection checks access again when it subscribes, and forgetting the fresh check for approvals no longer compiles.
  - The deep sequence run and the reviewer found the same fault in the test's own model. It applied a denial that a later check had already overtaken.
  - Left to task 4: the needed permissions are fixed at startup, but an approval reads the deployment each time.

- **2026-12-24T11:30+11:00, impact check of the round 1 fixes:** `roles()` has one caller. `readRoles` is unchanged for designation. Development-key mode's live connections now wait for one resolved promise before the first pass. `registerManual` has two callers, `main.ts` and the test fixture.

- **2026-12-24T12:00+11:00, PR-C review round 2 (`73a882528`):** No blocking finding. The first clock fix allowed any stored check more than 60 seconds ahead to be replaced, so a computer sleeping during a check could have brought back a grant from before a denial. The order rule now compares with the latest check this process started. The pause after an outage uses the monotonic clock.

- **2026-12-24T12:00+11:00, impact check of the round 2 fixes:** `lastStart` is set only when a check starts, and one server process runs at a time. `quietUntil` is read only by ordinary checks.

- **2026-12-24, PR-D impact check before review:** `createServer`, `registerReadiness` and `startWeb` keep their old behaviour when the new argument is absent. The gateway now sends its address header in both modes, and only the sign-in gate reads it. The header reaches no other service.
  - Tried: a forged header through the gateway, sign-in with the mock inventory, an unknown mode, sign-in values without the mode, a missing client secret and owner ID, and a user without the write permissions.

- **2026-12-24, PR-D review round 1 (`2f2cca21a`):** No blocking finding. Fixed:
  - A server without a deployment checks only the read permissions, but accepted Start and Recover for a run approved earlier. A writable server would have carried it out later. Both are now refused there.
  - Vite logged a sign-in's code when InvenTree returned the browser while the API was restarting.
  - The dev server's guard now knows the two sign-in secret files.
  - A plain HTTP InvenTree is refused by name before setup.

- **2026-12-24, impact check of the round 1 fixes:** `requireFreshAccess` is passed only in sign-in mode, so development-key mode still starts runs without a deployment. Approval needs no such refusal, because it can't bind without a deployment. Cancel stays allowed. Repeating an accepted start still returns the first result.

- **2026-12-24, PR-E impact check before review:** In development-key mode the write gate behaves as before, because only sign-in mode takes access away. A stale security token there now leaves settings waiting for **Try again**, and a retried command keeps its key. The queue has one user, the batch settings form. `hasUnsavedStores` also counts answers still being sent, so a restore now waits for those too.
  - Tried: an old allowed answer after a sign-out, a sign-out during the first read, an open dialog and an open menu under the cover, typing as access is lost, a restore that ends the session, another operator, and a stale CSRF token.
  - Found and fixed: a failed sign-out message stayed after access changed. The sequence test missed two of four planted faults until its generator strung refusals together.

- **2026-12-24, PR-E review round 1:** Two blocking findings had one cause: some code that sorts failures didn't know that a refusal for access applied nothing. A logo picked at that moment was dropped, and Batch defaults couldn't be saved again. One rule, `refusedForAccess`, now covers every place that sorts command failures. Such a refusal keeps the input, and keeps the key when an earlier send got no answer.
  - Searched for `isWriteGateError|instanceof IntakeRequestError|classifyFailure(|blocked()|WritesBlocked` and for every key that is dropped after a refusal. That also found Match, which dropped its key.
  - A held read can delay a command that reads first. Uploads, instruction delivery and the resend after a conflict now stop if access was lost meanwhile, found by searching for awaited reads before a send. Round 2 found one more, the agent sign-in check, which waits on its read through a helper. Round 3 found that a press made with access already lost still got through there, so the rule moved into one helper, `watchAccess` on the write gate, which all four places now use. Round 4 found that a run of uploads read again between files, so one watch now covers the whole run.

- **2026-12-24, task 5.7:** With the writer's token revoked partway through a run, four effects were confirmed, the other seven weren't applied, and none were unknown. A queued run waited and wrote nothing. It started by itself within a minute of the token working again.

## Decisions made during implementation

- **2026-12-24, task 5 (PR-E):** Mitch approved the page designs, and asked for a spinner while the page waits for InvenTree.

- **2026-12-24, task 5 (PR-E):** While access is lost, the write gate holds reads until it returns instead of failing them. Failed reads put up to four notices on a paused page, where the approved design has one.

- **2026-12-24, task 5 (PR-E):** An autosaved edit held back by lost access waits for **Try again**. Before this, the settings form said the server refused the values and gave no way to retry.

- **2026-12-24, task 5 (PR-E):** An unconfirmed command keeps its key when its retry is refused for access. The refusal comes before any record is read, so it says nothing about the first attempt.

- **2026-12-24, task 5 (PR-E):** The Dev mode button is hidden in sign-in mode, as the approved design shows. Settings › Developer still has the same tools.

- **2026-12-24, task 4 (PR-D):** The write permissions are needed whenever the server has a deployment ID. An approval reads the deployment each time, so a designation made while the server runs can make approvals write, but never without an ID fixed at startup. This closes the limit left by the PR-C review.

- **2026-12-24, task 4 (PR-D):** `pnpm dev` refuses sign-in mode with the mock inventory (`sign_in_requires_inventree`), because the mock has no sign-in pages and sign-in must use the server the app reads. It also refuses `INTAKE_PUBLIC_ORIGINS`, which it works out itself.

- **2026-12-24, task 4 (PR-D):** `INTAKE_SIGN_IN_ISSUER` defaults to `/o` on the InvenTree the app reads. The two must share an origin anyway.

- **2026-12-24, task 4 (PR-D):** `startWeb` takes `allowSignIn`, which only `tests/fixtures/sign-in-web.ts` sets. Task 5 removes it with the refusal.

- **2026-12-24T08:50+11:00, task 3 (PR-C):** PR-B merged as #1350. A permission check must be able to stop waiting for a token refresh without cancelling it, because the refresh may take 30 seconds and the check gives up after three.

- **2026-12-24T09:20+11:00, task 3 (PR-C):** The stored check also keeps the names of the missing roles, which the design's field table did not list, so bootstrap can name them without asking InvenTree again.

- **2026-12-24T01:40+11:00, task 1:** The sign-in client is saved to private state only after init has created it. Saving it earlier could leave a client the instance doesn't know behind a ready stamp that skips init.

- **2026-12-24T03:20+11:00, PR-B:** Mitch accepted PM-5 (continue) and PM-6 (a second button press when signed out of InvenTree).

## Open items

- Supporting writes to InvenTree 1.7.0 or later, which fixes GHSA-m4r7-7rrj-gfm2, has no change of its own yet, so [`bi-084-write-as-signed-in-user`](../../bi-084-write-as-signed-in-user/README.md) owns it until it does. Until then, sign-in stays off on a real InvenTree (PM-5).

- **Pre-existing:** [#1404](https://github.com/MitchReyno/InvenTree-Importer/issues/1404). Batch defaults offers no **Try again** after a save with no answer. Found in PR-E's review.

- **Pre-existing, fixed here:** [#395](https://github.com/MitchReyno/InvenTree-Importer/issues/395). Settings' back link lost the batch's name after a live refresh, which failed CI twice on PR-E. The link now keeps the last title while the cache holds it.

- **Merge review of PR-E (round 7):** nothing blocking. Two wording faults fixed: `setup_required` arrives as a 503 and was called unconfirmed, and choosing a record without access blamed the inventory. The tests now give each refusal the status the server sends.

- **Rounds 8 and 9 of PR-E:** nothing blocking. The image redo form, the new batch form and the agent sign-in dialogs also gave the wrong reason for an access refusal. All three now say why.

- **Introduced, Low:** [#1439](https://github.com/MitchReyno/InvenTree-Importer/issues/1439). Four forms call a request refused for access unconfirmed. Left because the text is cautious and a resend is safe.

- **Pre-existing:** [#1440](https://github.com/MitchReyno/InvenTree-Importer/issues/1440). A closed batch's name still drops out of the back link after five minutes, and out of the activity pill after one refresh.

- **Introduced, Low:** [#1442](https://github.com/MitchReyno/InvenTree-Importer/issues/1442). Settings › Developer still says sign-in isn't available while signed in. Found in PR-Z's review, which changes no app code.
