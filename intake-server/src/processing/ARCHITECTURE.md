# Processing authority

**Purpose** — Trace how a retained job becomes an attempt and when its results remain usable.

**Include** — Input versions, group membership, Match, questions, supersession and cancellation.

**Exclude** — The [agent runtime](../agents/ARCHITECTURE.md) owns provider admission and supervision. [Execution](../execution/ARCHITECTURE.md) owns inventory effects.

Web routes never start workers. Synthetic tests cannot qualify provider access, entitlement or containment.

## Services and repositories

Use Processing services on the caller's transaction client. Cross-module reads and writes enter through `processing/reads.service.ts` and `writes.service.ts`. The db module owns command and outbox inserts.
For table ownership consult the [server map](../../table-ownership.json).

## Inputs and attempts

`processing_input` retains canonical input bytes and their SHA-256. A session input (`bench-intake-input/7`, built in `session-input.ts`) seals the subject, its linked Part, the batch defaults, the notes and the Part and location observations at one capture revision. It binds the exact owning media canonical string and its digest, including version/evidence IDs, recipes and attachment choices. Numeric recipe coordinates remain inside that string; Processing does not recanonicalize them using its number-free JSON format. The manifest also binds the profile's instruction digest and tool-profile version. Runtime decoders verify both retained-byte integrity and strict shape before treating JSON as a domain type.

A logical job is unique by batch, subject and stage. Its selected attempt is an exact-parent foreign key; a new attempt never rewrites the old input or messages.

## Authority and delivery

Browser commands use the existing server-bound development actor/target/context and origin/CSRF checks. Idempotency compares the full normalized payload and retains the original response. The deployment must explicitly configure a persistent private processing-channel secret; no ephemeral fallback is generated. Missing configuration permits retained inspection and cancellation while blocking new starts/answers.

DBOS delivers immutable commands through the existing complete workflow-name/class/config/queue/version/argument comparison. `dispatchProcessingCommands` (`delivery.service.ts`) delivers only commands of the session handler version. The session worker takes the retained command row, not the delivered payload, as the authority: it rechecks the queue, handler version, account binding, attempt and exact command bytes before a turn (`executeSessionCommand` in `agents/session/session-execution.service.ts`). The per-actor lane row serializes Start, Cancel and Start fresh (`lockLane` in `scope.service.ts`).

## Questions and human edits

A human answer pins the exact question revision, attempt, input digest and capture revision. Counted/estimated quantity and clarification values remain typed; only the human answer path can update capture selections or append a human note. A proposal cannot choose human values or approve effects. Two proposals write capture, each as a capture revision attributed to the session and only for a lot the operator neither made nor edited: the quantity in an Examine facts record becomes the lot's estimated quantity (`recordLotEstimate` in `capture/evidence-observations.service.ts`), and a Research identity amendment can set the lot's label (`recordLotLabel`). An input carries the server-derived requested-automation note (fixed per-batch identity and exact text; marker text in ordinary evidence does not count) only when settings intent asks for Auto tags (`capture/context-input.ts`), so other inputs keep their bytes. The note is intent, not evidence: it never admits an input on its own, and provenance refuses any proposal that cites it. No other suggestion writes capture.

Answer handling takes capture locks before the job/attempt/question locks, reuses the owning capture edit validation and publishes events last. Answer, human edit, the session's inbox item and events commit together. A deferred publication check rolls back an applied capture edit if its final event is omitted. Public capture responses read the cursor after publication. Exact answer redelivery adopts the original answer's receipt, including after a lost commit acknowledgement or a fresh delivery key; changed payload conflicts.

Application questions cannot represent native permission handles. A cancelled or superseded attempt is never revived.

### What a session can hold approval on

A session can answer back in two ways that block its lot's approval. Both take the capture lock, as preparation and approval do, so each commits wholly before or wholly after either.

