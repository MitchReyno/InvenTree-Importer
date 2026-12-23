# Implementation notes

Task 1 is implemented in PR-A. Nothing is delivered yet.

## Changes to the plan

- **2026-12-24T01:40+11:00, task 1 (PR-A):** The app now asks only for `openid g:read` and doesn't check token scopes. InvenTree 1.5.0 doesn't limit tokens to their scopes, and the app never uses the token for inventory, so asking for role scopes would add consent text and no protection. The design, proposal and `access-identity` delta were updated.

- **2026-12-24T01:40+11:00, task 1 (PR-A):** An error answer from InvenTree no longer counts as an outage, because 1.5.0 answers 500 for a deactivated user. The design and `access-identity` delta were updated.

- **2026-12-24T01:58+11:00, PR-A review round 1:** An unusable answer now ends the earlier grant for good. Without that, an outage soon after it would have brought the grant back.

- **2026-12-24T02:12+11:00, PR-A review round 2:** Two rounds found gaps in which check result replaces which. The design now states one rule, that only a granting check widens access, with a table of every transition, instead of a list of cases. A covered page also stays covered until access is granted.

- **2026-12-24T02:24+11:00, PR-A review round 3:** The page has the same rule as the server. The design now gives an open page three states and a table of what moves it between them, because a tab covered by a sign-out could have been uncovered by the next refusal.

## Unexpected challenges

- **2026-12-24T01:40+11:00, task 1:** Changing "Enforce MFA" signs every InvenTree user out, so the check never touches it. It covers an account that has a second factor set up. From source only: with enforcement on, a user without one gets 401 from `/o/authorize/`.

- **2026-12-24T01:40+11:00, task 1:** Two refreshes sent together sometimes both succeed and sometimes one fails, so the check doesn't assert either. The design already allows one refresh at a time.

- **2026-12-24T01:58+11:00, task 1:** Scopes were tried by hand with tokens for `openid`, `openid g:read`, the view scopes and the write scopes, on both accounts. Every inventory list the app reads answered 200 whatever the scope. The check keeps one of these as a note, which should change on 1.7.0 or later.

## Decisions made during implementation

- **2026-12-24T01:40+11:00, task 1:** The sign-in client is saved to private state only after init has created it. Saving it earlier could leave a client the instance doesn't know behind a ready stamp that skips init.

## Open items

- PM-5 and PM-6 await Mitch before task 2.
- Supporting writes to InvenTree 1.7.0 or later, which fixes GHSA-m4r7-7rrj-gfm2, has no owner yet.
