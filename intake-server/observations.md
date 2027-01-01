# Connection and work observations

**Purpose** — Maintain trustworthy status and keep inventory credentials private.

**Include** — Implementation constraints on read token custody, startup exclusions, probe freshness and partial workflow observations.

**Exclude** — Read [server architecture](ARCHITECTURE.md) for transaction ownership and [operations](operations.md) before restoring a running instance.

## Header observation foundations

`header/` supplies `GET /api/v1/connection-status`, `GET /api/v1/header-work` and the connection check command under the existing development Host/Origin and scoped authority boundary.
Connection reads reuse the fixed inventory adapter's authenticated `GET /api/part/?limit=1`, manual redirect refusal and a ten-second health deadline.
Only HTTP status/JSON content type is observed; the body is cancelled and no Part data is retained. Each probe also runs one bounded `GET /api/` alongside it under the same deadline and keeps only its printable `version` string (64 characters at most), reported only when the target is reachable; an unreadable root gives a null version and never makes the target unavailable.
This establishes API reachability, not import compatibility or write permission. No browser-supplied target/credentials are accepted.
`POST /api/v1/connection-status/check` (CSRF-protected) probes now, unless a probe is in flight (it waits for that one) or a forced check ran in the last 5 seconds (`MIN_FORCED_CHECK_INTERVAL_MS`, counted from forced checks only), and its result replaces the cached observation.
A 401 or 403 from the probe is `unauthorized`, apart from other failures.

`target.credential_source` (`environment` or `saved`) and `target.credential_saved_at` say which read token a probe used, captured when the probe starts, so an observation and its token never disagree; neither carries the token.

**Replacing the read token.** The app's InvenTree read token can be replaced from Settings without a restart. Bootstrap's `configured` status, the approval runner and its profile still use only the injected key.

- **Commands.** `inventory/credential-routes.ts` takes `PUT /api/v1/inventory-credential` (`{token}`, printable ASCII without spaces, at most 4,096 characters, CSRF-protected) and `DELETE` to revert.
  One command runs at a time; another arriving meanwhile is refused with `credential_change_in_progress` (409) rather than queued.
  Without a configured read target the commands answer `setup_required`; without `INTAKE_SECRETS_DIR` a replace is refused with `secret_store_unavailable` before InvenTree is asked.
- **Check, then save.** The current target context is checked, the candidate is probed once with a one-off transport (`inventory/read-target.ts`), and the context is checked again.
  A 401 or 403 is `token_refused` (422). The token is accepted only when InvenTree answers the part list in full: exactly HTTP 200 with a JSON body, read within 64 KiB and 3 seconds, that is a paginated `{results: [...]}` or a plain list whose entries are all parts with a positive integer `pk` (an empty list is fine).
  Anything else, including a body that fails part-way, is malformed or echoes the token, is `target_unavailable` (503). None of these writes anything.
- **Storage.** `inventory/credential-store.ts` writes the token, with the InvenTree origin and target context it was checked against, to an owner-only temporary file, flushes it and renames it over `inventory-read-token`.
  The rename is the commit point: the in-memory `CredentialHolder` takes the token after it, and the directory flush that follows is best effort.
  DELETE removes the file (the unlink is the commit point) and the holder goes back to `INTAKE_DEV_API_KEY`. A saved token checked against another origin or target context is not used.
- **Reads.** The read transport asks the holder for the token on each request, so a read already sent finishes with the token it started with.
  After a replace or revert, the connection reader's `reset()` drops the cached observation and the forced-check window. A probe or forced check started with the old token can't become the observation or set the new token's window; the scoped reader returns the current answer instead of one a reset overtook during its final context check; and a request whose probe a reset dropped retries once, then answers `unknown`/`unobserved`.