- **A question marked `blocks_approval`** blocks while the operator can still answer it. The mark is kept beside the question, never in its sealed text, and is never cleared: the question's state decides. A repeat with the mark marks the open question it matched without moving its revision, so an answer already under way still holds.
- **A flagged problem** (`flags/`) blocks until the operator resolves it with a reason or the lineage that raised it withdraws it. The lineage is the job, so the lot's next session of that stage can withdraw it. A suggestion never blocks.

`batchAgentState` reads both beside the batch's agent values, whether or not it has an Examine lead, and `materialize` raises `question_unanswered` and `agent_problem_open`. No review binds them, because settling one changes no fact. A retired lot is blocked by neither, and a split or merged lot's successors don't inherit its flags.

## UI and retained display

Processing has Overview, Examine, Research, Images and Match views under the existing five primary stages. Question forms pin their first exact question/context; polling updates validity without replacing the editing target or resetting dirty input. Global navigation uses the inherited dirty guard. Complete question/proposal payloads are compared with their accepted sealed producer message before display or answering.

Meaningful retained notes or ready relevant media admit an input. Media-only inputs never receive invented notes. Processing consumes the media module's owning interfaces and contains no media SQL, decoder or duplicate blob authority. A lot consumes its own media plus its linked Part; unrelated subjects do not change the scoped input. A lot session's input embeds only Part and location observations and omits mapping fields. A descriptor with a selected Part attachment fails with `unsupported_processing_input`, so the claim leaves its lot waiting; a declined or cleared one is left out of the scope. Actual provider sign-in, capacity and interruption are typed outcomes, but fixture outcomes do not establish real provider support.

## Verification and limits

The original repository environment's InvenTree server remains strictly read-only. Tests use random owned databases, synthetic identities and explicit fixture workers without loading that environment or constructing a target/provider transport.

## Read models and occupied capacity

Ordinary reads, inserts and plain keyed updates use Drizzle on the existing checked-out client. Row locks, compare-and-set, revision increments, `public.`-qualified pool reads and transaction isolation stay explicit SQL. Reviewed migration SQL remains the schema authority. Snapshot authorization, input freshness and cursor share one repeatable-read transaction. Question/proposal projections validate the complete accepted producer envelope before returning displayed payloads.

The actor lane row is only the Start, Cancel and Start fresh lock; it names no attempt and never changes. A session's held capacity is its slot, reported on session rows, never on a job (see the [agents architecture](../agents/ARCHITECTURE.md#held-capacity-at-startup)).

## Media locking and retained provenance

Command creation takes authorized capture batch/all sorted subject locks, media revision exclusion and the complete sorted digest union before any actor lane, job, attempt or question lock. The owning bulk seam returns genuine per-subject handles in request order. Each attempt pins its exact handle immediately after inserting its immutable command, including empty scopes. Publication remains last.

Read snapshots and activity use one authorized media snapshot with separate typed results per subject closure. Pending media and input capacity make the old input noncurrent and expose a safe blocker without hiding its history. Authorization, corrupt/missing retained command bindings and infrastructure failures propagate. Read paths neither acquire domain locks nor manufacture recovery pins.

Proposal provenance binds note ID and exact text digest, or evidence ID, version ID and content digest. Retained display verifies the complete accepted producer payload and those sources against the exact input. A digest from another version or batch is insufficient.

All actual agent/model/provider usage is prohibited until explicit later user authorization.

## Retired subjects

A lot split or merged before approval is marked `retired: true` in the capture snapshot. `startProcessing` refuses it with `subject_retired` (409) inside the idempotency closure, so an earlier committed start still adopts its receipt. A queued lot session for a retired lot, outside a lot group, ends at its claim without running a turn (`claimGate` in `agents/session/claim-gate.service.ts`). An answer to its open question is refused with `lot_retired` and writes nothing, Start fresh is refused with `subject_retired`, and retained proposals stay listed.

## Locking-query mapping

