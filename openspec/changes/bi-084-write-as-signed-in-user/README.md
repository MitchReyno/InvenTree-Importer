# bi-084-write-as-signed-in-user

Approved runs write to InvenTree as the signed-in user instead of a designated writer account, so InvenTree's history names who approved.

This is a brief. It doesn't authorise any implementation.

## Why

`bi-083-sign-in-with-inventree` lets the owner sign in, but runs still write with the designated writer's token (its decision PM-1). InvenTree's history therefore names the writer, not the person who approved. Removing the person's access also doesn't stop a run that has started.

## Outcome

- InvenTree records each write under the user who approved it.
- A user's permissions are checked while a run is writing, not only when it starts.
- No separate writer account is needed.

## Limits

- Needs an InvenTree that limits OAuth tokens to their scopes (1.7.0 or later). Before that, a stored write token would carry all of its user's permissions. Bench Intake can write only to 1.5.0 so far.
- [`bi-085-write-to-inventree-1-7`](../bi-085-write-to-inventree-1-7/proposal.md) plans writing to 1.7.x. Until it is delivered, sign-in stays off on a real InvenTree (BI-083's decision PM-5).
- A refresh token works once, so two processes must never refresh the same one.

## Open questions

- What does a run do when its user's session ends, or their permission is removed, partway through?
- How does the runner get a token without the web process being able to write?
- Does a queued run wait for its user to sign in again, and for how long?
- How are a run's own records recognised after a lost response, if the user can also edit InvenTree by hand?