- **Startup.** `INTAKE_SECRETS_DIR` is normalized at configuration, then opened from the root one component at a time (`openSecretsDir`).
  Each directory passes the ancestor rules before the walk goes into it; each link is checked (owned by root or the server's user, in a checked parent) before it is followed, and its target is walked the same way; a missing component is made owner-only with an exclusive `mkdir` and then checked.
  The real path it returns is used for every later check, the lock and each file operation. A link's own mode bits are ignored (Linux reports 0777); the write-bit rule applies to directories.
  A link target containing `..` is refused, since `..` after a link means the link's parent on disk rather than the path's.
  Startup refuses:
  - a directory under an ancestor another user could change (not owned by root or the server's user, writable by others and not sticky, or on macOS with an access list entry that grants anything; deny-only entries, like the `deny delete` on home folders, are fine, and ancestors not yet created are skipped);
  - a directory inside, or containing, the served `frontend/dist` or the repository checkout, which the frontend dev server may serve (`invalid_secrets_directory`), judged by path and by directory identity (device and inode), since macOS names one directory under two real paths;
  - a token file that is a link, or a directory or file not owned by the server's user, reachable by other users (by mode bits, or on macOS by an access list), not plain, or not holding a token and its target (`secret_file_permissions`, `secret_file_invalid`).
    The file is opened without following links or blocking, and a new temporary file is checked for an access list before any token byte is written.
- **One server per store.** Startup claims the store for the process's lifetime with a `.inventory-read-token.lock` directory holding its PID, put in place by one rename so it is never seen without its owner.
  Another live server's lock, or one whose owner can't be read, gives `secret_store_in_use`; a lock released meanwhile is simply claimed again.
  A lock whose verified owner has exited is removed under a recovery lock, only if it still names that owner, and a starter that can't take the recovery lock is refused.
  The recovery lock never expires: one left by a crash keeps startup refused until `.inventory-read-token.lock` and `.inventory-read-token.lock.recovery` are removed from the secrets directory with no server running.
  The release runs once and removes only this process's lock. A lock is always renamed aside before it is deleted, so it is never left as an empty directory another starter's rename could replace.
  Missing components of the secrets directory are created one at a time from the top, each checked as it is made, and every ancestor is checked again once all exist.
- **Never served.** `api/frontend-assets.ts` refuses any static request whose file, after following links, is in the secrets directory, by path or by directory identity.
  The frontend's Vite dev server has no public directory and refuses any request whose file, after following links, is the token, including every candidate its static handler tries (the path and `<path>/index`, bare, `.html` or `.htm`), checked again after its HTML fallback rewrites a page request.
- **Never echoed.** A `version` string containing the token a probe sent is reported as null. Every response on the app's read transport and the candidate probe (`refuseEcho`; the approval runner's transport keeps its responses unchanged) is scanned for the token its request sent, raw or as a JSON string, even across chunks; a match ends the body with `target_echoed_token`.
  Fastify's own request log lines are off. The web process writes one terminal record for each request that reaches `onRequest` (completed or aborted, at `debug` for health, readiness and static assets, so subject to the level): its request ID, method, route pattern, duration and, when an HTTP status is known, the status (an aborted request and a handshake refused after handoff have none), never headers, path values or the query.
  A request for which the error handler attempts a 500, including when the client has already gone, also gets a separate `request_failed` record carrying the error. So does a command refused as `stored_data_damaged`, or a credential command that met such damage and answers 503.
  The read token is registered with the log redactor where it enters (the saved token on load, the Settings candidate once its validated replacement is admitted, before the probe), so no response, error, record or startup line carries it.

Clients requesting health format 2 also receive whether the API root returned a successful JSON object within the probe budget. The protected-read failure code is preserved independently. Older clients receive the original closed schema.

One immutable configured-profile closure owns one cached observation and one coalesced probe. The API schedules probes on startup and 30 seconds after healthy completion, or after 4–4.5 seconds on transient failure.
GET returns the fenced snapshot immediately. Health fences and live projections each have a one-connection pool of their own, apart from the two-connection HTTP pool, so neither waits behind the other's work.
The web process opens eight connections in all; the [service ledger](README.md#shared-development-service-ledger) lists them, including the Match sweep's two.
Process liveness takes no database connection. Each cycle emits a bounded outcome and elapsed time; freshness expires at 60 seconds, including backward-clock refusal.
Fresh failed checks remain unavailable, rather than being relabelled stale. Safe codes omit response bodies, credentials and raw failures.
Unsafe or unconfigured navigation addresses are omitted. Current database target-context checks before and after reads fence cached/late observations after rotation; replacing the startup profile constructs a new cache.
API request success and live-socket health remain separate frontend observations.

Work reads use one repeatable-read transaction, existing processing currency and manual receipt readers, plus active-session filtering before its history-independent limit.
A session that holds a slot stays listed, and sorts first, even after logical cancellation, until its child is reaped.
Work and session collections have separate 100/50 limits/truncation flags, deterministic ordering and current-batch preference.
Processing steps report only retained stage/state; import steps report approval/dispatch/effect certainty. `steps_complete:false` explicitly leaves unobserved detail unknown.
`batch_steps` counts each step's current jobs for the Examine lead and active lots and Parts (`activeSubjectJobs`, as the attention read and the inbox do), whatever each job's current attempt's state, from the same processing snapshot and step mapping (`processing/steps.ts`, `countStageWork`) as the attention read, for the open batch, then live batches where Match asks the operator (a question or a failed search), then other batches with live work, then those with only a field question, then batches whose work has no attempt to list (other open Match, or a job waiting for a group claim: `waitingBatches`), then other paused batches, up to five; a batch without an entry is uncounted, not idle.
`waiting_truncated` says when a batch no attempt lists didn't fit or couldn't be read, or one with a doubtful value wasn't worked out yet.
A batch whose own records can't be read (damaged stored data, or one of the two limits listed there) is left out and logged as `batch_left_out_unreadable` (then `batch_readable_again`), so the others still show (`processing/unreadable-batches.ts`); `work_truncated` or `sessions_truncated` says its jobs, import or session are missing. Any other error fails the read.
A field question has no row: only the field model says one is open. `doubtfulBatches` finds every live batch whose current Examine records could ask, and `header/field-questions.service.ts` works out each, at most five a read beyond the batches it counts. The Batches page counts those of its ten batches the same way, with Match's open questions and the agents' (`appQuestionCount`, `processing/open-questions.service.ts`).
The process remembers each count with the batch's stream head (`processing/field-question-memory.ts`), so a write that can open or close a question must append to that stream in its own transaction, as the live channel already requires. A count is worked out again after ten minutes regardless.
Jobs waiting for a group claim count as queued (`unclaimed`), as the attention read counts them. Each entry also carries `match_work` (`processing/match/work.service.ts`): per owning stage (Examine until the lot's Research has run or Match routed it to identify, then Research) its answerable match questions (by the answer command's own checks, `answerRefusal`), questions waiting for a new search, searches, failed searches and unsettled lots; every open question for the heading; and, per successor stage, the lots held for a choice or for other Match work.
A parked job (`jobParked`: waiting for the operator while its attempt isn't, a lot group member left waiting for Match or its automatic continuation) counts as queued, not waiting; the Processing snapshot, its summary, the activity read and the header's items carry `parked`, so every read classifies it the same way.
An interrupted job counts as waiting for the operator unless its session can't resume (`resume_unavailable`), which counts as failed; the header's summary reads each interrupted job's session state for this.
The header marks such a job `resume_unavailable` (from the summary's session state for the open batch, and a session read for other batches' listed jobs).
Match work carries `archived_batch` from the same snapshot when the batch is archived, since the answer command refuses there; a lot counts as searching only once its search is requested (its generation passes its settled generation): a rebound lot waiting for the drift sweep, which needs a current identity, an unpaused Examine and an unarchived batch, is unsettled.
`batch_archived` in both reads says the counted batch is archived: its agents can't resume until it is restored.
`batch_archived` and `waiting_truncated` are read level 7. `match_work`, `parked`, `resume_unavailable` and `archived_batch` are read level 2. `api/read-level.ts` holds the level each later field, and each later value of a field, needs.
`createServer` leaves them out of every response to a build that asks at a lower level, a field whose value that build doesn't know included, since its strict schemas would otherwise refuse the whole read.
The attention read builds the same counts, lot total and stage counts inside the records reader's transaction.
Each step gives its jobs, ready, running, `waiting` (waiting for the operator's answer or sign-in), `queued` (including waiting for capacity), failed or interrupted jobs, open questions and `ready_lots`, the live lots with a ready job at that step (Part jobs never add to it); each entry also gives the batch's live `lots` and whether it is `paused`.
`paused_batches` lists the scoped paused live batches by title, the open batch first, up to 20 with `paused_truncated`, whether or not they have jobs, so a batch paused with no work can still be resumed.
Each active session says whether its attempt is its job's `current` one, since an earlier cancelled attempt can still hold a slot.
Native session IDs, transcripts, percentages and mutation controls are absent.

Existing primary/foreign-key joins and `agent_session_history(queued_at DESC,attempt_id DESC)` support these reads. No migration or speculative index was added; collection bounds are not a claim that every historical scan is constant-time.
Owned-PG qualification exercises actual API role grants, occupied agents beyond the first history page, independent truncation, current-batch order, scoped import readback and context rotation.
No live target/provider qualification is implied.