Lane, job, attempt and question row locks use Drizzle on the original checked-out transaction client, preserving capture→media→lane→job→attempt→question ordering and exact scope predicates. Explicit PostgreSQL text casts retain revision, attempt number and message sequence strings at the existing domain boundary. Shared job-column selection is a query projection, not state or revision authority. Insert-before-lock lane establishment, compare-and-set updates and publication order remain unchanged.

State transitions and supersession express revision increments as PostgreSQL arithmetic through Drizzle.

## Human capture context

Current retained batch/lot context materializes as labelled untrusted human-context notes with the original record IDs, authors and versions. `media-inputs/3` descriptors include only the selected closure's group labels/notes and per-evidence notes. Their digests and note identities participate in currentness. Part-attachment scopes remain unsupported in Processing.

Group/evidence note text stays verbatim within the existing note bound, while scope/version remains sealed in media context. Capture tag values use a bounded length-prefixed representation without escape expansion. Excessive combined note counts yield a typed capacity refusal; previously retained work becomes noncurrent rather than throwing a generic validation failure. Interpreted media-note validation counts Unicode code points like HTTP JSON Schema.

## Session profiles

Every profile runs agent sessions. `sessions/session-attempts.service.ts` creates each attempt with an opening manifest, a `processing/5` command on `bench-sessions` and a queued session. `createSessionAttempt` makes one job's attempt, whose session lineage is the job. `createLotGroupAttempt` makes a lot group's: each lot's own sealed input, one attempt that every lot job points at, and the group's own lineage. The stages are `examine`, `research` and `images`. Reading the evidence and identifying the lots belong to the batch-level Examine lead session. A Processing start can name Research and Images; any other stage is refused as a malformed request (400 `invalid_request`). It queues only what the lot's Match allows (`match_waiting` when every selected lot is held).

