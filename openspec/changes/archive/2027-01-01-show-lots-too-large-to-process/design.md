# Design assessment

## Context and grounding

`claimable` and `claimGroup` (`lot-claim.service.ts`) are the only callers that end a waiting lot as `failed`, and only when its inputs are over a limit. The job then has no attempt. `inputCurrent` (`job-state.service.ts`) decides whether a job shows its own state or `superseded`.

## Decisions and alternatives

### DA-1. A failed wait is its own record of the reason

A lot job that is `failed` with no attempt was refused for its size, so the read gives it `blocked_code: media_input_capacity`, and nothing new is stored. `selectEndedJobs` lists it whether or not a session ever had it. Other ends of a first wait, such as Cancel, have nothing to show and stay unlisted. So does a failed one once its batch is archived, where a listed job that isn't waiting reads as superseded by changed inputs.

The reason says why the wait failed, and stays until the lot is queued again. So the card says the lot *had* too much. Its advice holds for a lot already cut down, and for one whose step Match has since skipped.

**Rejected:** measuring the lot on each read to say whether it fits now. It would seal an input for each such lot on every read. **Rejected:** a second code for the text limit. The operator does the same about either.

### DA-2. Media over a limit doesn't make a job superseded

Media over a limit keeps a lot from a new session. What its last session did stands, so the job keeps its state, with the limit as its reason. Media that isn't ready still makes the job read as superseded, as before, unless the lot is also over a limit.

Readers of this state (search: `git grep -n "inputCurrency\|effectiveJobStates\|currentJobState\|staleOpenQuestion" -- intake-server/src`):

- The Processing read, the header's activity and the summaries show the job in its own state, so a session still running on a lot that grew too large now reads as running.
- Open questions stay open, in the read, the session's brief and the questions that block approval. They could not be answered before, and answering one needs no media.
- Cancel and Start fresh don't read it.

### DA-3. Text that counts failures doesn't call them attempts

A listed failed wait had no attempt. So Needs you says that the session couldn't start, and the stage row counts failed lots. Start fresh's two size refusals say what to remove, since a lot whose notes alone are over the input limit has no other reason on its card.

## Architecture, contracts and state

No stored field is added. `processing_job.state` `failed` with no `current_attempt_id` gains a reader, the read's `blocked_code`. It is set by the claim and cleared when Start, Start fresh or Match queues the job again. A regroup leaves it.

## Verification strategy

- Unit: the state of a job over the media limit, live and archived; an ended wait's reason; a first wait that failed or was cancelled; the card's advice; the builders refuse an ended job whose reason the server wouldn't give.
- PostgreSQL: a first wait that fails for its size is listed with its reason, and Start takes it once it fits; the finished-lot sequence checks the reason too.

Core flows touched: None.

## Migration, rollout and recovery

None. A tab open on an older build shows the reason in its old wording.

## Risks and open decisions

- A lot within the media limits can still be over the limit on a session's whole input (240 KiB). It gives no reason until a session is due, when it fails with the reason, or until Start fresh is offered. The input holds each photo's note twice, in the media record and among the notes, so about 120 KiB of notes can reach it. Measuring it on each read is the alternative DA-1 rejects.
- After the operator cuts the lot down, the reason stays until they queue it again. The card's wording covers both.