Session proposals and questions are retained in `processing_message` as `bench-intake-session/1` envelopes, bound to job, attempt, command and opening manifest. Proposals record what they rely on (`relies_on`), and publishing one also writes `processing_proposal_link`: a row for each source it relies on, cites or marks (`proposalLinks` in `provenance.ts`), apart from web pages. Staleness queries read sources from those rows (`proposal-links.repository.ts`), never the sealed value. Staleness is appended to `processing_proposal_stale`, never written into the proposal. A session question does not block its session. A `bench-intake-answer/2` answer to a question applies at most a quantity edit and then one note edit, in order in one transaction, publishing once (`questions/stepped-answers.ts`, `applyInOrder` in `capture/capture.service.ts`; see the [agents architecture](../agents/ARCHITECTURE.md)). It reaches the session as one inbox item. A job shows what still counts for its lot, whichever attempt published it (`shownOutputs`): the newest of each `schema_version`, and each amendment Match holds. Others show from the current attempt alone, stale. Its `currentness` is `stale` with its reason, `provisional` while an open question on a current attempt shares one of its fields and its subject, or `current`. A facts record's `quantity` counts for neither: the operator's count takes precedence over it (`RELIED_FIELDS`) (`proposalCurrentnessFacts` in `read.service.ts`, one bounded query per batch plus the claim and Review gate's, which also names those questions for the session history).

## Stable identity and per-lot successors

- **Stable identity** (`stable-identity.service.ts`): the lead session's identity proposal is stable when it cites the lot's current observation set in `relies_on` (`{kind: 'observation_set', lot_id, version}`). Its `propose` runs on the `agent_writer` pool. In the same transaction `onLeadIdentity` locks the lot row, compares the version and requests a Match search (below). The lot's Research and Images keep it and are told what changed ([identity changes](#identity-changes)). The lot's earlier identities are stale (`source_superseded`), and so is every output that cites one. An identity relying on an older set is refused as stale.
- **Claim and Review gate** (`identity-basis.service.ts`): every Examine identity keeps its lot as it was when published (`processing_identity_basis`: a digest of the readings and region of each active member, and of each observation it cites). The checks compare those and the observation sets the identity cites with Capture, for a proposal and everything it rests on through `proposal` sources, and only read: `proposalCurrentnessFacts` (the Processing read and session history) shows a failed one as stale, `pinnedIdentityCurrent` (Start fresh, replacement) refuses, and publication refuses reliance on it. A successor's claim, at its first start or a resume (`repairLotIdentity`), also writes the stale row (`source_superseded`) once, cascades it and tells the lead, naming the app as the source, so the lot waits and its group is told to stop work on it. It backs up the stale writes each change path makes.
- **Regrouping** (`regroup.service.ts`): every observation-set change (`bumpObservationSet`) supersedes the lot's Research and Images attempts that have not started and marks identities and facts relying on the set stale. Proposals relying on those identities, at any depth, are stale too (`cascadeStale`), and their sessions are told. After an operator regroup the lead is told to publish what went stale again (`lotRegroupedNotices`). The next stable identity requests a Match search, and Match then queues the stages that lost their work and tells the others.
- **The lot's facts** (`supersedeEarlierFacts`, `currentLotFacts`): a lead's `examine-facts/1` relies on `quantity`, its lot's current observation set (`requireOwnObservationSet`) and that lot's evidence only, never on a proposal, and nothing relies on it (`refuseExamineReliance`). Publishing one starts no successors, requests no search and tells no session: it marks the lot's earlier facts records stale (`source_superseded`) and becomes the lot's one current record, which Research's brief carries as its `facts` entry. A regroup stales it with the identity; an operator's quantity edit or an answered quantity question stales it alone, leaving the identity current.
- **Claims**: a superseded or cancelled attempt settles its session as cancelled; a queued successor whose lot's identity isn't current waits.

### Identity changes

A lot stays in its Research and Images sessions while its identity changes (`identity-notices.service.ts`). `identityPinCurrent` decides whether a session may publish, ask or flag about it. `lotMayRun` and `lotMayRunSql` decide if it may run; change both.

- **Hold:** when the identity stops being current, the group gets `identity_hold`. Paths that stop one call `holdStoppedLots` or `requestSearch` after its last write.
- **Decision:** when the lot can go on, its job gets what to decide in `match` (new revision) or `identity_decision` (same). `processing_proposal_kept` records outputs kept.
- **Answering a hold:** a decision answers a `search` hold up to its generation, but only an earlier `stale` one: a search in flight settles the stale identity.
- **Questions:** only the attempt that asked can close one (`question-closures.service.ts`). Lock capture, job, attempt, then question.

## Match (`bench-intake-input/7`)

Match (`processing/match/`) searches InvenTree and this app's other unapproved lots for each lot, before Research or Images run, and asks the operator when it finds something.

Before changing search, decisions or approval validation, read [Match ordering and outcome binding](match/README.md).

## Lot groups (`bench-intake-input/7`)

- **Unclaimed lots** (`jobs/job-queue.service.ts`, migration 0062). Queueing a Research or Images stage (Start, Match's queueing, Start fresh) writes no attempt: the lot job waits `unclaimed`, with `unclaimed_since` set. It keeps its step's instructions as saved then (`step_instructions`), and a failed group's automatic retry keeps the text the lot's failed input sealed. A requeued lot first leaves the session holding it. Start, cancel and Start fresh answer `bench-intake-processing-receipt/2`, naming the jobs and the attempts that exist, maybe none; cancel takes an unclaimed job by its revision alone. Regroup, and an outcome that skips the stage, end an unclaimed job as superseded. The Processing read lists an `unclaimed` lot job without attempt fields (`unclaimedJobs`), as it does one whose wait ended after an earlier session (`endedJobs`), with a `blocked_code` when its own inputs keep it waiting (`waitingInputBlocker`).
- **Claim** (`lot-claim.service.ts`). The session worker's `agent_writer` loop takes, per batch and stage and under the batch's capture lock, unclaimed jobs oldest first that Match allows now, all in the first one's mode and queued with its step text, up to the stage's lots-per-session cap and within one input's 64 media versions. A sealed group takes no more lots, so a session queued now must be able to take a slot (`groupPace`; `sessionSlotsToSpare` in `agents/session/slots.service.ts`), and either no unclaimed job has joined the stage's queue within 20 s (`LOT_CLAIM_QUIET_PERIOD_MS`, read from `unclaimed_since`) or the pass can fill a group to its cap. The wait ends once the oldest claimable lot has waited 60 s (`LOT_CLAIM_MAX_WAIT_MS`). A lot whose Part has a selected attachment, or with no photo or note left, stays unclaimed and out of the group until that input changes. Any other refusal to seal fails the pass, except inputs over their limits: the oldest lot is sealed again, alone if it was refused and without the refused lots if not, and fails only if refused alone. Each lot's input is sealed with its outcome, mode, identity revision, pins, `group` (the lot ids and cap) and queued step text; `sessions/claim-input.service.ts` measures a lot the same way for Start fresh and for a notice. One attempt on the first lot's job (the anchor) holds them through `processing_attempt_lot` memberships, each naming its lot's input; `processing_lot_group` records the group's lineage (`agent_session_lineage`, kind `group`) and cap. Every job's lineage is its own `agent_session_lineage` row.
- **Membership.** A lot's part in a group ends `released` (Start fresh, or work queued again because its Capture binding changed), `finished` (Match skips its stage, or it published its output before the session failed), `cancelled` or `failed`, while the attempt goes on as long as another member is active (`supersedeJobAttempts`, `endGroupMembership`); the group is told with a `lot_left` group item. Questions and answers reference memberships, so any member's are kept. `transitionAttempt` moves every active member's job with the attempt. `processing_proposal_job` maps a group's proposal to its lot's job.
- **Failure** (`settleFailedGroup`). A failed group's unfinished lots are requeued once each; one whose previous group failed before finishing it too stays Failed until the operator starts it.
  A lot it had finished is Done. Once its output is no longer in force, an unread waking notice starts it again (`restartFinishedLots`), in the transaction that found its sealed input fits. If it doesn't fit, or the group before failed too, finished or not, it is Failed on its last attempt until the operator starts it. It stays Done while it can't be sealed (`restart-looks.ts`) and, under a new Match outcome, until it fits, whatever failed before, though Processing shows it as superseded while its media can't be used.

## Selective rework

- **Answers and corrections** (`currentness.service.ts`): `fieldsSuperseded` makes stale every current proposal for the subject relying on an affected field, and every one built on those (`cascadeAll`), and sends each relying session a `revision` notice, pinned ones that published nothing included. Answers use the question's declared `fields` (`answer_received`). A capture `lot` edit of the Part link (identity) or quantity is an `operator_correction`. Other proposals stay current, a facts record included: the operator's count takes precedence over its quantity alone.
- **Observation corrections** (`observationCorrected`, `observation-correction.ts`): a changed reading or region stales every proposal resting on the observation, the identity included, and tells the lead and the lot's sessions. An observation joining a lot sends no correction; the regroup tells the lot. A count or same-item correction leaves Examine's identity and Research's amendments current, since neither can rely on the quantity. Every other proposal resting on the observation goes stale: the facts, which the lead is asked for again, and any Research or Images output, one whose match note gave search keys included, whose session is told. The lot goes on (`identityPartsCurrent`), and its other sessions aren't told. `leavesIdentity` and `observationContentSql` state one rule for the stale write and the basis; change them together.
- **Values the operator replaced** (`value-notices.service.ts`): when the operator's MPN, manufacturer, quantity, packaging, date code or condition replaces one a session gave, that session gets one `override` notice for each pair. The inbox item, read under the job's lock, is its only record.
  Every write that changes a value the field model reads calls `valueNotices` before and after its own stale rows, which can hide one agent value and expose another, and always before the stream head. Preparation and approval call it for a missed write. `value-notices-sequence.integration.test.ts` must draw each such write.
  Facts are read from the lot's latest record, even stale; identifiers from what is current. Tell a session only what its own output says of that lot (`publishedValue`) and what the operator sent: `lotFields` also gives other lots' values and merged ones.
- **Values an output used** (`value-reliance.service.ts`): a `research/1` names each of its lot's quantity, packaging, date code and condition it used, by reference (`relies_on.values`). `lotValues` alone works references out: a stale record or recount moves none until Examine publishes another value. Between its two looks for overrides, `valueNotices` stales each output whose value moved and sends its session one `value` item, or its answer when its question set the value. An answer that set the value goes in that item with all its steps. `fieldsSuperseded` sends the answer to the other sessions that rely on the quantity, those whose value it confirmed included (`about`), and leaves `valueNotices` any output that names every changed value, and a same-item mark's notices wait for it (`tellLater`).
- **Evidence**: an observation added to a lot sends its Research and Images sessions an `evidence` notice, keyed by the lot's set version; the wake sweep resumes finished or waiting ones. An observation leaving a lot makes proposals citing it, and proposals relying on those, stale (`evidence_removed`), and notifies their sessions and the lot's Research and Images. Removing an evidence item from the batch (`evidenceRemoved`) does the same for proposals citing or relying on its versions, observations on them or its evidence notes, and also tells the Examine lead when the item is its own or it knows of it (`toldToLead`); restoring such an item sends the lead an `evidence` notice, keyed by the restore revision. See [removed evidence](../../media.md#removed-evidence).
- **Manual-only deployments**: without Processing grants on the capture role, these hooks do nothing.

## Examine lead job

- **Job:** the batch-level `examine` job has no subject (`ProcessingJobRow.subject_id` is null). Paths that predate it call `requireLotJob` and refuse it.
- **Reads:** its proposals and questions bind to the batch rather than the job's subject. `processingSnapshot`, `processingActivity` and the inbox projection treat its media as batch-scoped.
- **Creation:** `processing/examine-trigger.service.ts` creates it, or sends evidence notices to it, from the session worker loop on the `agent_writer` pool. A file is due a notice when it is in neither the current attempt's pins nor an earlier notice of the job; an earlier attempt's pins don't count, as Start fresh seals a new manifest.
- **Inputs:** `sessionLeadInputManifest` seals all notes, evidence and group notes as hints, and `lockBatchMediaInputs` pins every ready original that is the lead's (`isLeadEvidence`: not a fetched datasheet nobody linked or grouped).
- **Evidence:** the lead session's `fetch_evidence` reaches its pinned media and evidence notices. It returns 768 px previews or region crops, plus each page's preview size, the evidence label and the operator's note.
- **Turns:** the opening message carries the lead instructions, and the lead's turns also allow `record_observation`, `propose_lot` and `regroup`.
- **Synthetic profile:** `agents/session/synthetic-lead/synthetic-lead.ts` scripts the lead from each photo's note: one observation per listed item, the same marking across photos as one lot, and a quantity basis without summing photos of the same items.
- **Operator answers:** a lead question names its subject or none. A quantity answer needs a lot; a clarification without one becomes a batch note.

**Operator identity corrections.** After an operator's Capture edit of a batch, `matchCaptureHooks` also calls `recordIdentityCorrections` (`match/correction.service.ts`): when the identifiers a draft Part confirms (an MPN with its company, a SKU with its supplier) contradict the merged identity of an Examine lot on it (another MPN or maker, or a SKU where it names others), every Examine lot on that Part subject takes the operator's identity, its revision advancing, with a new interactive search committed for the API's sweep. The correction stands while the draft keeps those identifiers and, once the lot is on an existing Part, on the ones it was searched with: Check again, the drift sweep and an Examine republish search with it (`correctionStands`, `correctedIdentity`). A Part choice change stales linked lots' identities only when what identifies the Part changes (an existing Part's PK, or a draft's MPN and maker, SKU and supplier, and its name only without either), and not for a lot whose draft confirms nothing its merged identity doesn't already say (`confirmsMergedIdentity`).
