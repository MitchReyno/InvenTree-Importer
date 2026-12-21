# Implementation notes

Departures from the plan, surprises and decisions the design left open, recorded as the work happens. Routine verification and review outcomes are in each PR's description.

## Fresh-batch cutover decision, 2026-12-12

Mitch withdrew task 18 and the retained-session transition in task 19. The earlier implementation was never merged. Drain running work and confirm released capacity before switching the actor. Start fresh batches on the stage profile after the switch. The cutover preserves configuration, inventory witnesses and external-effect idempotency records. Task 19 still covers routing new batches with and without evidence.

Pre-review impact check: searched the delivery map, dependency list, state table, delta scenarios and operator guidance for the old upgrade and pending handoff. Removed the retired delivery gates. Checked a drain with pending chat, a held slot after cancellation, a fresh evidence-free batch and an approval with a retained witness against the revised plan. The drain and effects admission checks still apply.

## Task 1 (PR-A): briefs, input `/7`, read tools and the stage packs scaffold

### The test-only switch

- The switch is `INTAKE_TEST_STAGE_INPUTS=local`, read into `ProcessingConfig.stageInputs`. It is accepted only with `INTAKE_PROCESSING_PROFILE=synthetic-session/1`; any other value or profile refuses to start (`unsupported_processing_profile`). (PR-G2a later admitted it with `shared-vm-agent/4` too; see its decisions below.)
- No configuration sets it. The development launcher's environment allowlist (`tooling/dev/environment.cjs`) doesn't carry it, so neither `pnpm dev` nor an environment file can turn it on; only tests that start their own processes pass it.
- A session worker paired to the VM bridge refuses to start with the switch on, so the bridge route keeps sealing `/6`. A worker refusing a retained `/7` input on the bridge route is task 11's, with the route setting that replaces the switch. (Owner after the 2026-12-11 split: still task 11, PR-G2c.)

### Brief revision and views

- A brief's `revision` is the capture revision it was read at. A question asked or answered without a capture edit leaves the number unchanged but changes the brief, so `newer` compares the brief's digest, not the number, and reports the current capture revision.
- Entries are packed into pages of about 32 KiB (`BRIEF_PAGE_MAX_BYTES`); an entry larger than that, such as a note of 8,192 four-byte characters, has a page of its own. One entry may be at most 192 KiB (`BRIEF_ENTRY_MAX_BYTES`), a stored page 256 KiB, and a brief at most 64 pages (`BRIEF_MAX_PAGES`); beyond those the brief is refused as `processing_input_capacity`.
- A sealed input keeps as many leading pages in its manifest as fit the 240 KiB retained-input cap; the rest are in `processing_input_page`, each sealed by index and digest in the manifest.
- Current views are kept whole in `processing_brief_view`, by digest, up to 2 MiB each. An attempt keeps the four it read most recently (`BRIEF_VIEWS_PER_ATTEMPT`), where continuing a view with its token counts as reading it (the view is kept again even if a read at once had dropped it), and drops the rest; a token for a dropped view, or a view past 2 MiB, is refused as `brief_revision_unavailable`.
- Page tokens are the cursor (attempt, view, digest, page) as canonical JSON in base64url. They are not secret: a read checks that the token names the caller's own attempt and a view it still has, so a forged token can only reach that session's own briefs.

- A read tool assembles a current view in one repeatable-read transaction, so a view never mixes two capture revisions. It takes no row locks and writes nothing there (a repeatable-read transaction can fail on a row changed since its snapshot); it checks that the capability names a running session whose attempt is running and current. A read that starts a current view keeps it afterwards in its own transaction, under a per-attempt advisory lock, so reads at once neither fail on each other's insert nor keep more than the bound. No test interleaves an edit inside one read: the interleaving needs a seam inside the read that the code doesn't have.
- `read_batch` for a `/7` lead returns the revision of the brief it read as `revision`, the lead's `base_revision`, so a write based on an older page is checked against that page's revision. A `/6` lead's `read_batch` keeps its schema (no arguments) and description.

- A read with a token never pages the current brief; only a read that starts a current view does, and a current brief past the page bounds or the 2 MiB view bound is refused there as `brief_revision_unavailable`, while the sealed brief and views already kept still page. A batch can reach that: a hundred group instructions of 8,192 four-byte characters are a hundred pages. Each saved instruction is its own entry, so no single entry grows with the number of groups, and a retired group's instruction is left out, so ungrouping brings such a brief back within bounds.

### Brief content the design left open

- **Asked-list fields.** Examine works on markings, identity and quantity; Research on markings, identity and research; Images on identity and images. A question is in a brief when its subject is in scope and it names one of the stage's fields. An earlier runner question names no fields and is always listed.
- **Parts.** The Examine brief has a `parts` section (each Part subject's id, label and revision), as `read_batch` listed Parts for earlier leads.
- **Pinned identities.** A Research brief's identity entry carries the pinned proposal as published (summary, catalogue, sources and reliance), not only its id, so its values reach Research before typed outputs exist.
- **Lot edits** are the lots the operator created, edited or left out of the batch, as they stand now. Each state's `edit_id` (`lot:<lot>:<digest>`) is derived from what the entry says, because an exclusion advances no lot revision: the same id always means the same facts. Including a lot again returns an untouched agent lot to its agent state, so it leaves no lot edit. No proposal source kind cites an edit yet; citations belong to the typed outputs (task 2).
- **Corrections from before this change.** Migration `0039` lists the agent observations the operator had edited by then (`capture_evidence_observation_unkept_correction`). Those with no kept reading since show their current reading with `earlier_known: false`; the row didn't say whether an edit changed the reading, so one that only moved an observation or marked it the same item reads this way too. Edits after the migration are never guessed at: only a kept reading is a correction.
- **Why a lot is flagged.** Each operator edit that flags a lot to look at again (an observation edited, or a same-item mark set or cleared) is kept in `capture_lot_reexamine`, with the lead looking again, which clears the flag. The Examine brief's lot entry lists the reasons since the last look, the most recent 100 with a count of the rest; a flag set before reasons were kept has none listed.
- **Images orientation.** Observations record a region and page but no orientation, so the Images brief carries regions only. Items to keep out of frame are other lots' active observations on the same page of the same version.
- **Batch and order notes** from the batch settings are human facts too (`setting_note` entries, the latest saved text of each; a removed note is left out).
- **Question state.** An asked question's state is the one the Processing read shows: an open question whose job's input is no longer current, or whose asking attempt was replaced, reads as superseded (`staleOpenQuestion`, shared by both).
- **Notes.** Each note says what it is about: a subject, an evidence item (`evidence_id`) or an evidence group (`group_id`), or none of them for the whole batch. A brief's notes are the batch's, the lot's and its Part's capture notes, the lot's context, and the group and evidence notes of the session's media scope. A current view reads the media notes again; if the scope can't be read (its media isn't ready or is over the input limits), it keeps the sealed ones that still apply: those of evidence with a version not removed and of groups not retired.

### Pipeline version

- Every queueing entry point (Start, stable-identity successors, replacement and the Start-fresh check) seals the lead's version, read from the lead job's current input, or the configuration's when the batch has no lead. A new lead seals the configuration's version.
- Under `/7`, Start pins the lot's stable identity (the lead's latest identity proposal relying on the lot's current observation set that isn't stale), as stable-identity queueing does; an operator-entered lot has none. Earlier versions keep Start's empty pins.
- Under `/7`, Start offers Research and Images only: an Inventory stage in the request is left out, and a request for Inventory alone is refused as `unsupported_processing_stage`. Waiting for a `/7` lead is PR-G2's; Match for operator-entered lots is PR-C's. (Owner after the 2026-12-11 split: waiting for a `/7` lead is task 19's, PR-G2c4.)
- Only a configuration that seals `/7` writes one, checked before any provider setting is read (at Start, replacement, the Start-fresh check and stable-identity queueing), since no setting can make another configuration seal it. Under any other configuration a batch with a `/7` lead gets no new `/7` input: its lead's stable identity stands and queues nothing (as with no provider on), and Start, replacement and the Start-fresh check refuse as `unsupported_processing_profile`.
- A batch with a `/7` lead under a configured profile that can't run it (no stage packs, or no sessions at all) is refused at Start, replacement and the Start-fresh check as `unsupported_processing_profile` (422), an existing Start-fresh refusal, rather than sealing a `/6` attempt or a legacy stage for it.

### Retired groups' instructions (Mitch's decision, 2026-11-25)

Mitch decided that `/7` sessions don't get a retired (ungrouped) evidence group's instructions. The brief leaves them out, and the instruction relay (`instructNewSession`, `deliverInstructions`, `deliverMissingInstructions`) skips them for `/7` lineages. Ungrouping a group withdraws its instruction items that a `/7` session hasn't read yet: they stay in the append-only inbox, recorded in `agent_session_inbox_withdrawal`, and every reader of pending items skips them, so they are never delivered and wake nothing. Items already read stay in the history; withdrawn ones were never given to the session, so the history leaves them out. A wake and a turn's settlement take the batch's share lock before requeueing a session, so an ungroup (which holds the batch) orders against them and its withdrawal is seen. A resume whose only pending items were withdrawn between queueing and claim goes back, without a turn, to the state the wake moved it from (kept in `agent_session_resume`), so an interrupted session stays interrupted.

"Read" means given, not acknowledged: a `read_inbox` call acknowledges what the previous call returned, and a provider turn acknowledges what it accepted (`onDelivered`) only when the turn settles successfully, so between those an item returned by `read_inbox` or handed to the provider is recorded in `agent_session_inbox_release` under the batch's share lock, and an ungroup never withdraws a given item. Every `/7` attempt queued on a lineage withdraws what is still unacknowledged for groups already retired, given to an earlier attempt or not, since the new conversation inherits the lineage's inbox; the history keeps a withdrawn item that some attempt was given. Earlier inputs keep today's relay, which gives every group's latest instruction. A deployment without Processing (media only) has no sessions, so its ungroup withdraws nothing.

A sealed brief isn't resealed when a group is retired after it: sealed inputs stay immutable (the design's constraint), and the session sees the change through its current view, as it does any other edit after sealing.

The trade-off: an instruction that still applies after ungrouping must be given again, on the new group or as a lot or batch note. The requirement is the delta's "Stage sessions get only live groups' instructions".

### Evidence removed after sealing

A sealed brief keeps its bytes, but nothing of evidence removed since reaches the session (`processing/brief-removal.ts`): the opening a first turn is given, sealed pages and kept current views are served without the removed item's evidence, observations and their corrections, evidence notes and keep-out regions, without a pinned identity that cites or relies on any of them (withheld whole; the removal also marks it stale), with its observations left out of lot entries and other observations' links to them (`same_item_as`, `supersedes_observation_id`) dropped, and any other entry still naming it left out, as a native prompt staged from an earlier input leaves them out. A page's `sha256` still names the view it belongs to.

### Contract validators compile on first use

`@invimport/contracts` compiled every schema when it was imported. The brief's schemas added about 1.2 s to that, which made the API's first start miss the 5 s health deadline in `tests/functional/pg/media/media-startup-authority.test.ts`. Validators now compile on first use and are kept; importing the contracts takes about 0.2 s instead of about 2.8 s. A contracts test compiles every schema, so a schema the strict compiler refuses still fails a test.

### Open items

- **Notes appear twice in a `/7` input.** A `/7` manifest keeps the `/6` `notes` list, because note citations are verified against the note text the manifest seals (`processing/provenance.ts`), and the brief's human section holds the same notes again. Only the brief's copy can move to the page store, so a lot whose notes alone come near the 240 KiB cap is refused as `processing_input_capacity` although its brief pages would fit. Moving note citations onto the brief belongs with the typed outputs and their citations (task 2); until then the limit is the one `/6` has.

### Contracts

- `ProcessingInputV7` lives in `contracts/src/stage-input.ts`, so the brief can carry a `SessionProposal` without a module cycle between `processing.ts` and `brief.ts`. `SessionInput` (the `/6` or `/7` union) is a type only. Registering it as a schema would put both versions in the generated OpenAPI document again; `decodeSessionInput` validates against the version the bytes name.
- `answeredValues` now takes the question's view (`questionView`), so the brief can read answers to questions it decodes from their stored bytes. A `/1` answer's prompt is the view's title, which for a `/1` question is its prompt, as before.

## Task 2 (PR-B): typed outputs, boundaries, revisions and no repeated questions

### Revision senders and proposal readers (2.1)

- **Revision senders**, all in `processing/currentness.ts` except the last: `fieldsSuperseded` (an answer, from `session-answers.ts`; an operator's lot edit of its Part link or quantity, from `capture/repository.ts`); `observationRemoved` and `lotRegroupedNotices` (every observation-set change, from `bumpObservationSet` in `capture/evidence-observations.ts`, by the lead's lot forming or the operator's moves); `cascadeStale` (under every path that makes a proposal stale); `evidenceRemoved` (`media/removal-edit.ts`); the new `observationCorrected` (a kept reading correction, from `retainCorrection`); and `onLeadIdentity` in `stable-identity.ts` (a republished identity reaching a successor that has run). Match is a sender from task 3. `observationAdded` and `evidenceRestored` send `evidence` items, not revisions.
- **Proposal readers:** `retainedSessionProposal` (the Processing read and the history), the brief's identity entries (`readIdentities`), `stable-identity.ts` and `currentness.ts` (SQL over `relies_on` and every value's `sources`), `provenance.ts` (citations), the contracts' Records projection (origins, by casts), and in the frontend the Processing read's `summary` and `subject_id`, `ProcessingSources` (top-level `sources`) and the history's `ProposalDetails`.

### Decisions the plan left open

- **Typed kinds keep the `/5` base.** Every typed output has `subject_id`, `summary`, `sources` and `relies_on`, so stable identities, currentness, cascades and removal read it as they read `/5`, and the frontend's Processing views show its summary. `propose` for a `/7` session takes `SessionStageProposeArgs` (Examine's and Research's kinds); `/6` sessions keep `SessionProposeArgs`. `images/1` is in the contract now, on recipe `/2`, which has no marks field; `propose_images` is task 10's, so a `/7` Images session publishes nothing until then, and the synthetic Images driver publishes nothing.
- **The Match outcome contract and its fixture.** `MatchOutcome` (`contracts/src/match-outcome.ts`) is the persisted outcome Match will record: a clear verdict or a decision, its revision and the modes it sets. A `/7` lot input seals `match`: the outcome it was queued under, as revision and basis, and its stage's mode. Until Match exists every queueing path seals no outcome and the full mode (`sealedMatchFor(null, stage)`), and the tests' fixture is `requeueLot` (`tests/support/stage-sessions.ts`), which queues a lot stage with a given outcome and mode through `queueJob`'s `match` option; task 3 passes real outcomes there.
- **Pins.** Within PR-B a session's mode never changes after it is sealed, so the pins a `research/1` or `images/1` carries are its attempt's: the sealed outcome and mode, and the identity proposals it was pinned to. Nothing records them separately; task 3 records each proposal's pins when it publishes, once a `match` item can change a session's mode, and marks proposals stale when the outcome or mode changes. Until task 4's merged identity, the identity revision is the pinned identity proposal.
- **The estimate.** A lead's `examine-identity/1` quantity is written to the lot's estimated quantity and basis by `recordLotEstimate`, as a capture revision attributed to the session, the same fields `propose_lot` wrote, so Review and approval read it unchanged. A lot the operator made or edited keeps its values, and the proposal keeps the estimate. Without the agent-writer pool, a lead's proposal with an estimate is refused rather than published without it. It is written after the identity's successors are queued, so the transaction takes the media and job locks before the stream head, as the decoder does, and it isn't written for an identity that is stale at once (one relying on another observation set than the lot's). An estimate the lot already took stays when its identity later goes stale, as a `propose_lot` estimate always has; withdrawing it then is listed below.
- **What an identity relies on.** The synthetic lead's `examine-identity/1` relies on `markings` and `identity`, not `quantity`, so an answer about the count leaves the identity, and the successors pinned to it, current, as the separate `/5` quantity proposal did.
- **Repeated questions.** A `/7` ask takes `SessionStageAskArgs`: the `/2` question plus `new_evidence` (evidence versions the session may fetch) and `conflict` (text). They are kept in `processing_question_basis` (migration `0046`) beside the question rather than in its sealed bytes, so the question contract and every reader of it stay unchanged. An earlier question covers a new ask when it is open or answered (as the Processing read shows it), is about the same subject, shares a field, and leaves the ask nothing new: no evidence, named as new or shown in one of the ask's figures, that it didn't itself show in a figure or name as new, and no conflict other than its own, compared by words whatever their case and spacing. Questions of every job of the batch count, newest first, so Images is told what Research already asked. An ask naming the open question it `replaces` is stored without the check, whatever else covers it. The conflict comparison guards against an agent asking again by mistake; it is not a check an agent can't word its way past.
- **Releases** are `photo_release` outbox items, as the design says, one per view (a unique index), recorded by `recordPhotoRelease` on the runner connection. The history and the activity read leave them out. A release that fails to record fails the synthetic turn: it grants no citation, so the safe direction holds either way. For `/7` the in-memory delivery map isn't consulted for citations or figure pages.
- **Revisions.** A lineage gets `revision/2` when its current attempt's input is `/7`, and the earlier shape otherwise. Besides the field, reading, proposal and Match changes the spec names, an observation joining or leaving a lot and removed evidence are changes of their own kinds. A lot edit names a field it sets even when the value is unchanged, as the earlier trigger did. A removal's brief revision is the capture revision, since a removal advances only the media revision. The history shows a `revision/2` by its fields and reason, as before; its changes reach the session, not yet the page.
- **Relying on current facts.** A `/7` proposal relying on a proposal already stale, on an observation at another revision than its current one, or on a lot's observation set at another version than its current one, is refused as `stale` rather than published current; the session reads its brief again. Any change of revision counts, not only a reading's, so a session may be asked to re-read after an edit that didn't change the reading. Earlier inputs keep accepting such proposals, and a `/6` lead's identity on an older set is still stale at once.
- **Long revisions point to the brief (Mitch's decision, 2026-11-25).** A `revision/2` whose stored payload, measured as PostgreSQL keeps it, would pass the inbox's 32 KiB bound keeps its source, brief revision and what changed, and leaves the long values out (`values_in_brief`): a correction is `reading_in_brief` and an answer `answer_in_brief`, while field changes, which carry only short Capture values such as a quantity, stay inline. The session reads the values from its brief, where they stay: a correction's as the correction entry of that observation and revision, an answer's as the answer entry the revision names (`answer_in_brief`), so a later current view still holds them. The spec delta adds "Long revisions point to the brief". The size is estimated conservatively in the app (the JSON plus a byte for each separator jsonb spaces out), so no item reaches the database's check.
- **Revisions are never cut short.** A revision with more changes than one item holds (100, or the byte bound) is sent as ordered parts (`part`), each its own inbox item.
- **Answers in revisions (Mitch's decision, 2026-11-26).** An answer reaches relying `/7` sessions as an `answer` change carrying its steps as the operator gave them: a choice with its option id or the words of "Something else", a number with its basis, or text. A field change accompanies it only where the answer changed Capture: the lot's quantity a number step set, with the quantity before and after. A quantity answered in words is the answer alone. Over the inbox's bound the answer becomes `answer_in_brief`.
- **A republished identity releases the lot (the design's "Which identity changes release a lot").** When Examine republishes the identity of a `/7` lot whose Research or Images has run, that session didn't make the change, so what it published is stale (`source_superseded`), its lineage is told in a `revision/2` naming the new identity and the stale proposals, and the stage is queued again from the new identity; the new attempt reads the revision from the lineage's inbox. It never cites the new identity from the old attempt. The lot's earlier identities are retired (`source_superseded`) in the same transaction and named in that revision, so a stale replacement can't make an earlier one the stable identity again. Everything built on a retired identity is stale too, each affected session told once, and an identity relying on one it would retire is refused. This is the single-lot form: releasing one lot from a group of several, without ending the session, is task 9's.
- **Markings are the lot's.** Each marking of an `examine-identity/1` names an active observation of the lot it is about, and a reading correction stales a `/7` identity whose markings name the observation, whether or not it also cites it in `relies_on`.
- **Replacing a question.** Since a replacing `/7` ask skips the duplicate check, the question it replaces must be open on the asking attempt; one a restart or Start fresh superseded is refused. A `conflict` must be text PostgreSQL can store.
- **Examine's own revisions.** When the Examine session revises one of its observations in place, what relied on the earlier revision is stale (`source_superseded`), with what was built on it, and the sessions are told as for an operator's correction, the session named as the source. A changed reading is kept as a correction too, which the brief shows with `source: agent`, so a revision that leaves it to the brief can be resolved.
- **Moved crops and counts.** An edit that moves an observation's region on its page, or changes how many items it shows, by the operator or by Examine, stales `/7` reliance on the observation as a reading change does; the revision names the region (`region`) or count (`count`) before and after, and like a reading it is given as the evidence's removal once that evidence is deleted.
- **Claim and Review gate (Mitch's decision, after review round 14).** Rounds 6 to 14 each found another Capture path that changed what a pinned identity rested on without writing a stale row, so per-path stale writes can't be shown complete. Every `/7` Examine identity, stable or not, now keeps the lots it rests on as they were when published, its own and each whose observation set it cites (`processing_identity_basis`, migration `0046`: by lot, each member Capture showed, with its revision and same-item mark). Each check compares that, and the observations and observation sets the identity cites, with Capture, for the proposal and everything it rests on through `proposal` sources (`processing/identity-basis.ts`). The checks are reads: the Processing read and session history (`proposalCurrentnessFacts`) show a failed identity, and what rests on it, as stale; Start fresh and replacement (`pinnedIdentityCurrent`) refuse with `identity_waiting`; publication refuses reliance on it as stale. Only a successor's claim, at its first start or a resume (`claimPinnedIdentity`), writes: the stale row, through `ON CONFLICT DO NOTHING RETURNING`, so whichever claim finds it first stales what was built on it and tells the lead once, with the app named as the source (`{kind: 'app'}`) because the change's author isn't known. The successor waits. The check reads stale rows and the basis together, so a claim racing another's stale-row write still refuses. The kept lot is the lot Capture shows: members on removed evidence leave it, and removing a member's evidence stales the identity then (`evidence_removed`), so restoring it can't bring the old identity back. Removal also stales every `/7` proposal citing the observation set of a lot that lost a member that way. An identity of a retired lot, or resting on one through a cited set, fails the check too, and publication refuses reliance on a retired lot's set; its successors don't start, and Examine isn't asked for a new identity of a lot that no longer exists. A Review command tells relying sessions before its revision takes the stream head. A correction of an observation an identity kept stales that identity when made, cited or not. A cited note a later one replaced, a photo's note or a group or batch note, or a group note whose group was ungrouped, fails the check for any `/7` output wherever it cites it (its reliance, its sources or its values' sources), and publication refuses it. Choosing a different Part for a draft Part, in the Part editor, a record edit such as its MPN, or Review, stales the identity of every lot linked to it, and Examine relinking a `/7` lot to another Part stales the lot's identity. Marking an observation the same as the group it is in, either way round, or clearing an unset mark, changes nothing. The synthetic lead's `/7` identity cites the sealed note of its lot's own photo. A `/7` lot session neither starts, resumes nor publishes for a lot Review retired (its attempt is settled, not left queued) nor asks about it, and a mode sealed for another stage grants a session nothing. Under `/7` an answer about a Part (not one about the batch) stales and tells what relied on the answered fields of each lot linked to it. Repairs take a per-batch advisory lock, so claims staling related identities don't deadlock. A `/7` successor that has run checks it too before each resume, and waits instead of resuming; the current brief reads a failed identity as stale. For earlier inputs the check sees only the pinned proposal's own stale row, as before, since they keep no basis. Review's lot evidence shows a stale candidate as stale and offers none of its values. A repair at a resume publishes once. A worker without the agent-writer pool can't publish a stable `/7` identity, since retiring the lot's earlier identities and releasing their successors needs it. The stale-row writes stay, so sessions are told when a change is made; the gate is the backstop behind them. From round 15, an identity-currentness finding blocks only when a stale identity gets past the gate into Review, approval or a claimed successor.
- **Only active observations are current.** A `/7` proposal can't rely on a suggested observation: a suggestion isn't Capture's yet and dismissing it deletes the row.
- **An identity cites its lot's set.** A `/7` Examine identity that relies on `identity`, or says what the item is (candidates, maker, packaging, date code, condition, NOS signals, an NSN or Match notes), must rely on `identity` and cite its own lot's observation set; one with markings and an estimate alone needs neither, so every identity accepted for a lot can replace the one its successors were queued on.
- **Joining a lot.** An unassigned observation joining a lot, by the operator or the lead session, makes `/7` reliance on it stale, and the relying sessions are told with a typed `observation` change from no lot. A join no proposal relied on tells no one beyond the lot's set change, and one made with a correction in the same edit is told by the correction.
- **Replacing stays on one lot.** A `/7` ask may replace only a question about the same lot, since a replacement skips the duplicate check.
- **Same-item marks.** One notice per session for a mark, its roots included. Marking an observation as showing the same item as another, or clearing the mark, stales `/7` reliance on every observation it touches, the groups' roots before and after included, with the mark before and after (`same_item`). Delivery withholds a mark whose observations' evidence has since been removed, as for readings. With reading, crop, count and lot membership, that covers every edit that advances an observation's revision.
- **Start fresh keeps the mode.** Replacing a `/7` lot attempt seals the Match outcome and mode the replaced attempt had, so it can't widen what the stage may publish.
- **Review commands are lot edits too.** A Review command (moving lots, a bulk edit) that changes a lot's Part link or quantity stales what relied on it and tells relying sessions as Capture's lot edit does, naming the values before and after; a preview tells no one.
- **Every relying session is told.** An answer's or a lot edit's staleness reaches every session relying on what went stale, at any depth and pinned ones included, each once with the change that caused it.
- **Dependency walks end by themselves.** The republish guard and the cascade walk every proposal resting on what goes stale, however deep, since each proposal is visited once; no depth bound cuts them short.
- **The conflict is shown.** A `/7` ask naming a conflict has it appended to the question's reason (`Conflict: …`), so the operator sees why it was asked again; one too long to fit is refused.
- **Corrections, `/7` only.** An operator's reading correction marks only `/7` proposals relying on the observation stale and tells only `/7` sessions: the lead, which the wake sweep then resumes as for any unread item, the lot's Research and Images sessions, and the owners of those proposals, each once. Earlier inputs keep today's behaviour, where a correction tells no session.

### Departures


- **2026-11-25, task 2:** the PG tests were written after the implementation, not before it, and the contract tests with their schemas, as in task 5. So the tests did not fail first; the PR lists the negative controls run against them instead.
- **2026-11-25, task 2:** a worktree whose `node_modules` are symlinks to the main checkout resolves `@invimport/contracts` to the main checkout's package (pnpm's workspace links are relative to their real location), so contract changes in the worktree are invisible to the server. The worktree was installed with `pnpm install --frozen-lockfile --offline` instead; the lockfile is unchanged.

### Open items

- Typed outputs show only their summary, reliance and sources in the session history; their values reach Review and Records with task 6.
- The history shows a `revision/2` by its fields and reason; its typed changes could be shown on the session page with task 8.
- A lot's estimate stays when the `examine-identity/1` that gave it later goes stale; tying the estimate to its source proposal, so Review withdraws it, is open (Review's estimate reading is task 6's).
- For PR-C/PR-D (identity currentness, which Mitch scoped on 2026-11-26: a finding there blocks this PR only when a stale identity reaches Review, approval or a queued successor):
  - A marking's observation revision isn't checked at publication unless the identity also relies on the observation, so an identity published right after a correction can name the corrected observation and stay current until the next correction.
  - Under a configuration that can't seal `/7`, a republished `/7` identity stands and queues nothing without retiring earlier identities or releasing successors, as PR-A's rule above says.
  - A long correction and a move of the same observation in one edit leaves the former lot's sessions a `reading_in_brief` their brief no longer holds, since a lot's brief lists its current observations' corrections.
- A note added after a `/7` attempt was sealed reaches the session through its current brief but can't be cited, since citations of notes are checked against the sealed manifest; this is the note duplication item above.
- `answer_in_brief` resolves to the brief's answer entry, which shows each step as text (a choice by its label), not the structured value the inline `answer` change carries.
- A `research/1` or `images/1` that doesn't cite its session's sealed identity in `relies_on` isn't made stale when that identity is; the session is told, as a pinned session. Making the sealed identity a server-owned dependency is for PR-C/PR-D.
- Moving an observation out of a lot clears another observation's same-item mark against it without advancing that observation's revision; reliance on the moved one and on the set goes stale, but not reliance on the other alone.
- The lot an observation moves into gets the photo notice, not a typed membership change naming the observation and where it came from.
- The synthetic `/7` driver publishes an identity only when the lot has a sealed note; a lot formed from a photo label alone gets no identity, estimate or successors.
- The estimate test checks that Review labels an Examine estimate, not that preparation refuses it before the operator accepts it.
- An `answer_in_brief` sent to a session that relies on another lot's identity names a question its brief doesn't hold; making that answer readable by the told session without widening its lot access is for PR-C/PR-D.
- A release is checked per evidence version, not per page: a typed value can cite page 2 of a retained PDF after only page 1 was released.
- A same-item mark that makes Capture rewrite the lot's selected quantity tells observation changes only; quantity-field reliance isn't staled by it.
- A `research/1` datasheet may name neither a URL nor a retained version, and its nested URL isn't parsed as top-level web pages are; the retained version isn't checked to be a PDF.
- A long correction in lot A sent to a session relying on lot B's identity, which rests on A's, names a correction its brief doesn't hold; making it readable without widening lot access is for PR-C/PR-D, with the answer case above.
- A claim that read its attempt before a republish committed can, once it gets the batch lock, supersede the job's fresh attempt as well as its own; the stale identity still doesn't start. Rechecking the current attempt under the job lock is for PR-C/PR-D.
- The synthetic drivers' code-point truncation and refused-output failures (Research in both modes, the lead's identity) have no regression of their own; the lead no longer proposes an estimate of nothing.
- A stable identity's successors are sealed before its own estimate is written, so their sealed lot shows no estimate while the pinned identity carries one.
- Evidence removal tells proposal owners and the affected lots' sessions, not a successor pinned to an identity it stales that has published nothing; the claim check still refuses that successor.
- Replacing a photo's note writes no stale row; the claim and Review check catches it, so sessions relying on the note aren't told at the edit.
- An Examine move out of a lot tells the losing lot's sessions of the membership change and the regroup separately; the owner of a proposal citing the lot's set isn't named the stale proposal in one revision.
- PR-G1's sealed packs, beside this contract (packs not edited):
  - Examine's pack tells an identity to cite the lot's observation set in `relies_on`, but not to name `identity` in `relies_on.fields`, which the contract requires of an output saying what the item is; the refusal names both.
  - The ask guidance says to ask again "with evidence or a conflict the earlier question didn't have, naming it" without naming the `new_evidence` and `conflict` arguments.
- Count-only, region-only and membership notices to a `/7` session carry the reading-correction reason text; their typed changes say what happened.
- An Examine republication that changes only a lot's estimate doesn't tell or stale what relied on its quantity.
- The record-edit route to a Part choice change shares the Part editor's path; its own regression (which needs InvenTree references) is open.
- A Part choice change names the choice by mode and Part or draft name; a `set_mpn` edit that keeps the name is told with the same value before and after (the manufacturer MPN isn't named), though what relied on it is staled.
- Any change to a draft Part's choice, tags or description included, stales the identities of its linked lots; comparing only identity-bearing fields is for PR-C/PR-D.
- Re-recording an observation with the same reading, region and count advances its revision, which the claim and Review check then treats as a change.
- Released views survive a worker restart in the PG test by rebuilding the tool context on the same attempt; a process-tier test that stops and restarts the worker is open.
- The figure preview beside an existing question is tested to queue its renders and store nothing, with no renderer running, so it answers `preview_not_ready`; a rendered preview is covered by BI-019's figure tests.

## Task 3 (PR-C): Match

### Search endpoints and normalisation (3.1)

- **Endpoints.** The seven Match reads use the pinned InvenTree 1.5.0 (API 530) paths and filters, checked against its schema in `tests/fixtures/inventree-1.5.0-match-filters.json`: manufacturer Parts by `MPN` (and `manufacturer` for an operator's confirmed company), supplier Parts by `SKU` (and `supplier`), Part search by text, stock by `tags__name` for the canonical `nsn:` tag and by `part` with `batch`, Part parameters and attachments by `model_type=part` and `model_id`, and category mappings by `category`. `/api/part/category/parameters/` takes `category` in InvenTree's view code, not its declared schema, and returns every mapping for an unknown category, so Match keeps only the category's and its ancestors', walking parents with `get_category` (at most 16 levels).
- **Keys.** An MPN or type with a manufacturer, an NSN, an IPN or a SKU is strong; an MPN alone is weak and isn't searched remotely; a batch code only narrows a candidate Part's stock. Examine's keys are its candidates' MPNs (with the candidate's or the lot's maker), types with a maker, a visible NSN, and its match notes' keys (`mpn`, `nsn`, `ipn`, `sku`, `batch_code`).
- **Normalisation.** Part numbers, IPNs and SKUs compare with Unicode NFKC, upper case and whitespace removed, keeping punctuation (`1N4148W-7-F` and `1N4148W7F` can be different parts). Company names compare by NFKC case-folded words with trailing legal or trade suffixes removed (Inc, Corp, Ltd, GmbH, Semiconductor, Electronics and similar), equal or one starting the other from three characters, so "Yageo Corporation" agrees with "Yageo". An operator's confirmed company is compared by its PK.
- **Verdicts.** Exact: a strong key and the manufacturer (or supplier) agree, or an NSN stock tag or IPN matches. Possible: an MPN whose manufacturer differs, or a Part named by the MPN with no manufacturer Part. Duplicate: an approved original contribution, or a candidate Part's stock with the lot's batch code. At most five candidates, exact ones first, and five stock items each.
- **Sufficiency.** A Part lacks a datasheet when none of its attachments' comment, file or link says "datasheet"; key parameters are its category's and ancestors' mappings with no non-empty value row; a manufacturer Part when it has none; a supplier Part only when the batch names a supplier. Unreadable or over-bound mappings report the key parameters unknown, never missing.

### Decisions the plan left open

- **Search budget.** A search's reads share a 30-second budget, each read at most 5 seconds; any failed InvenTree read settles the search as unavailable ("couldn't search"), holding both stages until Check again. Each key's read is paged in pages of 100 up to 500 matches; a key matching more is too vague to decide on and settles the search as unavailable rather than as no match.
- **Operator identity.** An operator-added lot (no evidence observations, not formed by Examine) enters Match from its draft Part's create spec: the manufacturer's MPN with the chosen company, and the supplier's SKU with the chosen company. Capture has no way to confirm an MPN without a manufacturer, so a spec with neither gives the Part's name as a weak key, and Match asks the operator (`unresolved`) rather than researching. The identity's revision advances each time those keys change; a Capture edit that leaves them as they were requests nothing. A lot whose Part the operator set to an existing InvenTree Part has no operator identity yet (open item below).
- **Identify mode isn't here yet.** Until PR-D, an Examine lot with no strong key is treated as clear after its import reference lookup, so Research and Images run in full mode as they did before Match.
- **Equivalent results.** Two results are equivalent when they cover the same Parts with the same stock, image and fillable gaps (datasheet, key parameters, Part image), the same competing lots and the same contribution hit with the same stock status when the operator may see it (`coveredOf`). An open question is kept only while each candidate's verdict, matched keys and gaps still hold (`questionCoveredOf`); candidates the contract refuses (a stock quantity past six decimals, say) make the search unavailable rather than a stored question; a change to what a Part lacks changes the options and modes, so it asks again. An equivalent result keeps a decision and its outcome revision, and keeps an open question (it stays answerable once the newer search settles). A question is pinned to the search generation it was asked from and to being the lot's open question.
- **Options.** A candidates question offers add stock (and fill what's missing when a datasheet, key parameter or Part image is missing) for at most its first two Part candidates, as a choice step holds six options; then new Part, already imported and Something else. A contribution question offers already imported and keeping the lot held. An unresolved or target-lost question offers new Part, already imported and Something else. Something else and keeping it held record no decision; the lot stays held until Check again asks again.
- **Decide again.** The canvas's "Change" link reopens a decided lot's question from its latest settled search (`POST …/match/lots/:lotId/question`), so a decision can be changed; it is refused while a search is pending or a question is open.
- **Already imported** is recorded on the Match decision for every question kind and skips both stages; nothing is written to Capture.
- **Answers while a search is pending, or after one that couldn't read InvenTree,** are refused as `match_waiting` (409), which the form shows as retryable; a replaced, closed or retired lot's question is `stale_question`.
- **A lot's own target stays asked about.** A question opened after add stock or fill what's missing leaves that decision recorded though not in force, so every clear search until the operator answers keeps asking `target_lost`. An operator's lot whose keys turn weak is asked `unresolved` again even after a clear search, and a clear verdict on a changed operator identity is recorded as a new outcome, so work sealed for the old keys waits.
- **A new identity renews the outcome.** When the lot's identity changes (an operator's confirmed keys, or Examine's republished identity) and the search leaves the outcome standing, the outcome is recorded again at a new revision, so work sealed for the old identity waits and is queued afresh; an operator identity has no proposal pin to tell the two apart otherwise.
- **Held stages hold no queue place.** A lot stage Match holds isn't counted ahead of other sessions waiting for a slot, as Inventory waiting at its gate isn't, and the wake sweep's scan of queued sessions passes over it (`match/held.ts`).
- **Answers wait for a current identity.** A question asked of an Examine identity since made stale (its lot regrouped, say) is answered only after the next identity's search, as `match_waiting`.
- **Bounds.** Single detail reads share the search's 30-second budget; a spelling that upper-casing lengthens past the filter's 100 code points isn't asked; other lots are compared up to 10,000, beyond which the search is unavailable rather than clear.
- **Part number spellings.** InvenTree's MPN filter is exact, so Match asks for each spelling it treats as the same: as given, without whitespace, and upper case without whitespace. A page that brings no rows while the count says more remain makes the search unavailable.
- **The Match read lists every open question** (one per lot at most) before filling the rest of its 200 with history.
- **The sweep isolates failures.** A request that fails to settle waits out a doubling backoff (`attempts`, `retry_after`, capped at five minutes) before it is tried again, so it can't hold up the requests behind it; an archived batch's settlement tells no session.
- **Sealed Capture binding (Mitch's decision, 2026-11-27).** Review rounds 5–7 kept finding Capture paths (the edit route, Review moves, answers) that changed what a lot is bound to without Match noticing, each fixed by a per-path hook. Instead, Match records the lot's Capture binding (`processing_match_binding`: its Part subject, the InvenTree Part it selects, and for an operator lot a digest of its draft's name, MPN and maker, SKU and supplier) with each search request and each decision that binds the lot, and every `/7` attempt seals it in its `match` input. The claim, Start, replacement and Start-fresh gate refuses (`binding_changed`, surfaced as `match_waiting`) while Capture differs from Match's binding or from the attempt's sealed one; the slot queue scan passes over the same attempts, and over any sealed under another outcome revision. The Match sweep requests a search for each lot whose binding has drifted, whatever path moved it; the round-5 and round-6 hooks are gone. A settled search requeues every stage whose current work was sealed under another binding. The binding also says whether the lot is the operator's (no active evidence), so an operator lot that gains evidence waits for Examine's identity instead of running on its old decision. Examine's lots seal their Part subject and Part only; their pinned proposal covers their identifiers. The Match read shows a drifted lot as searching, with both stages waiting, before the sweep reaches it. Binding fields are compared raw, so a whitespace-only draft edit costs one extra search.
- **An answer waits for a changed binding:** a question asked before Capture rebound the lot refuses answers (`match_waiting`) until the sweep's search settles; the answer's own rebinding is adopted as Match's binding.
- **New Part on a lot with no Part** gives it a draft of its own, as from an existing Part.
- **Start counts the whole request against the job limit** before queueing anything.
- **Restarting work sealed without Match:** on a `/7` batch, Start fresh and replacement refuse a Research or Images attempt whose input has no Match outcome sealed (an earlier input's, or a `/7` one queued before Match had an outcome), so it goes through Match first.
- **Keys are never dropped:** the key bound (`MAX_MATCH_KEYS`, 40) holds every strong key a valid Examine identity can carry, and key text runs to 256 characters, as identity text does. A key longer than InvenTree's 100-character filter makes the search unavailable rather than skipped.
- **`/7` work without a Match outcome** (queued before Match, with or without its `match` field) never starts: the claim gate takes the input version, and the slot and wake scans check the manifest's `schema_version`. Check again searches the lot and queues its stages afresh. The Match step gives a lot Match hasn't searched a Search action, and its Check InvenTree again covers every live lot; a whole-batch check skips lots with nothing to search with yet (no identity, or never searched with no identifiers), so one such lot no longer refuses the rest, and refuses only when nothing could be searched.
- **MPNs are found in any case:** besides the exact MPN filter, Match reads InvenTree's manufacturer-Part search (case-insensitive) with the compact MPN and keeps the rows whose MPN compares equal; a search matching more than 500 rows makes the result unavailable.
- **Every strong key of an Examine candidate is searched:** an MPN and a type with its maker both.
- **The candidate cap counts live Parts:** Parts gone since they were listed don't use up the five places.
- **A Part its detail read can't find** is dropped from the candidates, never offered from the list record.
- **A decision is recorded under the latest settled search,** whose identity its queued work is sealed with, so an equivalent recheck afterwards keeps it.
- **Batch answers** are checked on the server too: only `add_stock_1`, on questions about one exact Part candidate.
- **A clear outcome binds too:** it leaves the lot on a draft, so a lot bound to an existing Part with no decision for it is asked about.
- **MPN reads aren't filtered by maker:** a confirmed maker classifies each result (agreeing makes it exact, another maker possible); it doesn't hide another maker's Parts.
- **A category ancestry deeper than 16, or one that loops,** leaves the Part's parameters unknown rather than reported complete.
- **A Part's gaps are listed in full:** up to the category's 100 mappings plus the four other gaps.
- **The batch form** takes only lots whose one candidate is an exact Part, so adding stock to each never chooses between candidates.
- **Notices.** A changed outcome tells the lot's Research and Images lineages, if any, with a `revision/2` `match` change from Match (not for a lot's first outcome, which replaces none, not a stage the new outcome skips, and not work already sealed under the new outcome); a stage the outcome in force skips counts as held in queue scans; a decision's relink tells no session as a Part-link correction, since it changes the lot's target, not what the item is.
- **Brief.** The brief's Match section holds the lot's Match state (every lot's for Examine), as the Match read shows it.

### Departures

- **2026-11-27, task 3:** the PG tests were written alongside the implementation rather than failing first.
- **2026-11-27, task 3:** the worktree was installed with `pnpm install --frozen-lockfile --offline` (as in task 2), since the contracts change; the lockfile is unchanged.

### Open items

- **PR-B open items taken here:** a `research/1` or `images/1` now pins its attempt's sealed Match outcome, which the claim, resume, Start and replacement check (`match/gate.ts`); the sealed identity becoming a server-owned dependency of those outputs, and the others marked for PR-C/PR-D, stay with PR-D.
- **Operator-chosen existing Part.** Closed in PR-F (Mitch's decision, 2026-11-30): the choice is an add stock decision; see Task 6, Records and Review.
- **Already imported on a candidates question** skips both stages but leaves the lot in Review; preparation refusing a lot whose target disagrees with its Match outcome is PR-F's.
- **At most two Part candidates get options**, since a choice step holds six; others are shown but can only be reached by Decide again after a narrower search.
- **The batch form** is projected by the frontend from open exact questions, not stored as one question; each answer is checked under its own pin and all apply or none.
- **Earlier-run links** name the run's batch (`batch_id` on a readable hit) so the link opens that batch's Changes › Added.
- **No identify mode yet:** the canvas row "Research identifying · Images waits" isn't shown until PR-D seals identify mode.
- **MPNs with internal whitespace** stored that way in InvenTree aren't found when the lot's MPN has none (the searches send the compact text; should-fix from review round 10).
- **Images proposals after a mode change:** an outcome that changes Images' mode without changing the binding tells the session, but the Images step's currentness read doesn't yet compare a proposal's sealed Match revision and mode (should-fix from review round 10).
- **Competing lots across MPN and type:** another batch's lot whose identity names the same code and maker as a type, where this lot names it as an MPN (or the reverse), isn't quoted as a competing lot (should-fix from review round 11).
- **Competing lots' bindings:** another batch's lot is quoted from its latest request, so one moved to another draft is quoted under its old identifiers until its own drift search runs (should-fix from review round 8; it can ask a needless question, never start stale work).
- **Competing lots' identities** are skipped when stale-marked, but not by the identity-basis backstop (should-fix from review round 4).
- **Cancel after a claim** (should-fix from review round 1): a cancel sent for an unclaimed job after a claim took it is refused as `stale_attempt`; the client reads again and cancels the lot's membership with its attempt.
- **A declined delivery** (should-fix from review round 1): a turn's live steering acknowledges each lineage only through the prefix the provider accepted, but still offers that lineage's later items in the same turn; they are delivered again on the next turn. The VM relay reports only the last accepted item, which matters once `/7` runs on the VM (PR-G2). (Task 14.5, PR-G2a #510, made the relay report each accepted item.)
- **The VM relay's accepted prefix is PR-G2's** (blocker 4 of review round 2, deferred as round 12's send-point check was): `/7` doesn't run on the VM before PR-G2, and the relay reports only the last accepted delivery, so a group turn on the VM would acknowledge too little, never too much. Task 11 makes the relay report each accepted item. (Now task 14.5, delivered by PR-G2a, #510.)
- **Brief page tokens** (should-fix from review round 2): a current-view token of a lot that has left the group still pages that view, since tokens are bound to the attempt; it reads a brief the session already had.
- **Membership batch** (should-fix from review round 2): the memberships' foreign keys don't themselves prove the attempt's and the job's batches agree; only the claim writes memberships, from one batch's jobs.
- **Should-fix from review round 3:** evidence routing picks a lot by sealed versions, so a photo noticed after the claim is fetched as the first lot that may (the lot's own notices still decide what it may cite); a claim reserves its candidates' media one lot at a time, so two claims in different batches sharing blobs can deadlock, which PostgreSQL breaks and the next pass retries.
- **Round 4 fixes:** the first turn selects an active member, identity invalidation follows proposal ownership, a skip waits for media reservation, and running group members can start fresh.
- **The synthetic driver's mode after a crash** (from review round 6): a resumed synthetic turn works in the mode of a `match` item it reads in that turn, else its sealed one, as the one-lot driver has since PR-D; a mode it acknowledged before a crash isn't read back. The fixture has no tool that returns the applied mode; a provider session reads it from its conversation. Requeueing a lot whose earlier copy of an instruction is still pending can give its next conversation a second copy (should-fix from review round 6).
- **Claimed one-lot sessions follow the group failure rule:** every claim is a group (Mitch's decision, 2026-12-01), so a claim's one-lot session is requeued once through `settleFailedGroup` like any group. Only a lot sealed outside a group (`ungrouped`, the tests' `requeueLot` fixture) keeps today's rule and stays Failed.
- **Not covered by tests here:** the wake sweep's 50-row limit with 50 held sessions ahead (its Match filter is tested with held sessions ahead of runnable ones); New Part rolled back at the job limit is tested by sealing an attempt under an outcome no longer in force rather than by filling a batch to 100 jobs, and the Start limit by filling a batch with placeholder jobs; and more than 200 questions; the pinned API's over-bound category (only the fake's), a stock read status for an effects-plan (`executor_supported_effect`) hit, cross-actor and rotated-context hits beyond the generic line, and the Review view of two lots sharing an existing Part (the PG test checks the shared subject only).

## Task 4 (PR-D): identify mode and identity amendments

### Decisions the plan left open

- **Identify is an outcome of its own.** An Examine lot with no strong key whose contribution lookup found nothing gets a Match outcome with basis `identify`: Research in `identify` mode and Images `waiting` (`MatchOutcome` is now a union, so identify pairs only with those modes, and a clear verdict or decision never sets them). The lot's state is `identifying`. Recording it as an outcome lets the existing sealing, gate, queue scans and notices carry identify mode unchanged; it is not a settled interactive outcome for pass 3 (PR-F checks the basis).
- **What ends identification.** A search on the amended keys that finds nothing is a clear verdict (full and full); candidates or a contribution hit ask as usual. An amendment that leaves nothing strong to search with, or one marked unresolved, asks `unresolved` with no search. Check again with the same weak identity keeps identify mode.
- **The identity revision** is a column on `processing_match` (`identity_revision`, migration `0051`). `requestSearch` advances it whenever what the lot is changes (Examine's base, the operator's identifiers or an applied amendment) and keeps it for a repeat search or a match note, which adds keys without changing what the lot is. `MatchIdentity` names the applied amendments and noted proposals in order; successors pin Examine's identity and the amendments (`pinsOf`), so the brief's identity entries carry them.
- **Pending work.** `processing_identity_work` records each amendment, and each full-mode `research/1` whose match notes carry keys, under the lot's Match lock in the publication transaction on the runner connection; `processing_identity_work_settlement` records how the writer loop settled it (`merged`, `question`, `superseded`, `ignored`). The runner may only lock the Match row (`UPDATE(updated_at)`) and insert the work. While any work is pending, the lot's stages wait at the gate and in queue scans, and `propose` refuses another piece for the lot as `stale`, naming the pending proposal.
- **Base revision.** A session's amendment is accepted against the revision it last knew: its sealed `identity_revision` (now sealed with each `/7` lot attempt), the one its last acknowledged `match` item named, or one its own merged amendment made. A later amendment of the same session therefore builds on its earlier ones; any other change makes it `stale` at publication, or `superseded` at the writer when it lands between the two (the proposal is marked stale and the session is told the current revision in an `identity` change).
- **Replacing amendments.** An amendment replaces the identity when its MPN refines none the identity already has (equal, or one a prefix of the other after Match's part-number normalisation) or its manufacturer disagrees with the identity's (Match's company comparison). It isn't merged; it opens a `conflict` question offering the unresolved options (new Part, already imported, Something else), its notes quoting both part numbers. The spec says the conflict "is settled by a question" without naming the options; open item below.
- **Questions without a search.** An amendment's question takes a new search generation that is settled at once with no reads (a `local_only` result), so a search still in flight is discarded when it arrives and Check again waits for the answer, as the design requires; the question is pinned to that generation like any other.
- **Labels.** A merged refinement relabels an agent-made, unedited lot as `<MPN> <maker in lower case without legal suffixes> (<up to two aliases>)`, such as "1N4148W-7-F diodes (TK-1N4148)", as a capture revision attributed to the Research session (`recordLotLabel`). An edited lot keeps its label; the identified label is kept on the work's settlement as a suggestion. Draft Part values are never written: the merged identity's fields with their sources are in the Match read (`merged`) and reach Review as proposed values in PR-F.
- **`match` items.** The design's `match` inbox item is a `revision/2` whose `match` change carries the search generation, outcome revision, identity revision and mode, rather than a new inbox kind, so history, activity and delivery read it unchanged. When an outcome changes for a lot whose Research or Images session has already run, under the same binding and its own identity with at most its own amendments added, the session gets that item instead of a new attempt, once per generation, outcome and identity (so Check again settling unchanged reissues it for the settled generation). It applies in the commit that acknowledges it (`acknowledgeSessionInbox`, both `read_inbox` and a settled turn's accepted items) only while all three still hold, no question is open and no work is pending; otherwise it is recorded in `processing_attempt_mode` as obsolete and changes nothing. A pending current item ends the session's wait at the claim and in queue scans. A settlement that acknowledged a mode the session hasn't published in queues the session once more (the continuation). The plain outcome notice is no longer sent to a lineage given a `match` item.
- **A lot given a draft.** New Part gives a lot with no Part a draft of its own, which changes its Capture binding; a `match` item may still apply then (`bindingContinues`: no Part before, no InvenTree Part after), and the applied mode records the new binding, so the same session carries on.
- **Held lots publish nothing.** A `/7` Research or Images session's `research/1` or `images/1` is refused as `stale` while Match holds its lot (a question, a pending search or amendment, or a stage the outcome skips or holds; work under an earlier outcome isn't refused here), so a late candidate stops work on the lot. An amendment may still land while a search is in flight (it replaces it) but not while the operator is asked.
- **After review round 1.** A conflict question stands through any search, Check again included (`keep_question`), until answered. The writer checks the work itself is still current (a note it cites replaced since publication supersedes it), and the gate holds a lot whose merged amendments have gone stale. The relabel's capture event is written last in the writer's transaction, after the identity notices take their job locks. An amendment past the 15 a lot's pins can hold is refused at publication (`capacity_reached`). Research's house or distributor number aliases are searched as SKUs, and the merged MPN is searched with the merged maker, so a maker-only amendment makes Examine's weak MPN strong. Pins are compared as sets, since an input sorts them. A session that acknowledged its mode and was interrupted before its turn settled is woken for its continuation with nothing left in its inbox.
- **After review round 2.** The writer supersedes work published before Capture rebound the lot (its binding no longer Match's). A conflict question is kept only while the identity it asked about is still the lot's; a new identity from Examine or the operator is searched afresh. Check again refuses a lot with an open conflict (`match_waiting`), and a batch check skips it. Start fresh and replacement seal the lot's merged identity (Examine's and the amendments merged since) with its identity revision, so a new conversation's brief carries the amendments. A cross-reference or alternate marking in Research's match notes is searched as a part number with the lot's maker (Examine's notes are unchanged). A claim woken for a continuation runs its turn even when every pending item was withdrawn.
- **After review round 3.** Identity work keeps the Capture binding it was published under, and the writer supersedes it when that or Match's binding differs from Capture (a drift search can't make old work current). Every question an amendment opened, unresolved as well as conflict, stands through searches while its identity is the lot's, and Check again refuses it. The gate and match answers check every Research proposal in the identity (amendments and noted proposals), so a candidate found through a note whose sources went stale can't be answered or started from. Search keys keep every strong key ahead of weak ones within the 40-key bound, and a publication that would take the lot past 40 strong keys is refused (`capacity_reached`). A decision that skips Research supersedes a Research session that has already run, its amendments kept. A continuation is consumed when its turn starts, not when the turn that acknowledged the mode settles. The writer locks the lot row with the Capture heads before any notice takes a job lock.
- **After review round 4.** A question an amendment opens is told apart by its generation's request (`amendment_question`), so a real pass-2 search's candidates question is replaced by a later search as usual. Such a question records the amendment that opened it (on the work's settlement); once that amendment is stale the question can't be answered and Check again may search afresh. The no-Part-to-draft binding exception holds only under a New Part decision; any other relink starts the stage afresh. A maker named on Examine's candidate counts as the identity's, so an amendment naming another maker opens a conflict. The 40-key budget counts an operator lot's own keys. A continuation is consumed when the provider starts the turn, so a turn put back before it starts keeps it owed.
- **After review round 5.** Start seals the lot's identity revision too, and identity work is refused unless the session knows the lot's current identity revision and works under its current Capture binding. Each `/7` `research/1` and `images/1` keeps the outcome and identity revision it was published under (`processing_proposal_match`); reads show it stale once either moves on, so an Images crop from before a decision that changed its mode isn't offered as current. A Research cross-reference takes the maker from Examine's candidate when Examine named no top-level maker. A `match` item's acknowledgement checks the binding the attempt works under now, as queueing and the claim do.
- **After review round 6.** A new Examine identity with no strong key is identified afresh even when an earlier identity had cleared. An amendment's question keeps the Capture binding it was asked under; once Capture binds the lot otherwise it can't be answered, and a search (the drift sweep's or Check again) replaces it. Identity work that relies, directly or through other proposals, on a `research/1` or `images/1` published under an outcome or identity the lot has moved on from is refused at publication and superseded at the writer. The continuation wake scan looks only at each lineage's current, unended attempt.
- **Mitch's decisions (2026-11-30), after review round 7.** Rounds 1–7 kept finding new routes where an outcome decided for an earlier identity, or keys derived one way in one place and another way elsewhere, reached a started successor while the identity-basis and binding gates passed. Mitch chose a structural fix over further per-path guards:
  1. **Outcome pinning.** Each search request records a digest of its identity core's keys (match notes' keys left out), and each outcome the identity revision and key digest it was decided for (migration `0051`). The claim gate, the slot and wake scans, Start, replacement and answers treat an outcome as in force only while both match the lot's current identity revision and its latest settled search's key digest; otherwise the lot waits for a fresh search. Outcomes recorded before `0051` have neither and are never in force.
  2. **No carry-forward.** Settlement treats an outcome decided for another identity as absent and runs the whole decision table; the `renew` step and its per-case exceptions are gone. A decision carries forward only within the same identity revision. A match note changes keys but not the core, so it keeps the revision and the outcome, and the outputs published under it stay current.
  3. **One key derivation.** `aliasKey` maps every identifier kind to its key for Examine's notes, Research's amendment aliases and notes alike, and `searchKeysOf` builds the keys and core keys for every search request. A house or distributor number is a SKU key marked `house_number`: searched alongside a strong key, never strong alone, so a house-numbered reel is still identified first.
  4. **Operator-confirmed identifiers stand.** An amendment whose MPN differs from the operator's confirmed one (even a more specific one) or whose maker differs opens a conflict question instead of merging.
  The spec delta adds "Outcomes are pinned to their identity", "No outcome carries across identities", "One key derivation" and "Operator-confirmed identifiers stand". From review round 8 a currentness finding blocks only when stale state gets past the outcome pin into a started successor, Review or approval.
- **After review round 8.** A question is kept only for the identity core and key set it was asked for (`questionPinned`); under others it is asked anew, and an answer from the old one is `stale_question`, so a decision is never stamped with a newer identity's pin. A Research or Images session whose lot Capture rebound, or whose outcome no longer matches the lot's identity, publishes nothing, and a `research/1` or `images/1` also records the binding it was published under and reads stale once Capture binds the lot otherwise. Examine's first search uses the same key builder as every later one, a strong key wins over a weak one with the same value, and an amendment is checked against the operator's confirmed identifiers as confirmed, whatever earlier amendments merged.
- **After review round 9.** An amendment is checked against the MPN and maker the operator confirmed on the lot's draft Part whatever the identity's origin, so Examine's lots are protected too. Publication refuses reliance on a proposal published under a Match outcome, identity or binding its lot has moved on from, and reads show stale every proposal relying on one, at any depth (`movedOnMatch`).
- **After review round 10.** The operator-confirmed check runs before any other, so even an unresolved amendment naming another MPN opens a conflict rather than entering the identity. An amendment can't rely on the lot's own `research/1` or `images/1` (merging it would move the identity those were published under), and the gate holds a lot whose merged amendments rest on an output from an earlier outcome. The merged MPN and maker are paired into a key only when an amendment supplied one of them, so two of Examine's candidates are never combined into a strong key neither had.
- **After review round 11.** An amendment naming another part opens a conflict whether or not it is marked unresolved, and its question quotes the operator's confirmed identifiers as the identity so far. Just before a claimed Research or Images turn is sent, the runner checks Match again; a question or identity change since the claim puts the turn back unsent, as a turn with no free connection is. A continuation is consumed only when a turn that started owing it settles having run, not when the provider reports the start (Codex reports it before sending `turn/start`), so a worker lost in between leaves it owed; a mode applied during that turn stays owed.
- **Mitch's decisions (2026-11-30), after review round 12.**
  1. **Research note keys expire** when the lot's identity revision or Capture binding changes: `requestSearch` drops the notes from a new identity or binding and searches its core keys alone. The gate and answers take only notes published under the lot's identity revision now (and, at the gate, a binding the outcome's work carries on under), so a decision or answer never rests on a note from another identity. This partly reverses decision 2: a note-only change still keeps the revision and the outcome, but a note no longer survives into a new identity.
  2. **Identity notices are keyed by the work's proposal**, so two amendments superseded at the same revisions each tell their session (should-fix from round 12).
  3. **The shared-VM send point is deferred to PR-G2** (blocker 2 of round 12): a turn can pass the runner's pre-send Match check, then wait in the paired VM's startup queue while a question opens. `/7` doesn't run on the VM before PR-G2, so task 11 re-checks Match holds at the real send point, serialised against Match changes (task 11.4; now task 14.4, delivered by PR-G2a, #510).
  The fix stayed contained (key expiry and the answer and gate checks), so PR-D is published without another review round.
- **The synthetic driver** resolves identify mode from a delivered note scripting `MPN=`, `MAKER=` (underscores for spaces) and `ALIAS=` (a house number); without an MPN it publishes an unresolved amendment, as before. It acknowledges a `match` item before publishing in its mode.
- **Tests that start after Examine.** Most earlier `/7` tests expect Examine's weak-key lots to clear at once. `formedBatch` now settles the lead's searches as remote searches that found nothing (`settleClear`), so those lots clear at once as before, unless a test asks for `identify: true`.

### Departures

- **2026-11-30, task 4:** the PG tests were written alongside the implementation rather than failing first, as in tasks 2 and 3; the rule tests in `match-rules.test.ts` changed the PR-C expectation that a weak-key Examine lot clears.
- **2026-11-30, task 4:** of task 4's listed tests, these aren't covered by a test of their own: a restart between the runner commit and the writer through an actual process restart (the PG test runs the writer pass later on a fresh transaction instead), the house-numbered reel as a process-tier flow, two decisions on the same identity through an actual Change while the first item is pending (the PG test reopens and answers again, which covers the same obsolete-item path), and a late candidate while an Images session is mid-turn (the PG test holds a queued Images attempt at its claim).
- **2026-11-30, task 4:** the worktree was installed with `pnpm install --frozen-lockfile --offline` because contracts changed; the lockfile is unchanged.
- **2026-11-30, task 4:** the Match step shows an identifying lot ("Identifying", "Research identifying · Images waits"), the PR-C open item for that row.

### Open items

- **Approval and preparation while an amendment is pending** aren't refused yet: that gate, and pass 3's checks of the identity and outcome revisions, are PR-F's (task 6 lists the test).
- **A conflict question's options** are the unresolved ones; offering "use Research's identity" or "keep Examine's" would need a product decision.
- **Label suggestions** for edited lots are kept on the work's settlement but not shown anywhere yet; Review's proposed values (PR-F) are where they would appear.
- **A held lot's chat** moves an idle session to `queued`, as PR-C's wake already did; the claim then holds it without a slot until the lot's `match` item ends the wait, so it isn't run, but its state reads queued rather than waiting.
- **A `match` item isn't sent when the lot's media can't be reserved** at settlement (queueing is skipped then); the plain notice goes instead, and the session waits for Start.
- **Examine isn't told** of an unresolved or replacing amendment, only of merged fields.
- **Per-lot cursors, `match_hold` and group release** are task 9's; this PR's items use the lineage cursor of one-lot sessions.
- **Identity notices carry field names, not values** (should-fix from review round 3): the `identity` change names the fields an amendment changed and the identity revisions, and the brief revision is the capture revision before any relabel; the values are in the Match read and the brief's identity entries.
- **Queue scans don't check Research proposals' currentness** (should-fix from review round 4): a session whose lot's amendment or noted proposal went stale is held at its claim but still counted in the wake and slot scans' bounded lists.
- **A stale unresolved amendment stays in the identity** (should-fix from review round 5): Check again keeps it merged, so the new question still can't be answered until Examine or the operator gives a new identity; no stale successor starts.
- **Attempts sealed before migration `0051`** have no identity revision, so their first amendment is refused until a new attempt is sealed (should-fix from review round 6); no configuration wrote `/7` before PR-G2, so only test data has them. (After the 2026-12-11 split, the first configured `/7` write is task 11's, PR-G2c.)
- **An invalidated unresolved question can be kept** (should-fix from review round 7): after a rebind with the same identifiers, a drift search covering the same empty result keeps the amendment's unresolved question through the generic question reuse, so answers stay refused (`match_waiting`) until Examine or the operator gives a new identity.
- **Searches requested before migration `0051`** have no key digest, so an outcome settled from one is never in force; the lot waits until Check again or an identity change requests a search (should-fix from review round 8). No configuration wrote `/7` before PR-G2. (After the 2026-12-11 split, the first configured `/7` write is task 11's, PR-G2c.)
- **A match note after Fill what's missing can drop the operator's keys** (should-fix from review round 9): once a decision binds an operator lot to an existing Part, the writer re-derives the operator's keys from the draft, which it no longer has, so a later note search can lose the lot's strong key and ask `target_lost`.
- **Check again on a bound operator lot treats note keys as the operator's** (should-fix from review round 10): once a decision binds an operator lot to an existing Part, Check again takes the previous request's full keys as the operator's, so a note's keys enter the core digest and the decision is asked again.
- **Obsolete `match` items are delivered as sent** (should-fix from review round 2): an item a newer search or decision overtook still names its mode when read; acknowledging it applies nothing and the claim gate holds the session, but the item isn't marked obsolete for the agent.
- PR-B and PR-C open items not taken here stay open as recorded above.

## Task 6 (PR-F): outputs into records and approval, and validation before approval

### Execution

- **Three new kinds.** `/3` adds `part_image`, `datasheet_fill` and `parameter_fill` (create or update chosen by `expected`), each with its own fixed transport send (`sendPartImage`, `sendDatasheet`, `sendParameterFill`); `sendSupported` refuses them. The Part image and parameter update are `PATCH`es, the transport's first; core HTTP still sends exactly one request.
- **The mutation is the journal's `create` request.** An update is journalled as the effect's one `create` intent, so the existing certainty, witness, no-replay and recovery rules apply unchanged. It answers 200 rather than 201, and is attributed to the record it was sent to even when its response is lost, so `verify_effect` can settle it by reading that record.
- **Conflicts are their own rows.** A refused write is recorded in `executor_supported_conflict` (migration `0053`), bound to the re-read that found the field filled; the effect stays `none`, offers no recovery (resume is refused with `effect_conflict_recorded`) and the run settles incomplete. Stock and other effects still run.
- **Re-reads.** A Part image re-reads `get_part`; a missing `image` field is unavailable, not empty. Fills read `get_part`, then up to ten pages of `list_part_attachments` or `list_part_parameters`. A datasheet counts as present when any attachment comment starts with "Datasheet" (case-insensitive), as the importer's own check does, which is broader than the spec's exact comment; it only refuses more. An update whose expected row is gone, or now has another template, is `parameter_missing`. After review, the re-read is one page through Match's strict scoped decoder. A row on it proves presence; absence needs that one response to hold every row its count states. Offset pages can shift between requests (a delete plus an add keeps the count), so a Part with more than 100 attachments or parameter rows can't have a fill proved and the run stops, unavailable, with nothing sent. The pinned API has no exact scoped lookup the transport offers for this.
- **Confirmations.** A Part image is confirmed only when the image its Part names, downloaded from same-origin `/media/part_images/`, has the approved version's bytes and hash (the coordinator's decision after phase 1, replacing confirmation by a 200 naming the Part); other bytes leave it unknown and it is never resent. A datasheet is confirmed only by the existing Part attachment verification (metadata plus downloaded bytes, comment "Datasheet").
- **Datasheet presence (a decision the spec left open).** The spec first counted an attachment commented "Datasheet"; Match, preparation and the executor count any comment starting "Datasheet", case-insensitively, as the importer's own check does (it writes "Datasheet extract" and "Datasheet (full document)"). After review round 6 the spec delta states this rule. It can only refuse a fill, never add a second datasheet; an unrelated comment such as "Datasheet request email" also blocks one, which the operator resolves in InvenTree.
- **Limits.** `/3` allows up to eight stock attachments per stock line, each a distinct version (80 per plan); the 64-version evidence cap and byte limits are unchanged. `ManualPreview.attachments` and `ManualRun.attachments` now allow 80. `ManualActivity` carries no attachments.
- **Seam for Preparation.** `buildStageEffectsPlan(input: StageEffectsPlanInput)` in `execution/effects/stage-effects-plan.ts` takes everything but the derived fields and returns `{ plan, bytes, digest }`, validated by `decodeEffectsPlan`. `review/effects-plan.ts`'s `supportedPlan` now emits `/3` bytes (with empty Part images and fills) on a `/3` deployment, and `recordCreationCapable` lets record drafts prepare on `/2` or `/3`; building Part images and fills from `/7` lots stays with Preparation.
- **Model-scoped rows (review round 4).** Match's decoder now keeps `model_type` and refuses a Part-scoped row naming another model (`part.part` for parameters, `part` for attachments, the pinned API's names), so another model's row can't pass a fill's re-read. The owned fake lists seeded parameter rows as `part.part`.
- **Parameter rows bound to their destination (review round 3).** An update refuses when any row for its template is populated (`parameter_filled`) or a second row exists for it (`parameter_present`), and its expected row duplicated or on another template is `parameter_missing`. The confirmation of a create or update and the `verify_effect` read both require the row's Part (`model_type` `part.part`, the pinned API's content-type name, and `model_id`), template and value; an update's response must also name its row.
- **Manual inspection.** A `/3` effect left unknown with no attributed record reads `manual_inspection: true` in the run (`review/supported-effect-result.ts`); earlier kinds keep their projection.

### Preparation and approval

- **Where the gate sits.** Preparation's first locked step takes each selected `/7` lot's Match row (lot order, after the capture and source locks) and blocks the lot without searching when it has no Match row, an open question, a pending search, pending identity work, a changed binding, or no outcome in force for its identity revision and key digest (`identify` and `held` count as none). The lot's executable target is compared with the outcome in the same step: already imported is never prepared, add stock and fill what's missing need the lot's existing Part to be the decided one, and New Part or a clear verdict need a draft (`match_target_disagrees`). Nothing in it writes Match state. The pipeline version is `batchInputVersion`, the rule Start uses; a deployment whose manual API has no Processing profile has no gate.
- **Pass 3 reuses Match's search.** `remoteCandidates` (split out of `matchSearch`) reruns the search with the latest settled request's keys, through a reader that journals every call (`journalledReader` in `review/match-gate.ts`): list reads, the category and Part detail reads, and the stock-by-PK status read. Its import reference check runs after the remote reads, the local check closest to publication, and is recorded as the validation's local result. Reads share preparation's 30-second deadline with the Part and location reads; a read the deadline cuts short is retained as unavailable with reason `budget`.
- **The journal.** Migration `0052` adds `manual_list_read_intent` (per command, lot and sequence; `bench-preparation-list-read/1` bytes naming the read kind, its named filters and its page, or `null` for a detail read) and `manual_list_read_result` (`found`, `empty` or `unavailable`, with a receipt of the count and row PKs), beside `0004`'s model and PK journal, which `retainedPreparation` still checks exactly. `manual_match_validation` records, per command and lot, the kind (`search` or `no_searchable_key`), the result, the generation, identity revision, outcome revision and key digest it was built from, the local contribution-history result and the findings. All three are immutable.
- **What counts as covered.** A clear verdict covers no candidate. A decision covers the Parts in its covered text and their stock PKs, with the quantities from the search it was decided on when that result is retained; a new stock PK, or a covered one whose quantity changed, on any covered Part is a finding ("materially changed" is read as a quantity change, since the stock read is already filtered by batch code). An add-stock or fill target no longer found is the identity no longer fitting. Competing lots in other batches aren't findings: the spec's list names candidate Parts and stock only.
- **Without a strong key** only a New Part decision is validated (`no_searchable_key`); any other outcome without one is `match_validation_unsearchable`.
- **Publication** re-takes each lot's Match lock and refuses (`match_changed`) when anything pinned moved during the reads, then records the validation whatever the response.
- **Approval** checks, after the replay branch and before anything else, under the lot's Match lock: a recorded `passed` validation for this preparation's command (`match_validation_required` otherwise, which covers a `/6` or pre-activation preparation), then an open question, pending identity work, a newer search generation (pending, settled, or an equivalent Check again), and the identity and outcome revisions, in that order.
- **Run redaction** (`review/run-access.ts`): an issue names a run only when its executor approval has the operator's actor and current target context, as the run read requires. `historyIssues` (now taking the config), pass 3's `match_contribution_approved` and the Changes workspace projection all go through it; an unreadable hit's message gives no stock status.
- **`/3` plans from `/7` lots** (`review/stage-plan.ts`, phase 2). Pass 3 records with each lot's validation what the plan does with it (`stage` in the findings bytes: New Part for a clear verdict or New Part decision, else add stock or fill, and pass 3's read of the target's image and datasheet), so approval rebuilds the same plan without reading InvenTree again; `supportedPlan` takes the scope and adds its effects, evidence and stock attachments. PR-C's decision commit already writes the existing Part's observation and relinks the deciding lot to the Part subject for it, so the existing-Part target needed nothing new.
- **Images.** The lot's current `media_image_selection` set is what's confirmed. Each stock image is its own stock attachment (key `stockImageKey(lot, version)`) beside the lot's single attachment selection, which counts towards the eight. A Part image goes to the Part the run creates, or to an existing target pass 3 read as having none (a confirmed Part image on a Part that has one is ignored, and none is asked for); a Part an earlier run created gets none. Lots targeting one Part with different Part images are blocked (`part_image_choice_required`) until they name the same crop: confirming the same image again reuses its derivation, so "choosing" is the operator confirming the same Part image for each lot, or clearing it on all but one. A selected crop whose derivation failed blocks the lot (`image_derivation_failed`); one still decoding is `image_not_ready`. Crops and their originals count towards the 64-version cap with the lots' manifests.
- **Datasheet and parameter fills** (the coordinator's reading, 2026-11-30). A confirmed datasheet is the PDF selected as the Part attachment of the fill lot's Part subject: it becomes the lot's `datasheet_fill` (left out of the plan's ordinary Part attachments) when pass 3 read the target as lacking a datasheet, and blocks (`datasheet_present`) when it has one. A current `research/1` naming a datasheet with no PDF selected blocks the fill (`datasheet_file_required`). Key-parameter fills come from the Records slice's `confirmedFills` (`records/fills.ts`), adapted by `recordsConfirmedFills` in `review/stage-plan.ts` and passed as `MatchGateDeps.confirmedFills` by `registerManual`; a confirmed value fills only a template pass 3 read as missing, and pass 3 reads the target's parameter rows (journalled, at most ten pages) so a fill creates a value or fills the empty row. Lots filling one Part field are coalesced when equal and blocked (`parameter_choice_required`) when different; a datasheet is one selection on the shared Part subject, so it coalesces by construction.
- **Older deployments.** On `owned-fake-effects/1` or `/2`, a `/7` lot whose plan would carry a Part image, a gaps fill or stock images is blocked by name (`part_image_unavailable`, `gaps_fill_unavailable`, `stock_images_unavailable`). A retained `/6` lot gets no scope and keeps its single attachment.
- **Pass 3 compares the whole result (review round 1).** A question shows at most five Parts with five stock items each; pass 3 (`remoteCandidates` with scope `validation`) keeps every Part and stock item the search's bounded reads return (at most 500 rows per read, within the 30-second budget), so a sixth Part or stock item is a finding. A lot whose search finds more than a question can show therefore can't pass pass 3; see open items.
- **Any unavailable pass-3 read blocks (review round 1).** The journalled reader counts unavailable results; any one, a follow-up read included (the fill Part's parameter rows, a category, a mapping), makes the validation `unavailable`, and a fill whose rows can't be read in full has no plan facts (`stage: null`).
- **Review binds confirmed images and fills (review round 1).** A lot's review facts take its confirmed images in order (role, evidence, crop version and recipe digest) and its current confirmed fill values as `stageInputs` under `manual-lot-review/3`. A lot with neither keeps its `/1` or `/2` bytes, so retained reviews still verify; changing a lot's images or fills needs only that lot reviewed again.
- **A stale identity blocks pass 3 (review round 2).** Match's pins don't cover the evidence an Examine identity rests on: an operator's edit of its observation stales the identity while the Match row still reads as the lot's. `matchIdentityCurrent(client, row)` in `processing/match/validation.ts` applies the claim gate's rule (`pinnedIdentityCurrent` over `identitySources`: Examine's base, amendments and noted proposals) under the Match lock; `validationStanding` (preparation's first step) and `pinnedValidationRefusal` (publication and approval) refuse with `match_identity_stale`. Review can call the same function before showing merged fields as current.
- **Pass 3 reads gaps only for the target (review round 2).** Comparing every Part made a long result slow enough to outlast the API's 10-second request timeout, so pass 3 reads what a Part lacks (attachments, maker and supplier Parts, key parameters) and its stock locations only for the lot's add-stock or fill target; other Parts are read for existence and stock with the batch code, all a finding needs.
- **One Part image per target Part (review round 2).** A lot adding stock to an image-less Part needs a confirmed Part image only when no other selected lot for that Part confirms one, so the operator resolves different Part photos by clearing all but one through `select_images` (a lot can't confirm another lot's photo, `image_source_outside_lot`).
- **Findings are summarised per lot (review round 2).** A lot's pass-3 issues are one per kind (the first uncovered Part named with how many more, a count of uncovered stock items), keeping a blocked response within its 100 issues and 256-character messages; `manual_match_validation` keeps every finding.
- **Confirmed images stay the lot's own (review round 3).** A link edit leaves a lot's image selection as it was, so preparation rechecks `select_images`'s lot-scope rule (`imageSourceInLot` in `media/image-selection-edit.ts`) for every confirmed image and blocks one from a photo no longer the lot's (`image_source_outside_lot`, naming the photo) until the operator confirms its images again. The link change already changes the lot's media digest, so its review is stale too.
- **A spent read budget sends nothing (review round 4).** The journalled reader commits the intent, then refuses a read asked for once the preparation's deadline has passed, retaining it as unavailable with reason `budget`, without sending it. A list read's own timeout is at most the time left; a single-record read takes no timeout of its own and is still raced against what is left.
- **The fill limit is a blocker (review round 4).** `planCapacityIssue` checks `/3`'s 32 gaps fills per preparation (`MAX_GAPS_FILLS`) with the other plan limits and blocks with `gaps_fill_capacity`, asking for fewer lots or confirmed key parameters, instead of failing when the plan is encoded.
- **One datasheet rule (review round 5).** Match's gap check counted any attachment whose comment, file name or link mentioned a datasheet, while the executor counted only a comment starting "Datasheet". Both now use `isDatasheetAttachment` (`src/inventory/datasheet.ts`, with `DATASHEET_COMMENT`): a comment starting "Datasheet", ignoring case and leading space. Pass 3 reads presence through Match's check, so preparation agrees with the executor's re-read.
- **Parameter disagreements are one issue per lot (review round 5).** `parameter_choice_required` names a lot's first disagreeing template and how many more, so many disagreeing parameters stay within a blocked response's 100 issues.
- **Shifting pages make a search unavailable (review round 6).** Match's paged reads (`everyRow`) refuse a page whose total differs from the first page's, or that repeats a row already read: offset pages that moved between requests can hide a row at the same total, so the search, interactive or pass 3, is unavailable rather than clear.
- **One attachment per stock line and version (review round 6).** A crop confirmed as a stock image in Images and also selected as the lot's attachment in Capture is that one attachment (the Capture selection's), counted once towards the eight and uploaded once.
- **Mitch's decisions (2026-12-01): one completeness proof.** `proveCompleteList(pages, scope)` (`src/inventory/complete-list.ts`) proves a list complete only as exactly one response with a stable total, as many rows as that total, unique PKs and, for a Part's attachments or parameters, every row that Part's; anything else is unknown. Match's searches (`everyRow`, now one page: a key matching more than 100 rows is unavailable, never clear), pass 3's parameter rows and the executor's re-read before an expected-empty write all use it. This replaces the multi-page search (500 rows) and the round-6 shifting-page checks.
- **Mitch's decisions (2026-12-01): one resolved target.** `resolvedTarget(effect, parts)` (`src/review/resolved-target.ts`) gives the Part a lot's stock actually goes to (Capture's existing Part, an earlier run's output for its draft through `knownPartBindings`, or a new Part), and `targetAgrees(decided, resolved)` (`contracts/src/match-target.ts`) is the one comparison with the outcome (`decidedTarget` in `match/outcome.ts`). Preparation's gate (`validationStanding`), approval (`requireTargetsAgree`, from the decided target recorded in the stage facts), the plan's stock operations and the Records projection's existing-Part target use them. The spec leaves open whether an explicit New Part against an earlier run's output of the same draft gets a fresh draft or is blocked; it is blocked (`match_target_disagrees`, naming the Part) until the operator gives the lot a draft of its own, while a clear verdict still reuses that output in a later round. Records doesn't resolve earlier outputs, which only the executor tables hold.
- **Mitch's decisions (2026-12-01): tri-state validation facts.** Pass 3's stage facts record the target's image and datasheet as `present`, `absent` or `unknown`, and its missing key parameters as known (with each row) or unknown (Match couldn't read the category mappings). A plan depending on an unknown fact is blocked (`part_image_unknown`, `datasheet_unknown`, `fill_parameters_unknown`); a fill lot whose parameters are unknown is blocked even with nothing confirmed. An operator-chosen Part's datasheet and parameters are unknown, which add stock doesn't depend on.
- **The approved plan's media is bounded as a whole (review round 6).** The logo, the lots' own media and `/3`'s crops were each checked with the lots' media, not together; `planCapacityIssue` now checks the plan's deduplicated evidence against the 64 versions and 256 MiB (`evidenceWithinBounds` in `review/media-material.ts`) before encoding, blocking with `media_scope_limit`.

### Records and Review

- **Proposed values.** Current `/7` typed outputs propose values on the Part they're about or their lot's Part (`proposed_values`, `contracts/src/records-proposed.ts`): Research's `research/1` name, category, description, parameters and MPN with its company; else the lot's merged identity MPN from the Match read (`via: 'match'`), with the observed manufacturer its maker names by Match's company rule. Research's values go through the `/5` catalogue shape (`researchCatalogue`), so attribution and BI-006's `assessCatalogue` apply unchanged. A value differing from the operator's is a `suggestion`; Confirm all applies only `proposed` ones.
- **An agent-made lot has no Part subject** (the lead forms lots without one), so its proposed values sit on a proposed Part record (`part:proposed:<lot>`), confirmed by a new capture edit, `start_part` (label, first spec, lots), which creates the Part subject and links the lots in one revision. A Part with no spec needs an existing category before Confirm all can start it; single values are confirmable once it has a spec.
- **Identity correction.** `recordIdentityCorrections` (`match/correction.ts`) runs in the Match capture hook: confirmed identifiers on a draft Part (an MPN with its company, a SKU with its supplier) that contradict a lot's merged identity (another MPN or maker, or a SKU where it names others) give every Examine lot on that Part subject an operator identity (`kind: 'operator'`), advancing its identity revision and committing a search for the sweep. NSN isn't a Part spec field, so it can't be confirmed or corrected here. An identifier the identity lacks isn't a contradiction: Examine's identity stands, and PR-D's conflict question protects the confirmed value. The correction stands while the draft keeps those identifiers: Check again, the drift sweep and an Examine republish use it.
- **Part choice staleness narrowed** (PR-B's open item): a Part choice change stales linked lots' identities only when what identifies the Part changes, and not for a lot whose draft confirms nothing its merged identity doesn't already say, so confirming a description, a parameter or the identity's own MPN leaves Examine's identity current.
- **The estimate is tied to its identity** (PR-B's open item): a lot's `/7` estimate shows only while an `examine-identity/1` giving that value is current, as a proposed quantity naming it; once stale the quantity reads unset and needs a decision. Preparation already refuses an AI lot taking an unaccepted estimate (`quantity_required`), so no `src/review/` change was needed.
- **Label suggestions** (PR-D's open item) are on the Match read (`label_suggestion`, from the latest merged amendment still in the identity) and show as a suggestion on the lot's stock item.
- **Existing-Part targets and fills.** A Part a lot adds stock to or fills carries `match_target` and `fills`: its image under either decision when Match found it image-less (ready once a Part image is confirmed), and under fill what's missing a datasheet (ready once a PDF is selected as the lot's or Part's Part attachment; a URL-only datasheet says to add the file) and key parameters Research proposes for a template Match found missing. Research's other values for an existing Part read "Changing fields of an existing Part is not supported yet".
- **Key parameter fills (coordinator's decision, 2026-11-30).** For a lot decided fill what's missing, Records lists every key parameter Match found missing on the target Part, with Research's value when it proposed one. The operator confirms a value (Research's, or typed) or clears it with the capture edit `confirm_fill` (lot, Part PK, template PK, value or null, source: a proposal or the operator), retained in append-only `capture_fill_confirmation` (migration `0054`); the latest row per lot, Part and template is current. It is refused with `fill_not_decided` unless the lot's Match decision is fill what's missing for that Part, with `fill_template_not_missing` unless Match listed the template missing, and with `fill_source_mismatch` when a named proposal isn't a `research/1` of the batch giving that value. Preparation reads `confirmedFills` (`src/records/fills.ts`), which also returns each lot's confirmed datasheet by the same `datasheetVersions` rule Review uses.
- **The datasheet's confirmation** is a PDF selected as the lot's, or its Part's, Part attachment (accepted by the coordinator).
- **`/7` locations.** Match's candidate read now keeps the distinct locations of a Part's first stock page (`stock_locations`, at most 5, outside result equivalence). For a `/7` batch (`pipeline: 'match'`, from the Processing read, by Start's rule) a lot adding stock to an existing Part, with no location of its own, is proposed each of them ("from RES-0144’s existing stock"). Lots on the batch default stay as they are: the default is already Capture's, so it isn't proposed again. Confirming one Capture doesn't hold calls the observation command with the proposal's `target_context_id`, refused as `target_context_changed` unless it is the current context, before and after the read; then a lot edit sets the location.

- **`/3` in Ready to add (review fix).** The preparation tree places a `/3` plan's Part images and datasheet fills as attachment nodes naming their evidence, and parameter fills as parameter nodes with template and value (`update` when filling an empty row), under the Part they write to, which reads as updated. The tree read carries `complete` (`accountsForPlan`: every effect, stock line and stock attachment has a node), and Ready to add approves only a preparation whose tree is complete; a preview alone never enables approval. Template names come from the batch's parameter-template observations, else "Parameter <pk>".
- **Proposed locations follow the binding (review fix).** The Match read hides a lot's outcome and candidates while Capture binds it differently from Match, and its target unless the outcome is pinned to its identity revision and key digest with no search pending. Confirming a proposed location is a new capture edit, `confirm_location` (lot, Part, location), refused with `location_proposal_stale` unless the decision in force still targets that Part and proposes that location; each proposal reason names its Part (`part_pk`).
- **Fills on a shared Part (review fix).** `existingPartFills` takes every lot deciding for the Part: the image and datasheet show once, and each fill lot lists its own key parameters with its own Research and confirmations; Review names the lot when several fill one Part.

### Mitch's decisions (2026-11-30)

1. **Confirming a proposed Part keeps the binding** (Records and Review). `start_part` confirming an Examine lot's own proposed Part, with identifiers its merged identity already has (`confirmsMergedIdentity`, a draft confirming none included), records that draft as the lot's own (`processing_match_own_part`, migration `0054`: lot, Part subject and a digest of the draft's MPN with maker and SKU with supplier, `processing_match_part_identifiers`). `processing_match_binding` gives a lot on its own draft, while the draft keeps those identifiers, the binding of a lot with no Part, so the one comparison (`sameBinding` in TypeScript, `IS DISTINCT FROM` in the scans) used by the gate, queue scans, sweep, proposal currentness and answers sees no change: nothing is searched or requeued and Research's proposals stay current. Only an Examine lot qualifies, only the lots that `start_part` linked, and only on the subject it created, so a lot moved onto that draft later, a changed MPN, maker, SKU or supplier, or an existing Part chosen for it, is a different binding. The draft's name and other fields aren't identifiers here. The capture hook now receives the edit's change (`CaptureHooks.afterEdit(client, after, change)`) so Match knows which lots a `start_part` confirmed. The rows are recorded before the identity correction runs, so a correction's search records the kept binding.
2. **Choosing an existing Part for an operator lot is a Match decision.** In the capture hook, an operator lot whose Part subject selects an existing Part in the current target context, when Match holds no outcome in force targeting that Part, gets a request (reason `operator_choice`, the lot's operator identity and the keys it was searched with, none for a new lot) settled at once with no reads (`settleWithoutReads`, shared with the amendment question), and an add stock decision recorded under it, pinned to its identity revision and key digest (`match/choice.ts`). Research is skipped and Images takes stock photos only (`part_image: false`, since Match read nothing about the Part); the stages are queued with media reserved before any Match lock. A later search that finds nothing keeps the choice while Capture still selects that Part (`choiceStands`), and a choice the operator has since moved off is never asked about as `target_lost`. Pass 3 records an `operator_choice` validation: no search, one journalled `get_part` of the chosen Part (blocking when unavailable, `target_not_found` when gone), whose `has_image` goes into the plan facts, and the contribution history as for any lot. Approval's checks are unchanged.
- **Proposal-backed fills (review round 2).** A `confirm_fill` naming a proposal is accepted only for the deciding lot's own current Research: published for that lot under its current Match outcome, identity revision and binding (`processing_proposal_match`), not stale by `proposalCurrentnessFacts`, and giving that value for the template. `fillConfirmations` and `confirmedFills` re-check it when read, so a confirmation whose proposal has since gone stale is left out until the operator confirms again; an operator-typed value stands on its own.

- **Confirmed identifiers Match didn't search (review round 3).** Decision 1 holds only while the confirmed identifiers were already searched as strongly (`confirmedSearched` in `match/correction.ts`): an MPN with an agreeing maker, and a SKU, among the keys of the lot's latest request. A maker added to a weak MPN, or a SKU Match never used, records no own Part and corrects the identity (an operator identity, its revision advancing, with a search), so pass 3 reruns the new keys. A contradiction still corrects every lot on the Part; an unsearched identifier corrects only the lots whose search lacked it, so a lot moved onto another lot's confirmed draft is corrected and searched while that lot keeps its identity. Before, an identifier the identity lacked was left to PR-D's conflict question; `identify.test.ts`'s confirmed-draft case now expects the operator's identity, and Research's amendment from before is refused as stale.
- **A correction follows its draft (review round 6).** After each operator edit, an Examine lot whose identity is an operator correction and which is still on a draft is checked against the draft's confirmed identifiers (`followCorrections` in `match/correction.ts`). Identifiers left but fewer than its search used (a maker or supplier removed) search the correction again at a new revision; none left lapses it, returning the lot to Examine's current identity at a new revision with a search, or, with none current, searching an operator identity with no keys so Match asks. Either way the corrected outcome is no longer in force and preparation waits (`match_search_pending`). A lot a decision moved to an existing Part is left to Match's binding.
- **Only an edit choosing the Part records the choice (review round 4).** The capture hook records an operator choice only when the edit sets that lot's Part, or its Part subject's choice, and Capture's binding then differs from Match's (or Match hasn't seen the lot) (`choiceChanged`). Before, any edit recorded a fresh choice for an operator lot whose search was pending, discarding a Check again. A lot a Review move put on an existing Part is still searched by the drift sweep.
- **Questions show stock quantities (review round 4).** An open question's covered text (`questionCoveredOf`) includes each candidate's stock PKs with their quantities, so a Check again that reads another quantity asks anew and the old question's answer is `stale_question`. Pass 3 takes a decision's covered quantities from the question it answered, not from a later search.
- **A stale identity offers nothing to act on (review round 3).** The Match read keeps a lot's candidates, verdict and outcome as history, but withholds its target, merged identity and label suggestion while `matchIdentityCurrent` fails, so Records offers no fills, locations or match target for the old Part.

- **One snapshot for the records read (review round 5).** `recordsReader` reads Capture, Processing (`processingSnapshot`), Match (`batchMatchIn`, split out of `readBatchMatch`), fill confirmations and media in one repeatable-read transaction, with unreadable Processing or Match rolled back to a savepoint. The projection also drops a Match target, its fills and its proposed locations when the decision's Part isn't the one Capture maps the record or lot to. The unused capture-lock parameter is gone.
- **Added shows conflicts and manual inspection (review round 5).** `EffectOutcome` names a recorded conflict's reason and, for `manual_inspection`, tells the operator to look at the Part in InvenTree; neither offers a recovery action.

- **Fills promise only what this deployment applies (review round 6).** The records read takes `stageEffectsDeployed` (the deployment's capability is `owned-fake-effects/3`), and a confirmed Part image or fill on any other deployment reads `confirmed_unavailable` ("Confirmed; this deployment can't apply it yet") instead of `ready`. Absent, it is treated as unable.

### Open items taken here

- **Preparation and approval while an amendment is pending** (PR-D): blocked and refused (`match_identity_work_pending`).
- **Already imported on a candidates question** (PR-C): never prepared (`match_already_imported`).
- **Operator-chosen existing Part** (PR-C): Mitch decided it is an add stock decision (Records and Review below); pass 3 validates it as `operator_choice`.
- **Execution's open item 1**, Preparation: the 64-version preparation in `stage-preparation.test.ts` (four lots, 32 stock attachments) is approved, run and its full run read over HTTP.
- **Records and Review's prepared-again seam**, Preparation: completed in `records-proposed.test.ts` through the real Review, Prepare and Approve routes (review round 1), on a manual fixture whose Examine lead forms the lots (`manualFixture({ sessions })`, `formedBatch` given that fixture); the approved plan's stock and Part image go to the Part the corrected MPN found.
- **The `/3` preparation tree**, Records and Review: every `/3` effect is shown in Ready to add, and approval waits for a tree that accounts for the whole plan (`accountsForPlan`).

### Departures

- **Execution (review round 4):** the model-scope regression was written first and failed on its assertion. The fast reader test's expected projections gained `model_type`.
- **Execution (review round 3):** the two parameter regressions were written first; the confirmation check failed on its assertion, then, with confirmation fixed, the verification check failed on its own before that fix. The owned fake's parameter detail now names seeded rows' model `part.part`, as InvenTree's serializer does.
- **Execution (review round 2):** the fill re-read regression over one page was written first and failed on its assertion before the fix.
- **Execution (review round 1, process tier):** the `main.ts` process fixture's web role lacked Processing's grants. Since preparation's Match gate reads the batch's lead attempt whenever a Processing profile is configured, and `main.ts` always configures one, preparation failed with `internal_error` in the process tier. `manualProcess` now grants them, as every real setup does.
- **Execution (review round 1):** the incomplete fill re-read regression was written first and failed on its assertion before the fix.
- **Execution (phase 2):** the Part image download test failed on its assertion (`settled_complete` instead of `recovery_required`) before the change. Negative controls were run after implementation, each file restored from a backup copy.
- **Execution:** the PG tests were written first and failed at import (the new modules did not exist yet), not at their assertions; four negative controls (image re-read, parameter re-read, transport gating, the per-stock limit) were run after implementation, each restored from a backup copy.
- **2026-11-30, Preparation:** the implementation was drafted before its tests. Negative controls run afterwards: findings disabled (four pass-3 tests failed), the approval check and run redaction disabled (five approval and redaction tests and the identity-work test failed), the first-step refusals dropped (three tests failed); each restored from a backup copy.
- **2026-11-30, Preparation (phase 2):** the stage-plan tests were written after the implementation. Negative controls: the scope disabled (five tests failed) and the one-image-per-Part check disabled (its test failed); each restored from a backup copy. Confirmed images, crops, attachment selections and Research's datasheet are seeded as representative rows rather than through the decoder, the media edits and a Research session. The Records slice's "prepared again" seam in `records-proposed.test.ts` is completed on the gate's functions. The new-location plan on a `/3` runner is the Execution slice's test in `record-effects.test.ts`, already through preparation.
- **2026-11-30, Preparation:** NSN stock, covered and changed stock, and the read budget are tested on `validationSearch`, `validationFindings` and `journalledReader` directly with a constructed request, since operator lots carry no batch code or NSN and the synthetic lead scripts neither. Identity work and the conflict question are tested on the gate's functions over a formed Examine batch with a representative preparation command row. The `/6`-lead upgrade is simulated with representative lead rows.
- **2026-12-01, Preparation (review round 1):** the overflow, follow-up read and review-binding tests were written first and failed for the reasons fixed. The corrected-MPN test through the real routes passed before any code change: the gap was in the test, not the preparation. Confirmed images are still seeded as representative rows (`tests/support/stage-images.ts`).
- **2026-12-01, Preparation (review round 2):** the stale-identity, shared Part image and summary tests were written first and failed for the reasons fixed (a fresh preparation passed on the stale identity; clearing one lot's Part photo blocked with `part_image_required`; 101 uncovered Parts timed the request out). The stale-identity test checks approval's refusal on `pinnedValidationRefusal` directly, since the observation edit also changes the lot's review facts and so stales the old preparation first. The shared Part image test confirms images through the public `select_images` edit, reusing crops seeded as the decoder leaves them. `match-validation.test.ts`'s journalled sufficiency reads for a clear lot's uncovered Part now expect only the Part's own read.
- **2026-12-01, Preparation (review round 3):** the moved-photo test, through the public link and `select_images` edits, was written first and failed (the preparation planned the old crop for lot A).
- **2026-12-01, Preparation (review round 4):** the 33-fill and spent-budget tests were written first and failed (an internal error; one read sent to the fake after the deadline).
- **2026-12-01, Preparation (review round 5):** the misleading-datasheet, shared-predicate and 51-parameter tests were written first and failed (Match read the misleading attachments as a datasheet; the predicate's module didn't exist; 102 issues gave an internal error).
- **2026-12-01, Preparation (review round 6):** the shifting-page, overlapping-attachment and logo-at-the-boundary tests were written first and failed (a clear search; two internal errors at encoding). In the boundary test the third batch's lots are decided New Part, since the second batch's unapproved lots share their MPN.
- **2026-12-01, Preparation (Mitch's decisions after review round 7):** the completeness table, the repeated-row re-read, the unknown-parameters fill and the New Part against an earlier run's Part tests were written first and failed (the module didn't exist; a datasheet upload was sent; the fill was dropped and the lot prepared; B was prepared for the declined Part). `match-validation.test.ts`'s multi-page search test now reads one page, and its many-findings test uses 100 Parts, the most one response holds.
- **Records and Review, 2026-11-30:** the contracts projection tests were written first and failed for the missing fields; the proposed-Part, PG and frontend tests were written alongside their implementation, so they didn't fail first. Negative controls are listed in the PR.
- **Records and Review, 2026-11-30:** the fill confirmation PG test was written first and failed (its reader didn't exist); its frontend and projection tests were written with the code.
- **Records and Review, 2026-11-30 (Mitch's decisions):** both regressions were written first and failed for the right reason: the confirmed lot's binding drifted after `start_part`, and the operator lot had no Match row. After Preparation phase 2 merged, the operator-choice test moved to `stage-preparation.test.ts` (an add-stock lot now needs a stock photo, which that file's helpers seed) and was not run red again there.
- **Records and Review, review round 6:** the lapse regression in `records-proposed.test.ts` was written first and failed (the identity stayed the operator's correction after the draft's manufacturer was removed). In the synthetic flow the reel's Examine identity is no longer current after the correction, so the lapsed identity is the empty operator one; the test asserts the new revision, that the corrected MPN is no longer searched, and the pending search blocking preparation.
- **Records and Review, review round 4:** both regressions were written first and failed before the change: an unrelated rename settled the pending Check again as a fresh choice, and the question that showed quantity 5 stayed answerable after Check again read 7.
- **Records and Review, review round 3:** the regressions were written first. The added-identifier and stale-identity tests in `records-proposed.test.ts` and the `confirmedSearched` rule test failed before the change; the target-disagreement test in `match-validation.test.ts` covers an existing guard, so it passed at once, and its negative control (the target check disabled) failed with `match_binding_changed`, restored from a backup copy. The maker-on-a-weak-MPN case is tested on the rule, since the synthetic lead names no NSN or maker-less MPN; the PG test adds an unsearched SKU instead.
- **Records and Review, 2026-11-30:** the worktree was installed with `pnpm install --frozen-lockfile --offline`, as in tasks 2–4; the lockfile is unchanged.
- **Records and Review (review fixes):** the fast tree tests were written first and failed at import (`accountsForPlan` didn't exist); the PG tree assertions in `stage-preparation.test.ts` were added after the implementation, with a negative control on the fast tests (`/3` removed from the tree's versions: two tests failed; restored from a backup copy). The frontend approval tests were written with the change; negative control: the `complete` gate removed, three tests failed, restored from a backup copy. The shared-Part fills contract tests and the rebind PG test failed first, on their assertions. The proposal-backed fill PG test failed first (another lot's proposal was accepted); its read-time re-check has a negative control (the re-check skipped: the test failed; restored from a backup copy). Its proposals are seeded as representative rows on the lot's real Research attempt rather than published by a session. Round 5: the snapshot regression failed first (Part 30's decision on Part 29's record) through a test hook run between the Capture read and the rest; the projection backstop and `EffectOutcome` tests failed first; the location backstop has a negative control (its test failed with the check removed; restored from a backup copy).
- **Records and Review (review round 6):** the contracts and frontend tests for capability-aware fills failed first; the PG reader assertion in `fill-confirmations.test.ts` was added after the wiring, with a negative control (the capability ignored: the test failed; restored from a backup copy).

### Open items

- **Execution:** a gaps fill on a Part with more than 100 attachments or parameter rows can't be proved absent by one page and stops the run unavailable. Lifting that needs an exact scoped read (for example a parameter list filtered by template), which the transport doesn't offer yet.
- **Records and Review:** the Match read now leaves out a rebound lot's outcome; a frontend view that showed the old decision while searching shows none until the search settles.
- **Preparation:** the Match read and Review don't show pass-3 findings beyond the preparation's blocked issues.
- **Preparation:** `research/1`'s datasheet is read by schema version and field only, to decide that a missing file blocks; it isn't validated against the full contract.
- **Preparation:** a lot whose Match search finds more than five Parts, or more than five stock items with its batch code on a Part, can't pass pass 3, since its question couldn't show them all to decide on. It blocks, so nothing unsafe is approved. Mitch's decision (2026-12-01): it ships in PR-F as an open item, and a small follow-up PR will let the operator page through all candidates and select a Part or stock item past the first five.
- **Preparation:** a datasheet is read from the Part subject's selected Part attachment only; `confirmedFills` also counts one selected on the lot, which today's Part attachment path refuses for a lot (`part_attachment_destination_missing`).
- **Records and Review:** the operator-choice decision doesn't look up the import reference when it is recorded (no request reads anything); pass 3 does, before approval. Its target reads as "Part <pk>" in the Match read, since no candidate names it.
- **Records and Review:** with the operator's choice recorded by the capture hook, an operator lot an edit moves to an existing Part no longer reaches preparation as `match_target_disagrees`. The refusal is reached by a Review move (`move_lots`, no hook) of an operator lot decided for another Part, which `match-validation.test.ts` covers; an Examine lot relinked by an edit is refused earlier as `match_identity_stale`, since the relink stales its identity.
- **Records and Review:** a Review move, or any path without the capture hook, that sets an operator lot to an existing Part still reaches Match through the drift sweep, which searches and asks as before.
- **Records and Review:** migration `0054` (this slice's) also holds the binding change and the `manual_match_validation.kind` addition, so its name is now narrower than its contents.
- **Records and Review:** a proposed location's target context is the batch's, not recorded by Match with the read.

## Task 12 (PR-F2): effects cutover

Integration restores the cutover source on the post-PR-F trunk. Its migration is now `0065`, after the lot-group migrations `0062`–`0064`; the notes below, kept as written, call it `0056`. Historical upgrade tests provision the earlier deployment before applying it.

Moved out of PR-F on 2026-12-01 (Mitch's decision after review round 7 kept finding cutover blockers). The cutover's code, tests and migration `0056` are carried on `feat/agent-stage-inputs-outputs-effects-cutover`; PR-F keeps one deployment per target. These are PR-F's Execution notes about it, kept as written.

- **Cutover mechanism (a decision the spec left open).** The spec doesn't say how the cutover relates to the external `activation.json`. Runtime still never writes it: a trusted operation fences the target (`fenceEffectsCutover`), then records the switch (`switchEffectsDeployment`) only when no earlier run is queued, dispatched, offering a write or uncertain beyond verification and the host writer claim is gone, retiring runs nothing can settle in the same transaction. Trusted provisioning then replaces the activation. The recorded switch is the writer's second key beside the activation (`requireCutoverWriter` in `ExternalGate.check`). One cutover per target (to `/3`); a later one needs its own migration.
- **Two deployments per target.** `executor_deployment` was unique per target and per origin, so a `/3` deployment could not sit beside the `/2` one. Migration `0056` allows one earlier and one `/3` deployment per target and per origin.
- **Dispatch check.** The switch reads queued and running manual dispatches through a reader the review module passes in (`review/cutover.ts`), not executor SQL over review tables. Unacknowledged outbox rows are not a blocker: a run approved and never started is `queued` in its journal, and tests settle commands without delivery.
- **One writer per target (after review).** The cutover alone let both builds write while no cutover row existed, and the switch checked a caller-supplied gate path. Now a `/3` deployment writes beside an earlier deployment only after a switch recorded for it, and the first writer through the gate binds the target's claim directory (`executor_target_claim`, added to the unmerged `0056`); every later writer and the switch use it. The first writer, not provisioning, binds it because a pre-fence earlier writer's in-flight request must stay visible to the switch.
- **Retained origins and /3 approvals before the switch (review round 5).** The 0056 trigger compares retained origins by the listener they name (`executor_origin_listener`: `[::1]`, `localhost`, other 127/8 and mapped spellings, default port 80), without rewriting them, so a deployment kept from before 0056 holds its listener against other targets. A retained non-canonical origin can't write with this build anyway: the transport and the runner accept only `127.0.0.1`. Reservation applies the writer's own rule (`cutoverWriterRefusal`) to a `/3` plan, refusing it while the target has an earlier deployment and no switch to it; Review and preparation configured with that deployment report `effects_cutover_pending` (`review/selection.ts`).
- **Unknown claim location fails closed (review round 4).** The switch refuses with `claim_location_unbound` while an earlier deployment exists and no claim location is registered, as a writer from an earlier binary leaves it. The trusted `bindEarlierClaimLocation(pool, { cutoverId, gateRoot })` checks the gate holds the earlier deployment's own activation and registers it; the switch then checks the host claim there. The bind reads the activation only.
- **One loopback spelling (review round 4, revised in round 6).** New owned deployments are `http://127.0.0.1:<port>` only: the 0056 trigger refuses other spellings. Round 4 also made the transport and `review/runner-main.ts` refuse `[::1]`, which stranded a deployment retained at `[::1]` from before 0056: its queued run could neither drain nor verify, and blocked the cutover. Round 6 restores the literal `[::1]` there; the exact match to the deployment row's origin (`requireRunProfile`) and the listener-based trigger keep one target per listener.
- **One target per origin (review round 2).** 0056's per-build origin indexes let two target IDs each run a different build against one inventory. A trigger in 0056 (edited in place) now refuses a deployment on an origin another target's deployment uses, under an advisory lock on the origin.
- **Verification dispatches don't block the switch (review round 2).** `review/cutover.ts` counts a queued dispatch as a writer only when its retained selection isn't verification-only, by the same `verificationOnlySelection` (`execution/verification-entry.ts`) the runner uses. A running dispatch still blocks, and the host-claim check is unchanged.
- **Verification profile (after review).** `verifyEarlierRun` now applies the write path's `requireRunProfile` against the retained deployment before any intent or request.
- **Retained media plans (2026-12-05).** The verify-only runner already counted a media run's `verify_attachment` selection as verification, so it didn't block the switch, but `verifyEarlierRun` refused every plan but an effects plan, so the dispatch was then interrupted and the attachment could never be verified. The entry point now verifies a media run's selected attachments through the same read-only transport and settles the run; its stock operations are skipped, since a selection of attachments selects none of them. The regression was written first and failed at the verify-only dispatch (`apply_interrupted_inspect_original_run`). The recover route takes one kind of key per request, so a dispatch can't mix effect and attachment verifications; a selection mixing an attachment's verify and repair is a writer.
- **Review of the integrated branch (2026-12-06).** Six findings, each with a regression written first except the import cycle. (1) Retained dev setup now reapplies the manual runner and apply roles' grants, so a runner provisioned before 0065 reads the cutover tables; the upgrade test failed on the missing grant. (2) The claim-location bind takes the gate from the earlier runner's own retained configuration (`bindManualClaimLocation`), not a free path; a directory holding a copy of the earlier activation was accepted before. (3) The fence refuses a `/3` deployment on another inventory listener than the target's earlier deployments (`cutover_inventory_mismatch`). (4) The switch takes a share lock on the target's manual dispatches, and an ordinary runner that reaches a queued verification after the switch leaves it for the verify-only runner; both orderings failed first (the switch missed a dispatch being marked running, and the earlier runner interrupted the verification). (5) See the decision on legacy unknowns below. (6) The rules shared by the writer, approval and recovery moved to `cutover-policy.ts`, removing the `authority.ts`–`cutover.ts` import cycle.
- **Review round 2 of the integrated branch (2026-12-06).** Four fixes, each regression written first and failing. (1) A verification the earlier runner picked up after the switch was left queued, but its DBOS workflow completed and nothing would deliver it again; either runner of the earlier deployment now runs a switched verification read-only in process, chosen under the dispatch row's lock. (4) A run whose unknown has one record but which also has an untouched write or a repairable attachment now blocks the switch: verification would offer that write only after the fence refused it. (5) The origin trigger refuses `http://127.0.0.1:80`, which no runner can name. (6) A trailing blank line. Findings 2 and 3 concern the trusted operator's inputs and went to Mitch (decisions below).
- **Legacy bind needs the sent creates' witnesses (Mitch's decision, 2026-12-06).** A private copy of the earlier runner's configuration could name a second gate holding a copied `activation.json`, so the switch would check the copy for the claim while a pre-0065 child still held the real gate. The bind now also requires the gate to hold, with matching bytes, the witness the earlier writer wrote before each create whose result records a send (`response` or `transport_loss`); otherwise `earlier_gate_witness_missing`. A copied activation therefore fails once the earlier writer has sent anything. A deployment that has sent nothing has no witness to require.
- **Inventory identity across loopback spellings is PR-G2's (Mitch's decision, 2026-12-06).** The fence compares a retained `[::1]` or `localhost` origin by the listener it names, so it treats `[::1]:<port>` and `127.0.0.1:<port>` as one inventory, though two processes could listen there. Kept, so a retained `[::1]` target can still cut over. Open item for PR-G2: before enabling `/3`, provisioning confirms that the `/3` origin reaches the same inventory as the earlier deployment's. (Owner after the 2026-12-11 split: task 16, PR-G2c1, as a provisioning check. Closed by task 16: the activation command asks the operator to retype a differently spelled earlier origin.)
- **Open item: the gate volume is a deployment constraint (2026-12-06).** Bound by path, not physical directory (round 8, Mitch's decision). PR-G2 provisioning should confirm that the earlier runner, the upgrade step and the switch mount the same gate volume. (Owner after the 2026-12-11 split: task 16, PR-G2c1, as a provisioning check. Closed by task 16: the activation command checks what its process can see, below.)
- **Open item: a legacy gate missing an unsent create's witness (2026-12-06).** A pre-0065 writer that stopped after journaling a create's intent and before writing its witness leaves that create without a result or a witness, so the bind refuses its real gate (`earlier_gate_witness_missing`) and the target can't switch. Settling it needs a trusted reconciliation that proves the create was never sent; PR-G2's cutover operation is where that belongs. (Owner after the 2026-12-11 split: task 16, PR-G2c1, which fixes it only if it blocks the switch and registers it as a known issue otherwise. Registered as #626 by task 16; see its decision below.)
- **Review round 3 of the integrated branch (2026-12-06).** Six fixes, each regression written first and failing. (1, critical) The legacy bind counted only creates with a sent result, but the witness is written before the send, so a create still in flight had a witness at the real gate and none in a copy; a create with no result now needs its witness too. A writer that stopped between its intent and its witness leaves none, so that target's bind fails closed (open item). (2) Under `REPEATABLE READ` the origin trigger's lookup missed a deployment another target committed after the snapshot; each listener's target is now recorded in `executor_origin_target`, whose primary key sees it. (3) An unattributable unknown beside an untouched create blocked the switch for good, though nothing behind it can ever resume; it is retired again. (4) A retained media run whose attachment verification would offer a repair now blocks the switch like an effects run. (5) Port 80's canonical origin is `http://127.0.0.1`, the runner's own spelling; `:80` and ports above 65535 are refused. (6) A verify-only runner, and the verification entry point, refuse before the switch, so one started early can't interrupt a queued write.
- **Review round 4 of the integrated branch (2026-12-06).** Mitch asked for the loop to continue until a round is clean (the usual cap is about three rounds). (1, critical) A retained deployment's writer bound the claim location by passing any gate holding its activation, so a replacement pointed at a copied gate could register it while an older child still wrote from the real one, skipping the bind's witness check. 0065 now records the deployments that predate it in `executor_retained_deployment`; their writers refuse until the trusted bind names their gate (`claim_location_unbound`), and the switch requires that only of them. The bind no longer needs a cutover, so a retained deployment can write again after the upgrade; development setup runs it for its own retained runner and reports a refusal. (2) Mitch's decision: 0065 refuses to run (`retained_listener_shared_by_targets`, changing nothing) on a database where two targets' deployments share a listener, instead of silently picking one owner. Deployment rows are immutable, so resolving one needs a trusted repair outside the application. (3) The retained-media verification test now starts from an unknown attachment and checks a new read and receipt; with the attachment verification skipped it fails. (4) The retained-`[::1]` fake listens on `::1` and `127.0.0.1` only, not every interface.
- **Review round 8 of the integrated branch, the last (2026-12-06).** Mitch's decisions: stop the review loop after this round, and (1, critical) treat the gate volume as a deployment constraint rather than bind a physical directory. The claim location is a path, so the earlier runner, the upgrade step and the switch must see the same gate volume there; another volume at that path would show no claim while a writer still held one. Binding device and inode would catch it, but an immutable binding would then block the switch for good after a volume restore. Recorded in the execution architecture and the deployment README; PR-G2 provisioning should check it. (2) Verification now requires the journalled create's destination and dependency PKs to be the plan's prior record or the one this run's own create was attributed to, whatever that record's state now, so a digest-valid body naming another Part is refused; a missing approved key is refused rather than thrown.
- **Review round 7 of the integrated branch (2026-12-06).** (1) An untouched attachment behind a stock create left unknown with one record counts as a write its verification would unlock, so the switch waits for both the verification and the repair. (2) The switch blocks (`claim_location_unavailable`) when it can't see the bound gate as the same real directory holding an activation, instead of taking an unmounted gate for one with no claim. (3) Packaged installations had no step to refresh a retained Apply runner's grants or bind its gate after 0065, beyond the README's general grant refresh; `operations/retained-apply.ts` does both (the `apply-upgrade` Compose profile, with the exit confirmation), and development setup shares its grant refresh. (4) The journalled create body is checked against its digest and decoded by step kind against the approved plan before verification compares a record with it.
- **Review round 6 of the integrated branch (2026-12-06).** (1, critical) A child paused before its next intent leaves no unresolved create, so a copied gate could still be bound while it lived. Following Mitch's round-5 decision, every first bind of a retained deployment now needs the confirmation that the earlier writer exited; a rebind of the bound gate doesn't. The earlier binary can't be stopped from restarting against another gate: its runner must keep its retained configuration. (2) Not changed: a dispatch the runner claimed and then marked interrupted with nothing journalled may still have a live child, so Review offers no recovery for it (the existing scheduler-recovery rule); cancelling the run settles it and offers recovery, and a new test shows that drain letting the switch proceed. (3) Verifying an effect now checks the record against the body journalled in its own create intent, so a parameter is still verified after its Part was found missing; a create with no journalled body interrupts (`verification_binding_unavailable`). (4) Verification no longer opens the upload store, so an unreachable old store doesn't interrupt it.
- **Review round 5 of the integrated branch (2026-12-06).** (2) The claim-location check is per target: while any deployment of a target is retained, no writer of that target binds by writing, so a fresh earlier deployment can't bypass a retained `/3` deployment's unknown claim. (3) Review offered an untouched legacy stock create for recovery only when the projected state was `settled_incomplete`, so an interrupted dispatch (projected `recovery_required`) blocked the switch with no way forward; the offer now follows the journal and an inactive dispatch. (4) A writer registers its gate as the claim location only after the whole gate, witnesses included, has been validated. (5) The completed-`/2` test now requires a new attachment read and receipt after the switch. (1, critical) A full copy of the earlier gate, in-flight witness included, passed the bind while the earlier child's request was open, and nothing in the database tells a copy from the real gate. Mitch's decision: while any earlier create has no result, the bind needs the operator's explicit confirmation that the earlier writer has exited (`earlier_writer_exit_unconfirmed`), and a writer claim held in the named gate refutes it (`earlier_writer_still_claimed`). Development setup confirms only when its own gate holds no claim, with its runner stopped; a child that died mid-request needs that one confirmation.
- **Legacy unknowns with one record are retired (decision, 2026-12-06).** A stock or media plan's stock create left unknown with one attributed record has no verifier (`verifyStock` needs a confirmed create), so the switch would neither block nor retire it and it would sit unresolved after the switch. It is now retired as `unverifiable_unknown`, a second reason in 0065's check, keeping its journal and history block like an unattributable unknown. Chosen as the clearly better option under Mitch's standing instruction; blocking the switch forever was the alternative.
- **Verify-only runner.** After the switch the earlier deployment's runner restarts with `verifyOnly: true`. It runs verification dispatches through `verifyEarlierRun` in process, with no supervisor child, claim or advisory lock, and marks any other dispatch interrupted.
- **Execution (review round 6):** the retained-`[::1]` regressions (PG and process) were written first and failed: the transport refused the write (the run went `recovery_required`) and the real runner refused its configuration. The fixture's `retainedIpv6` option migrates to just before 0056, provisions the `/2` deployment at `[::1]` on a dual-stack fake, then finishes migrating; the run itself is queued after the upgrade, since the pre-0056 binary isn't available to queue it. Round 4's transport assertion moved to `requireRunProfile`.
- **Execution (review round 5):** 0056 edited in place again. The B1 upgrade and B2 tests were written first and failed on their assertions. The racing-approval and attachment-repair tests cover existing behaviour and passed at once; negative controls (the fence check in `requireApprovalBuild` and the repair blocker each removed) made each fail, and `cutover.ts` was restored from a backup copy.
- **Execution (review round 4):** 0056 edited in place again. The three regressions were written first; the cutover file first failed at import (the bind seam was missing), so a throwing stub was added and both cutover tests then failed on their assertions before the fixes. The fast reader test's expected projections gained `model_type`.
- **Execution (review round 2):** 0056 edited in place again (origin trigger). The three regressions (both builds on one origin under different targets, a fill re-read over one page, a queued verification at the switch) were written first and failed on their assertions before the fixes.
- **Execution (review round 1):** migration `0056` gained `executor_target_claim` in place rather than in a new migration, since it has not merged. The three regressions (two gate roots with the earlier request held open, a verify-only profile at a second fake, an incomplete fill re-read) were written first and failed on their assertions before the fixes.
- **Execution (phase 2):** the cutover PG tests were written first and failed at import; the Part image download test failed on its assertion (`settled_complete` instead of `recovery_required`) before the change. Negative controls were run after implementation, each file restored from a backup copy.
- **Execution:** the cutover is a trusted seam with no operator command or route yet; PR-G2's activation needs to call it and provision the activation. (Owner after the 2026-12-11 split: task 16, PR-G2c1, whose operator command closes this item. Closed by task 16's `pnpm apply:activate-effects`, refused until the switch-on build.) The verification entry point covers effects plans (`bench-effects-plan/*`) and a retained `bench-media-plan/1`'s attachment verification. A stock plan, and a media plan's stock, has no verification recovery to serve: an unknown stock create there was only ever left for manual inspection, so at the switch it neither blocks (one attributed PK) nor is offered anything new.

## Task 16 (PR-G2c1): effects activation command and dev migration

### The legacy-gate witness item doesn't block the switch (16.1)

Decided by Claude under Mitch's standing go-ahead, 2026-12-11. A pre-`0065` writer that stopped between a create's intent and its witness leaves its real gate unbindable (`earlier_gate_witness_missing`), so that target's claim location stays unbound and the switch refuses it (`claim_location_unbound`). That isn't a new block the activation adds: since `0065`, a retained deployment's writer refuses to write until the bind passes, so every target writing today has already bound its gate, and one that can't is already refused at its upgrade step (`apply-upgrade`, or development setup's report). Reaching it needs a writer from before `0065` to stop inside the short window between an intent's commit and its witness write, and it fails closed with nothing written to the inventory. Fixing it needs a trusted reconciliation that records the create as never sent, which weakens the copied-gate check for that create and deserves its own review. Registered as #626 (Medium, Missing Functionality, related to #607), with `TODO(#626)` at the bind's witness check in `execution/cutover-bind.ts`.

### Where the command lives and how it is gated (16.3)

- **Module.** `operations/effects-activation.ts` (`activateEffectsDeployment`, with `EFFECTS_ACTIVATION_ENABLED` exported `false`) beside `retained-apply.ts`, and its entry point `operations/effects-activation-main.ts`, run as `pnpm apply:activate-effects --runner-config=… --stage-runner-config=… --verify-runner-config=… --actor=… [--origin=…] [--confirm-inventory=…]` with `INTAKE_OP_DATABASE_URL`, following `apply:designate`. Refusals print one JSON line with a fixed code, and a blocked switch's blockers (run ids and reasons), never a path or URL.
- **The constant.** The function's first statement refuses `effects_activation_disabled` when its `enabled` option is false; the entry point passes the constant, and tests pass `enabled: true`. `migrateDevEffects` takes the same option and passes it through. No other check reads the constant, so task 11 flips one line.
- **What the command does that the seams didn't.** It provisions the `/3` deployment row (new id and epoch, the earlier deployment's target, context and continuity, the canonical spelling of its listener) in the fence's transaction, so a failed fence leaves no row; it replaces `activation.json` by rename, never leaving the gate without one (the test helper unlinked and recreated it); and it writes the `/3` writer's configuration (the earlier one with the new deployment, origin and `owned-fake-effects/3`) and the earlier runner's verify-only one (`verifyOnly: true`) exclusively, so a rerun finds them and an operator's other file is never replaced.
- **Order and reruns.** Every check, including the output paths, runs before the first change. A blocked switch leaves only the fence, deliberately: the fence keeps earlier approvals out while the operator drains, which is what it is for. A rerun reuses the recorded `/3` deployment and cutover; one that finds the switch recorded, the gate holding the `/3` activation and both configurations written reports `already_active` and changes nothing.
- **Earlier deployments it accepts.** Only an owned fake's `owned-fake-effects/1` or `/2` writer whose configuration describes its deployment row exactly, on the target's current context (`effects_target_context_changed` otherwise, a clearer refusal than the fence's generic `cutover_deployment_invalid`). Runners with no effects capability (stock or media plans alone), verify-only runners and designated servers are refused (`effects_activation_runner_refused`).

### Provisioning checks (16.3)

- **Inventory identity.** The database's own `executor_origin_listener` compares the `/3` origin with the earlier one, before the fence does, so a different listener is refused with no row written (`cutover_inventory_mismatch`). Nothing the app can read proves two loopback spellings reach one process, and the owned fake has no instance identity to compare, so when the earlier origin is spelled differently (a retained `[::1]` or `localhost`) the operator retypes it (`--confirm-inventory`, `effects_inventory_unconfirmed` otherwise), as designation's `--confirm-origin` does. Decided by Claude; **Mitch may prefer a probe**, which would need an identity read on the fake.
- **Gate volume.** Bound by path (Mitch's 2026-12-06 decision), so the command checks what its own process sees: the runner's gate realpath is the target's bound claim location; it holds the earlier deployment's own activation, or the `/3` one on a rerun; and it holds the witness of every create the earlier writer sent (a `response` or `transport_loss` result). A copy named by another configuration fails the first; another volume mounted at the path fails the second or third. Creates with no result aren't required here, unlike the bind: a post-`0065` writer that stopped before its witness leaves an unattributable unknown the switch retires, and requiring its witness would block what the switch allows. The bind's check and this one share `requireGateWitnesses` in `execution/cutover-bind.ts`, with an `inFlight` option. A retained deployment with no bound gate is refused before the fence (`claim_location_unbound`), since the switch would refuse it after.

### The dev migration (16.3)

- `migrateDevEffects` reads the dev state (which still refuses `/2`: `invalid_dev_profile`), returns `current` for a state already on `/3`, runs the command with the dev state's runner configuration and its actor, writing `retained/runner-effects-3.json` and `retained/runner-verify.json`, and then replaces `app.json` once, naming the `/3` configuration as `runnerConfigPath` and the earlier one as the new optional `verifyRunnerConfigPath`. `retained/runner.json` is left as it was. A fresh state starts on `/3` by setup creating the stock state and then migrating it, as task 11 calls it, so the migration has one starting point. The reader accepts `/1` with `runner.json` alone or `/3` with both paths, checking the verify-only runner is the earlier deployment's on the same target, gate, roles and media. The design's state table has the row.
- The reader didn't need to widen to `/2`: no dev state has ever named it, so the `/2` test stays a refusal.

### Departures and limits

- **The earlier runner isn't started by `pnpm dev` yet.** `tooling/dev.cjs` starts one runner, from `runnerConfigPath`, which after the migration is the `/3` writer; the earlier deployment's verify-only runner exists only as a configuration, so a migrated dev state can verify its retained runs only once task 11 starts it. Added to task 11's scope, with the packaged sequence's runner restarts and a Compose entry for the command, since this task writes the configurations and nothing calls them.
- **The admission check isn't the command's.** Task 11 makes the enabled command run task 17's admission check itself; this task leaves it out, as the plan says.
- **RED test fix.** The gate-volume test first copied the activation from the gate it had just moved aside; it now copies from the moved real gate. Negative controls for that test (the witness check removed, then the bound-path comparison removed, each restored from a backup copy) each fail at their own refusal.

### Review round 1 (`40080c9d`, 2026-12-11)

Three blocking findings, each checked at its cited lines. All need activation enabled; the shipped entry points change nothing.

1. **A complete copy of the gate at the bound path passes the volume check** (`operations/effects-activation.ts`, `requireSameGateVolume`). **Not fixed; for Mitch.** A complete copy holds the same path, activation, witnesses and any token file a bind could have written, so nothing the database stores today (`executor_target_claim` holds the path alone) or the copy's contents can tell it from the real gate. Only physical identity can: the gate directory's device and inode, recorded by the process that writes from the real gate. That reverses Mitch's round-8 decision of 2026-12-06 not to bind device and inode, which an immutable binding would make permanent after a volume restore; on `main` the switch already checks the copy for the writer claim the same way, and the decision recorded it as a deployment constraint. A version that respects the restore concern would need a migration (a mutable `(device, inode)` per target), the writer's gate check recording it before each claim (the apply role then writes it), a trusted re-record after a restore, and the activation comparing its gate with the last record, refusing a target no writer has passed since (which a fresh dev target with no runs is). Proposed as a follow-up decision rather than built in this loop; until then the execution architecture states the limit beside the command. No regression added: no implementable check distinguishes the copy.
2. **Publication could undo an explicit disable** (`publishActivation`, formerly `replaceActivation`). Fixed. No gate lock exists to share: apply is disabled by the operator rewriting `activation.json`, and maintenance only inspects it (`operations/quiescence.ts`, `requireDisabledGate`). So publication now replaces only the exact enabled earlier activation (or finds the exact `/3` one, a rerun): it renames the file aside, checks the moved bytes, and links the `/3` activation in with `publishExclusive`, which fails if anything was written at the path meanwhile; a changed predecessor is linked back unless someone has written the path since, and either way `effects_gate_activation_changed` is thrown. The switch, already recorded, stays (forward-only). Regression: the test's `beforePublish` hook (a test seam in `EffectsActivationOptions`) disables the gate after the switch; the command refuses, the disabled bytes stand, nothing is left aside and no configuration is written. RED: the command published over the disable.
3. **Output paths could strand the switched deployment** (`requireDistinctPaths`, `configsToWrite`). Fixed. `resolveOutputs` resolves each output through its existing parent's real path before anything changes and refuses (`effects_runner_configuration_path_refused`) a destination inside the gate tree, two spellings of one file, or the input configuration; writes go to the resolved paths. An existing output is read with `readRunnerConfig`, so a mode or owner the runner refuses is refused with the runner's own code before the fence. Regressions: a `/3` configuration in `witnesses/`, a verify-only path aliasing it through a symlinked directory, and a byte-matching verify-only configuration at mode `0644`, each refused with the fence and switch unset. RED: the in-gate path was accepted.

**Impact check of the fixes.**

- **Readers of `activation.json`** (`grep -rn "activation.json'\|'activation.json\|activation()" src`): `ExternalGate.activation`, `check` and `claim` (`execution/ownership.ts:127,139,235`) refuse during the rename window, fail closed; `claimLocationVisible` (`cutover-policy.ts:174`) would report the gate unavailable to a concurrent switch in that window, fail closed; `bindEarlierClaimLocation` (`cutover-bind.ts:41`) likewise; `requireDisabledGate` (`quiescence.ts:11`) refuses maintenance in that window; `designate.ts:198,523` work on a designated deployment's own new gate, not this one. None reads other files in the gate root, so the transient `.<uuid>.previous` file is not mistaken for anything (`ExternalGate.check` lists only `witnesses/`).
- **Siblings of the publication rule** (`grep -rn "publishExclusive(\|readRunnerConfig(" src`): `designate.ts:522` publishes into a gate it has just created empty, so there is no predecessor to protect; not applicable. `dev/effects-migration.ts` replaces `app.json`, the dev state the setup process alone writes, with no operator disable to preserve; not applicable. `readRunnerConfig` callers (`retained-apply.ts:29`, `review/cutover.ts:79`, `runner-main.ts:34`, `dev/state.ts:276`, `dev/effects-migration.ts:51`) already read through it; the command's existing-output check now matches them.
- **What moved.** Output resolution now runs right after reading the earlier configuration, before any database read; the predecessor check runs after the switch, immediately before publication; configurations are still written last.
- **Set and cleared.** The aside file is created and removed within one publication. A crash inside that window leaves the gate without an activation and the predecessor in `.<uuid>.previous`; writers refuse the gate, and a rerun refuses (`effects_gate_volume_mismatch`) until the operator renames it back. Recorded as a limit, not automated. (Superseded in round 2: a rerun now finishes it.)

### Review round 2 (`6f853580`, 2026-12-11)

Three blocking findings, each checked at its cited lines; round 1's finding 1 stays accepted under Mitch's 2026-12-06 path-binding decision. RED first for each: the interrupted publication wasn't refused (the hook didn't exist and nothing was left aside), the dangling symlink failed after the switch with `EEXIST`, and the repointed alias was published to.

1. **An interrupted publication couldn't resume.** The aside name is now deterministic, `.activation-<id of the /3 deployment>.previous` in the gate (`asidePath`). Preflight (`requireSameGateVolume` with `publicationResumable`) accepts the earlier activation, the `/3` one, or, once the switch is recorded, no activation with the exact predecessor aside; anything else, a disable included, is refused as `effects_gate_activation_changed`. `publishActivation` finishes from any of those: it removes a leftover aside once the `/3` activation is in place, moves a present predecessor aside (after removing an older aside of the same predecessor), checks the aside, and links the `/3` activation in. When something is written at the empty path meanwhile, the aside is kept and the writer's file stands. A database record was the alternative; the aside file is the durable record already, beside the activation it concerns, and needs no migration. Regression: a hook (`afterPredecessorAside`) stops publication after the rename; a rerun publishes and leaves the gate clean; in a second fixture a disable written into the empty path is refused on the rerun and stands.
2. **A dangling symlink at an output passed preflight.** `configsToWrite` now uses `lstat` to see any entry at the path and reads every existing entry with `readRunnerConfig`, which refuses a symlink or other non-regular file (`private_manual_runner_configuration_required`). Regression: a dangling symlink at the verify-only output is refused with the fence, switch and gate unchanged.
3. **Publication could follow a repointed gate alias.** `requireSameGateVolume` returns the gate's real path, and the witness check, the predecessor check and publication use it, never the configured spelling. Just before publishing, `requireGateUnmoved` refuses (`effects_gate_volume_mismatch`) if the configured gate no longer resolves to that path. Regression: a runner naming its gate through a symlinked parent, repointed at `beforePublish` to a full copy elsewhere; the command refuses and neither gate's activation changes.

**The shared cause and other cases.** The rule: the enabled path decides from a preflight read and must not act later on a path or file that may have changed without checking it again. Every read-then-act step in `operations/effects-activation.ts` and `dev/effects-migration.ts`:

- The earlier runner configuration: read once; the command acts only on that in-memory copy and never writes the file. Holds.
- Output paths: resolved to real paths before the fence and written there; an entry appearing at one after preflight makes `publishExclusive` fail with `EEXIST` after the switch, and a rerun reads it with `readRunnerConfig` and continues if it is the same configuration or refuses it as a conflict. Recoverable; holds.
- The recorded cutover: a concurrent fence makes this one's transaction fail with `cutover_conflict`, rolling back the deployment row. Holds.
- The gate's activation and path: fixed by findings 1 and 3.
- **The claim location (extra case, fixed).** Preflight compared the gate with the bound claim location only when one was bound. An earlier writer passing its gate after preflight binds it; the switch then checks that location, while publication used the runner's gate. `requireGateUnmoved` now also requires the bound location, if any, to be the published gate.
- Witnesses only grow and are never rewritten, and the switch checks the writer claim itself. Holds.
- **The dev state (extra case, hardened).** `migrateDevEffects` replaced `app.json` from a copy read before the command ran. Setup alone writes it, under the launcher's supervisor lock (`tooling/dev.cjs` `claimSupervisorLock`), so no second writer runs today; it now also re-reads the file just before replacing it and refuses `development_state_changed` if the bytes differ. No regression test: reaching it needs a second setup past the lock, and the function has no seam between its reads.

**Impact check of the fixes.**

- **Readers of the gate** (`grep -rn "activation.json'\|'activation.json\|activation()" src`, the same matches as round 1): `ExternalGate.activation`, `check` and `claim` (`execution/ownership.ts`), `claimLocationVisible` (`cutover-policy.ts`), `bindEarlierClaimLocation` (`cutover-bind.ts`) and `requireDisabledGate` (`quiescence.ts`) fail closed while the activation is aside, now possibly across a process stop until a rerun; none lists the gate root, so the named aside is never read as anything else (`ExternalGate.check` lists only `witnesses/`). `designate.ts` uses its own new gate. Backup's `requireDisabledGate` refuses such a gate, which is right: it is neither enabled nor disabled until the rerun finishes.
- **Siblings of the output check** (`grep -rn "publishExclusive(\|readRunnerConfig(" src`): `designate.ts` publishes into a gate it just created empty; `retained-apply.ts`, `review/cutover.ts`, `runner-main.ts` and `dev/state.ts` read runner configurations through `readRunnerConfig`, which already uses `lstat`. Not applicable.
- **Siblings of configured-spelling use** (`grep -n "earlier.gateRoot\|gateRoot" src/operations/effects-activation.ts`): `resolveOutputs` (already compares real paths), `requireSameGateVolume` (now returns the real path) and `requireGateUnmoved`; publication takes the real path. The runner configurations still carry the configured spelling, which the runners resolve themselves.
- **Ordering.** Preflight now reads the aside too; the gate recheck runs after the switch and the test hook, immediately before publication; configurations are still written last.
- **Set and cleared.** The aside is created by the rename in `publishActivation` and removed by the same call once the `/3` activation is linked, or by the next run once it finds the `/3` activation in place. It is kept when someone writes the empty path meanwhile, and removed by a later run that finds the predecessor back in place. The round 1 limit (manual repair after a crash in the window) no longer holds and is withdrawn.

### Review round 3 (`ca9e2da1`, 2026-12-11)

Six blocking findings. The loop wasn't converging case by case, so the coordinator decided, applying Mitch's runtime-guard bar (escapes block only on ordinary paths; rarer routes become Low known issues): fix 1, 2, 3, 5 and 6 by design, and defer 4.

**Review bar from round 4: concurrent external changes to the filesystem during the command don't block; each becomes a Low known issue.**

1. **A restored database could be switched while the original gate was published to.** Fixed by `requireRunnerDatabase` in `operations/effects-activation.ts`. Before any database read of the target it connects with the runner's and apply roles' URLs and tries the command's own advisory lock: advisory locks are per database, so finding it taken proves the same database, and a free one (another database, a restore included) is released and refused (`effects_runner_database_mismatch`; `effects_runner_database_unreachable` when a role can't connect). Nothing existing fit better: `history_identity` changes on restore but the runner and apply roles can't read it, and `pg_control_system()` needs privileges they lack. Regression: a runner configuration whose roles reach a second fixture's database, with the same deployment, target and gate, refused with nothing changed.
2. **Overlapping invocations could delete the only resumable aside.** Fixed: `targetActivationLock` takes a session advisory lock keyed `bench-effects-activation:<target>` on a dedicated connection, with `pg_try_advisory_lock`, before the first database read, and holds it through publication; a second invocation refuses (`effects_activation_in_progress`) rather than waits, and a crash releases it with the session. Regression: a second invocation from inside the first's `beforePublish` is refused and the first activates.
3. **A failed restore could discard the only predecessor.** Fixed by `publicationStep`, an exported function with one case per on-disk state of the activation and this cutover's aside (`next/absent` done, `next/predecessor` remove the aside, `predecessor/absent` move aside, `predecessor/predecessor` drop the duplicate aside, `absent/predecessor` link the `/3` activation once switched, anything else refuse). `publishActivation` takes one step at a time from a fresh read. No failure removes the aside: a failed link of the `/3` activation tries to link the predecessor back and keeps the aside either way; the aside goes only when the activation in place makes it redundant (`next/predecessor`, or `predecessor/predecessor` after a link back). A file moved aside that turns out to be an operator's change is linked back and its aside removed only once the path holds the same bytes. Preflight uses the same function. Regression: publication and the restore link both fail (injected through `publicationFiles`, a test seam); the predecessor stays aside with its bytes, no activation is in place, and a rerun finishes.
4. **Deferred: an output parent replaced by a symlink mid-command.** A concurrent external change during a one-off operator command, out of the bar above. **Limit, to register as a Low known issue when this merges:** after preflight resolves an output's parent outside the gate, replacing that directory with a symlink into `witnesses/` before the configurations are written lets `publishExclusive` write a runner configuration into the witness journal, which the next writer refuses. Registered as #679, with `TODO(#679)` at the configuration write.
5. **Outputs differing only in case could alias.** Fixed: `resolveOutputs` compares the two outputs, the input configuration and the gate tree after Unicode NFC normalisation and lower-casing. Regression: `Runner-Effects.json` and `runner-effects.json` in one directory refused before the fence.
6. **The happy-path test didn't check the witnesses and claim location across activation.** Fixed in the test: it snapshots the bound `executor_target_claim` row and every witness's name and bytes before activation (asserting both exist) and compares them right after. It passed at once, as the code already kept them.

RED: findings 1, 2, 3 and 5 failed first (each was not refused, and the case pair failed after the switch with `EEXIST`); finding 6 is the strengthened test, which passed.

**Impact check of the fixes.**

- **Other advisory locks** (`grep -rn "pg_try_advisory_lock\|hashtextextended" src`): 21 matches, each keyed on its own prefixed text (`bench-stock-writer:` in `execution/ownership.ts`, `bench-lot-claim/1:`, `bench-media-batch/1:`, `bench-intake-migrations`, the agents' supervisor, slot and credential keys, and others); none uses `bench-effects-activation:`, so only a 64-bit hash collision could make one block another, which would refuse rather than corrupt. The runner and apply roles' probe sessions take the key only in another database and end at once.
- **Readers of the gate** (`grep -rn "activation.json'\|'activation.json\|activation()" src`): as rounds 1 and 2; publication now leaves `predecessor/predecessor` after a failed link of the `/3` activation that restored the predecessor, which writers accept as the earlier activation and the switch already fences, and `absent/predecessor` when the restore also failed, which they refuse, fail closed.
- **Siblings of the output check** (`grep -rn "publishExclusive(\|readRunnerConfig(" src`): unchanged from round 2; `designate.ts` publishes into its own new gate with one name, so case aliasing can't arise.
- **Siblings of the database check:** `retained-apply-main.ts` and `review/cutover.ts`'s bind read a runner configuration and act on the operational database without proving they match; they bind a claim location only, and a mismatch there makes the runner refuse (`claim_location_unbound`), so they aren't switched to another database's deployment. Not changed; noted.
- **Ordering.** Reading the runner configuration, the output resolution and the lock come first; the database check runs under the lock, then the state snapshot (deployment, cutover, inventory, gate, outputs), the fence, the switch, the gate recheck, publication and the configurations, then the lock is released.
- **Set and cleared.** The lock is set before the first database read and cleared in a `finally`, or by the session ending. The aside's lifecycle is the step table above.

### Review round 4 (`fb685b4b`, 2026-12-11)

Four blocking findings under the round-4 bar; the deferred output-parent race stays deferred (a Low known issue at merge). RED first: the two-database test refused with the wrong code (`earlier_runner_configuration_mismatch`, after the old target-keyed probe had passed), the scheduler and witness-directory tests weren't refused, and the strengthened rerun assertion passed, as the code already kept the bytes.

1. **A second activation could make the wrong database pass the identity check.** The target lock alone named the same key in every database, so a probe reaching database A saw A's own activation's lock and passed an invocation running on B. `targetActivationLock` now also takes `bench-effects-activation-identity:<random uuid>` on the same session, and `requireRunnerDatabase` probes that key, which no other invocation can hold. Release takes both with `pg_advisory_unlock_all`. Regression: with A's target lock held by another session of A, an invocation on database B with A's runner configuration refuses (`effects_runner_database_mismatch`) and neither database gains a fence.
2. **A malformed witness directory passed preflight.** The writer's check of the journal (a private gate, a private real `witnesses/` directory, private regular `<intent id>.json` files) is now `privateWitnesses` in `execution/ownership.ts`; `ExternalGate.check` uses it, and `requireGateWitnesses` in `cutover-bind.ts` calls it first, so the bind and the activation's preflight refuse what the writer would. Regressions: a symlinked `witnesses/`, a `0755` one, and a fresh gate with none, each refused as `effects_gate_volume_mismatch` with no fence.
3. **The scheduler URL wasn't checked.** `requireRunnerDatabase` now probes `schedulerDatabaseUrl` too: the supported topology puts the scheduler in the application's database (`intake-server/README.md`, coherent archive). Regression: a configuration where only that URL reaches another database is refused before the fence.
4. **The rerun assertion missed witness bytes.** The happy-path test now takes the byte-and-claim snapshot immediately before and after the rerun as well.

**Other connections and paths the emitted configurations carry** (the fields of `ManualRunnerConfig`, `review/runner.ts`, and its `profile`):

- `runnerDatabaseUrl`, `applyDatabaseUrl`, `schedulerDatabaseUrl`: probed against this database (findings 1 and 3).
- `gateRoot`: resolved to the bound claim location, with its activation, witnesses and journal shape checked (rounds 1–4).
- `deploymentId`, `profile.origin`, `profile.effectsCapability`: the `/3` values this command provisions, or the earlier ones it checked against the deployment row.
- `profile.targetId` and `profile.contextId`: checked against the deployment row and the target's current context.
- `mediaBlobRoot`: **not validated; listed.** It is copied unchanged from the configuration the earlier runner already runs with, and the runner's child opens it with `BlobStore.initialize` against the database's store identity before any media read (`execution/worker-main.ts`), so a wrong root refuses there. Checking it here would mean opening the store, whose initialisation can create it.
- `profile.credential` and `profile.protectedOrigins`: **not validated; listed.** Copied unchanged; only a request to the inventory could test the credential, and the transport checks the protected origins on every send.

**Impact check of the fixes.**

- **Readers of the witness journal** (`grep -rn "witnesses'" src`): `ExternalGate.check` (now through `privateWitnesses`, the same checks in the same order after its activation check), `ExternalGate.witness` (writes, unchanged), `requireGateWitnesses` (bind and activation; now also refuses a malformed journal, a stricter refusal for the bind that matches what its writer would do), `operations/quiescence.ts` `requireDisabledGate` (maintenance; its own private-directory check, unchanged), and `designate.ts` (creates a new gate's empty journal). No reader was loosened.
- **Siblings of the identity probe:** `retained-apply-main.ts` and the bind still don't probe; as noted in round 3, a mismatch there only leaves the runner refusing.
- **Ordering.** The identity key is taken right after the target lock and before the probes; both are released together in the `finally`. `privateWitnesses` runs before any witness content is compared.
- **Set and cleared.** The identity key lives exactly as long as the target lock's session hold; a crash releases both.

Checks on the fix: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The fast intake suite passed 1808 of 1809; the one failure was `raw-output-capture.test.ts` "a partial line is counted when the turn is cancelled", outside this change, which passed 3 of 3 runs alone (a timing flake under load). The covering PG and process files (effects-activation, dev-effects-migration, pg and process effects-cutover, dev-retained-grants, executor, and process effects-activation) passed 79 of 79.

### Review round 5 (`8344d0a1`, 2026-12-11): redesign

Six blocking findings. Counts by round were 3, 3, 6, 4, 6, so the loop was not converging.

**The class.** Almost every finding shares one cause: the command made the irreversible switch and only afterwards found that a later write, or a check the `/3` writer makes, would fail. Each round fixed one such case. Instead, the order now makes the class impossible: everything that can fail on its own happens before the fence. Only the publication the command checked follows the switch.

**The redesign** (the coordinator's direction; the decisions inside it are Claude's):

1. **Configurations go to a provisioned directory.**
   - `--stage-runner-config` and `--verify-runner-config` are gone. Both configurations go into one provisioned directory: by default the one holding the earlier runner's configuration, or `--config-dir`.
   - They are named `runner-effects-3-<id>.json` and `runner-verify-<id>.json` after the `/3` deployment, so two targets never share a file.
   - They are written first, before the fence, with `publishExclusive`. A file already there must equal the expected configuration.
   - The directory must exist and lie outside every gate. Gates here are this runner's gate, every claim location registered for any target, and any directory holding an `activation.json` or `witnesses` entry, itself or above. That last rule covers another target's gate this database hasn't registered.
   - If the fence then fails, the files are removed, since their deployment never exists. If writing the second file fails, the first is removed.
   - The result names both paths. `migrateDevEffects` records them, and `readDevState` derives the expected names from the `/3` deployment id (`effectsRunnerConfigNames`, one place).
2. **The gate passes the writer's own checks.**
   - The configured gate spelling must pass the writer's root rule: a private directory, not a final symlink (`requireGateRoot` in `ownership.ts`, over the writer's `privatePath`).
   - The gate must be writable for publication's rename and link (`effects_gate_not_writable`). Only the gate needs write access: the rename and link stay inside it. Requiring its parent writable as well would refuse a gate mounted at a volume root under a read-only parent, so the parent is not checked.
   - The dev migration first checks that its state directory is writable (`development_state_unwritable`).
3. **Preflight shares the writer's witness reconciliation.** The writer's witness-to-intent reconciliation is now `reconcileWitnesses` in `ownership.ts`, which `ExternalGate.check` calls. `requireGateWitnesses` keeps its own rule for which intents must have a witness, then runs the full reconciliation, so the bind and activation preflight refuse any journal the writer would.
4. **Only a trusted bind names the gate.**
   - The packaged command refuses an unbound target (`claim_location_unbound`) and never binds. A binding it made could name a copy while the earlier writer drains elsewhere.
   - The trusted bind (`bindEarlierClaimLocation`) now also accepts a deployment whose target has no retained deployment, with the same checks and the operator's exit confirmation. Before, only a writer's first apply bound such a target.
   - `migrateDevEffects` binds a fresh state's gate that way: setup created it and the runner is stopped.
   - `switchEffectsDeployment` takes the gate the caller will publish to (`claimRoot`) and refuses `claim_location_changed` under the target lock, before recording the switch or any retirement.
5. **The order.** Lock, then the database probe, then the checks, then the configurations, then the fence, then the switch, then publication.

**Per finding:**

| Finding | Closed by |
| --- | --- |
| 1. A foreign or partial witness passed preflight | 3 |
| 2. A symlink gate spelling passed | 2 |
| 3. A binding arriving before the switch was caught only after commit | 4 |
| 4. An output in another target's gate | 1 |
| 5. A read-only destination found after the switch | 1, plus 2 for the gate and dev-state halves |
| 6. Two targets' outputs colliding | 1 |

The output-parent repoint race stays deferred, as before: a Low known issue at merge.

**Limit (packaged).** A packaged target whose earlier deployment is from after migration 0065 and has never applied has no binding. `upgradeRetainedApply` binds only retained deployments, so such a target has no packaged bind command, and the activation refuses it until its writer's first apply binds the gate. The function supports the bind; exposing it to operators belongs with task 11's packaged sequence.

**Tests.**

- RED-first wasn't practical: the output arguments were removed, so the new tests can't run against the old interface.
- Negative controls instead, each run against its regression and restored from a backup afterwards:
  - The in-transaction claim check, the full reconciliation in `requireGateWitnesses`, the gate-root rule and the unbound refusal each made their regression fail.
  - Removing the registered-gate comparison alone did not fail its test. The ancestor `activation.json` and `witnesses` scan also catches those directories, so the two rules cover each other.
- Obsolete and replaced:
  - "output destinations inside the gate or aliasing each other" became "a configuration directory inside a gate, or one that looks like a gate", which covers the gate, `witnesses/`, an unregistered gate, a missing directory and a symlinked alias.
  - "a dangling symlink at an output destination" became the rerun test of an already written configuration that the runner refuses (loose mode, then a dangling symlink).
  - "output names differing only in case" is gone, since the names are derived.
- Changed:
  - The blocked-switch test binds first and expects the configurations to be written before the fence.
  - The disable and interrupted-publication tests no longer expect the configurations to be absent.
  - The fresh-gate witness test binds before removing `witnesses/`.
  - The happy path checks the derived paths.
  - The process test uses the paths the result returns.
- New:
  - read-only configuration directory refused before the fence;
  - symlinked gate spelling refused;
  - foreign witness refused;
  - unbound packaged target refused, then activated after the trusted bind;
  - claim location changed between the checks and the switch, refused inside the switch with no switch or retirement recorded.

**Impact check.**

- **Callers of the changed seams.** Searched with `grep -rn "requireGateWitnesses(\|privateWitnesses(\|reconcileWitnesses(\|switchManualEffectsDeployment(\|switchEffectsDeployment(\|bindManualClaimLocation(\|bindEarlierClaimLocation(\|requireGateRoot(" src`:
  - `retained-apply.ts:38` and `dev/retained-grants.ts:36` call the bind only for retained deployments, so widening it changes nothing for them.
  - `dev/effects-migration.ts` is the new bind caller.
  - `cutover-bind.ts:61` is the bind's witness check, now with full reconciliation. That is stricter, but only to what its writer already requires.
  - `ownership.ts:236` is `ExternalGate.check`. Its logic is unchanged: the loop moved into `reconcileWitnesses`.
  - `review/cutover.ts:71` passes `claimRoot` through.
  - `effects-activation.ts` is the only caller passing it.
- **Readers.** `readDevState` reads the derived names. The CLI's removed flags appear nowhere else; `package.json` keeps the script.
- **Ordering.** The configurations moved before the fence. The fence's failure and the second write's failure remove what this invocation wrote. A rerun after a blocked switch reuses the recorded deployment, so it finds the same files.
- **Set and cleared.** The command never sets a claim location. Configuration files are cleared only by the invocation that wrote them, before its fence exists.
- **Events between calls.**
  - Between the writes and the fence: another invocation (refused by the lock), or the operator removing a file (a rerun writes it again).
  - Between the fence and the switch: a binding change, which the immutable table prevents and the switch would refuse anyway.
  - Between the switch and publication: an operator's disable (stands), or a gate repoint (refused before publishing).
  - A gate made read-only after the checks is a concurrent external change, under the round 4 bar.

Checks on the redesign: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The fast intake suite passed 1809 of 1809. The covering PG and process files (effects-activation, dev-effects-migration, pg and process effects-cutover, dev-retained-grants, pg/executor and process effects-activation) passed 83 of 83.

### Review round 6 (`1895fdde`, 2026-12-11)

Six blocking findings, sorted under Mitch's runtime-guard review bar: guard escapes block only on ordinary paths, and rarer routes become Low known issues. Four are fixed and two deferred.

**Review bar for round 7 (final):** only ordinary operator paths block. Rare storage, restore-copy and concurrent-external-change routes become Low known issues.

**Fixed:**

1. **An earlier writer could invalidate the witness check before the switch.** A writer draining after the checks could stop mid-witness, be reaped and release its claim, and the switch would then commit. Now `switchEffectsDeployment`, given the caller's `claimRoot`, reconciles that gate's journal again with `reconcileWitnesses`. This runs under the target lock, after the dispatch and host-claim checks and before any retirement or switch is written, and refuses with `claim_location_witnesses_refused`. Regression: a partial witness written between the checks and the switch is refused, with the fence kept and no switch or retirement recorded.
3. **The dev migration could write an `app.json` its own reader rejects.** With `retained/` symlinked to another volume, the command returns resolved paths, which the reader refuses. The migration now stores the state's own `retained/<name>` spellings, after checking each resolves to the file the command wrote (`development_state_paths_changed` otherwise). It then validates the proposed state with the reader's own checks (`parseDevState`, split out of `readDevState`) before replacing `app.json`. Regression: a dev state whose `retained/` was moved to another volume and symlinked migrates, its reader accepts the result, and a rerun reports `current`.
4. **Configurations the command writes skipped the runner's size check.** A compact earlier config near 16 KiB exceeds the limit once `verifyOnly` is added. Both exact serialisations now pass `parseRunnerConfig` (split out of `readRunnerConfig`: the reader's byte limit and parse checks) before either is written (`effects_runner_configuration_invalid`). Regression: an earlier config 10 bytes under the limit, whose verify-only config is over it, is refused before anything is written, with no fence.
6. **The gate-directory regression didn't prove its claim.** That test now snapshots the other gate's root and `witnesses/` before and after each refused invocation.

**Deferred** (Low known issues to register at merge, with the output-parent race above):

- **#2: the dev migration can bind a claim in the wrong database.** If the pool reaches a restored copy of a fresh, unbound dev database, the migration binds the copy's claim before the command's database identity check refuses. This needs a restored copy and a mispointed pool. Fix: move the dev-only bind behind the shared database and deployment checks, under the activation lock. Registered as #680, related to #626.
- **#5: gate writability doesn't prove hard links.** On a filesystem that renames but refuses hard links, publication moves the predecessor aside after the switch and can neither link the `/3` activation nor restore the predecessor. This depends on the storage. Fix: prove the exclusive link with scratch names in the gate before the fence. Registered as #681.

**RED.**
- The partial-witness test and the 16 KiB test failed with "the activation was not refused".
- The symlinked-retained test failed with `invalid_dev_paths` from the reader after the migration had switched the target.
- The strengthened gate-directory test passed, as the code already wrote nothing there.
- An earlier version of the symlinked test built the state from realpath'd paths, which the reader never accepts. It also left its fixture undisposed when setup failed, so the test file hung until its time limit. The helper now disposes the fixture when its own setup fails.

**Impact check.**

- **`parseRunnerConfig`** is a split of `readRunnerConfig` with the same checks in the same order. Every caller of `readRunnerConfig` (`grep -rn "readRunnerConfig(" src`: the runner, the dev state, the bind wrapper, the upgrade step and the activation) is unaffected. The activation is its only direct caller.
- **`parseDevState`** is a split of `readDevState`, which keeps its root and file checks. The migration is its only direct caller.
- **The switch's reconciliation** runs only when `claimRoot` is given, and only the activation passes it. Callers searched with `grep -rn "switchManualEffectsDeployment(\|switchEffectsDeployment(" src`: `review/cutover.ts:71` (passes it through) and `operations/effects-activation.ts` (passes it).
  - It runs under the target lock, which the writer doesn't take, so a writer could still write between it and the commit. That is the concurrent route the round 7 bar treats as Low. A writer holding the host claim already blocks the switch.
- **Ordering.**
  - The output validation runs before the first write and so before the fence.
  - The dev state checks run after the switch, as before, since the `/3` deployment id names the files. A state the reader refuses leaves `app.json` as it was, and a rerun finds the recorded deployment.
- **Set and cleared.** No new stored state.

Checks on the fixes: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The covering PG and process files (effects-activation, dev-effects-migration, pg and process effects-cutover, dev-retained-grants, pg/executor and process effects-activation) passed 86 of 86. The fast intake suite passed 1807 of 1810. The failures were in `tests/agent-child-lifecycle.test.ts`, which imports only `agents/` and `research/` code that this branch doesn't change: two failed in the suite, and one different test failed in each of two runs of that file alone. Four distinct child-process timing tests failed across the three runs.

### Review round 7 (`aee5d86c`, 2026-12-11)

Three blocking findings, all on ordinary operator paths, all fixed.

1. **A same-database login copied into another role's field passed.** The advisory-lock probe proves only the database. Each login must now also hold its purpose's runtime grants, checked on the probe's own session before anything is written (`effects_runner_role_mismatch`).
   - The lists (`RUNTIME_GRANTS` in `effects-activation.ts`) come from the provisioning grants: `review/grants.ts`'s `grantManual`, over `execution/grants.ts`'s `grantExecutor` and `operations/grants.ts`'s `grantProjection`.
   - The runner needs UPDATE on `manual_dispatch.state` and `safe_code`, `outbox.acked_at` and `ui_stream.head`, INSERT on `ui_event`, and SELECT on the cutover tables and `executor_supported_intent`.
   - Apply needs INSERT on the stock, attachment and supported journals, `executor_supported_conflict` and `executor_target_claim`, UPDATE on `target.revision`, `executor_run.id` and `executor_guard.active_run`, and SELECT on the cutover tables.
   - The scheduler needs USAGE and CREATE on its DBOS `dbos` schema, or CREATE on the database before its first start creates it.
   - A table the database doesn't have yet is skipped. Each list holds a privilege the other roles lack.
   - Regression: four same-database swaps (apply as runner, runner as apply, runner as scheduler, scheduler as apply) are each refused, with no fence and no configuration written.
2. **A read-only `witnesses/` passed.** The gate and its `witnesses/` must now both be writable and searchable before the fence (`effects_gate_not_writable`). The writer creates `writer/` in the gate and writes each witness before its send. Regression: `witnesses/` at `0500` is refused with no fence, which holds when the tests run as non-root.
3. **The wrong-volume regression didn't prove the rejected gates were untouched.** It now snapshots each rejected gate's entries and file bytes immediately before and after its own invocation, while that gate is in place: the copy elsewhere, and the other volume at the bound path.

**Other permissions the switched writer or verify-only runner need at start or first write:**

- **Database:** the runner, apply and scheduler logins' grants are checked as above. The verify-only runner uses the same logins. The SELECTs the earlier runner already exercises on every dispatch are not listed one by one; the earlier runner running at all shows them.
- **Gate:** checked. The root is a private directory owned by this process's user, not a final symlink. The activation is private. Every witness is a private file owned by this user. The gate and `witnesses/` are writable and searchable.
  - The writer and the runner's config reader require files owned by their own user (`privatePath`, `readRunnerConfig`). The command therefore runs as the runners' user, or the ownership checks refuse it before the fence.
  - The configurations it writes are `0600` and owned by that user, so the runners can read them.
- **Configuration directory:** writing first proves it.
- **Media blob root:** not checked; listed. It is copied unchanged from the configuration the earlier runner runs with, and `BlobStore.initialize` refuses a wrong root at the first media read.
- **Credential and protected origins:** not checked; listed, as in round 4.

**RED.** The role-swap and `0500` tests failed with "the activation was not refused". The strengthened wrong-volume test passed, as the code already left both gates alone.

**Impact check.**

- **What changed.** Only `operations/effects-activation.ts` changed among the shared modules; no shared execution, review or dev code changed.
  - `requireRunnerDatabase` now runs a grant query on each probe session, after the identity probe.
  - The gate writability check now covers `witnesses/` and needs search as well as write.
- **Siblings.** Searched with `grep -rn "requireRunnerDatabase\|effects_gate_not_writable" src`: both are used only in this module.
- **Ordering.** The grant check runs before the database reads that plan the activation. The writability check runs before the configurations are written, so both precede the fence.
- **Set and cleared.** No new state.
- **Events between calls.** A grant revoked or a permission changed after the checks is a concurrent external change, Low under the round 7 bar.

Checks on the fixes: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The covering PG and process files passed 88 of 88: pg effects-activation and dev-effects-migration (31), and pg and process effects-cutover, dev-retained-grants, pg/executor and process effects-activation (57). The fast suite wasn't rerun: no shared code changed, only the activation module, its test and docs.

### Review round 8 (`63bdd1ad`, 2026-12-11)

Two blocking findings, both fixed.

1. **The role preflight missed the attachment effect and verification inserts.** The cause was the class, not the case: the preflight's list was a hand-made copy of the provisioning grants. Now one source serves both.
   - `grantExecutor`, `grantProjection` and `grantManual` are now data: `executorGrantPlan`, `projectionGrantPlan` and `manualGrantPlan`. Each returns its list of GRANT statements, with the same relation guards, and `applyGrantPlan` (`db/grant-plan.ts`) applies them.
   - The preflight's `RUNTIME_PRIVILEGES` is `requiredPrivileges(manualGrantPlan('runner' | 'apply'))`, checked with `has_table_privilege`, `has_column_privilege`, `has_sequence_privilege` and `has_schema_privilege`. A statement provisioning skips, because a migration hasn't created its relation, is skipped here too.
   - "A privilege only this role holds" follows from the plans: the runner's UPDATE on `manual_dispatch`, apply's journal inserts.
   - The scheduler has no grant function. A packaged scheduler is provisioned outside the code, so its check stays DBOS's own requirement.
   - Regressions:
     - An apply login missing only INSERT on `executor_attachment_effect` is refused before any configuration or fence.
     - The preflight list equals what the catalog shows provisioning granted the fixture's runner and apply roles, and each list holds a privilege the other lacks.
2. **The disabled-command test missed in-place witness changes.** `activationState` now records each witness's bytes, not only its name, so every test using it, the disabled one included, sees an in-place rewrite. The dev tests' database snapshot now includes `executor_target_claim`, so the disabled dev test would catch a bind moved ahead of the guard.

**RED.** The revoke test failed with "the activation was not refused" while the preflight still used the hand-written list. The equality and snapshot tests passed: they guard the design.

**Impact check: what the grant functions grant must not change.**

- **Callers.** Searched with `grep -rn "grantManual(\|grantExecutor(\|grantProjection(" src tests`:
  - `src/processing/grants.ts:151`;
  - `src/operations/deployment-provision.ts:27`;
  - `src/operations/retained-apply.ts:15,16`;
  - `src/review/grants.ts` (now through the plans);
  - `src/dev/readonly-setup.ts:45,52`;
  - `src/dev/setup.ts:77,180,188`;
  - `tests/support/manual.ts:232`;
  - `tests/support/dev-legacy.ts:28`;
  - `tests/support/question-figures.ts:135`;
  - `tests/qualification/media-load.ts:62`;
  - `tests/process/figure-renders.test.ts:357`;
  - and the pg tests media-busy-decoder, media-renditions, dev-retained-grants, executor, media-backfill, evidence-observations, header-work, media-image-selection, header-stage-counts, designation and media.
  - Every caller keeps the same signature and the same role validation (`invalid_runtime_role`).
- **Parity, checked directly.** A temporary pg test, run once and not committed, granted two fresh roles in one migrated database with media tables. One role got the functions as they were at `63bdd1ad`, the other the plan-based functions. The test compared their catalog grants (`aclexplode` over tables, sequences, columns and the schema) for `grantManual` api, runner and apply, `grantExecutor` approval, apply and delivery, and `grantProjection`. All seven were identical.
- **Ordering.** Statements are applied one by one instead of in a few multi-statement queries. Grants commute, and each relation guard is checked just before its statement, as the functions checked theirs.

Checks: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The fast intake suite passed 1809 of 1809. The covering files (pg effects-activation and dev-effects-migration, pg and process effects-cutover, dev-retained-grants, pg/executor and process effects-activation) and the grant callers' pg tests (designation, header-work, header-stage-counts, evidence-observations, media, media-renditions, media-busy-decoder, media-backfill and media-image-selection) passed 152 of 177 with none failing. The other 25 are media tests skipped without the decoder image; their grant calls go through `grantProjection`, which the parity check covered.

### Review round 9 (`63210908`, 2026-12-11)

Two blocking findings and one non-blocking finding, all fixed.

1. **A rotated scheduler login with schema grants but no table grants passed.** Once the `dbos` schema exists, the scheduler login now needs what the pinned DBOS (5.4.0) grants a non-owner role in `getDbosSchemaPermissionsSql`: USAGE on the schema; SELECT, INSERT, UPDATE and DELETE on every table; SELECT on every view; USAGE on every sequence; and EXECUTE on every function. Every start updates `workflow_status`.
   - CREATE on the schema is no longer required. A non-owner given DBOS's own grants doesn't hold it, so the earlier check would have refused a correctly rotated role.
   - Before the first start, CREATE on the database is still required, as a separate case.
   - Regression: a scheduler login with USAGE and CREATE on `dbos` but no table grants is refused with `effects_runner_role_mismatch`, with no fence and no configuration written.
2. **A maintenance login in a runtime field passed.** `runtimeIdentity` now reads each runtime login's `current_user` on its probe session and refuses it with `effects_runner_role_refused` when any of these holds:
   - it isn't named as provisioning names runtime roles (`RUNTIME_ROLE`, exported from `db/grant-plan.ts`, the pattern `applyGrantPlan` enforces);
   - it is a superuser, can create roles or databases, or bypasses row security;
   - it is a member of the owner of the database, the public schema or any public relation.
   - The runner and apply logins must also differ.
   - Nothing records which role is provisioned for which field. The role grants themselves identify the field, together with the name pattern, the absence of elevated authority and distinct identities.
   - Regression: the fixture's owner URL in each of the three runtime fields is refused, with no fence and no configuration written.
3. **The documented command wasn't reachable from the workspace root.** Root `package.json` now delegates `apply:activate-effects`, as it does `apply:designate`. The disabled regression now runs the public command (`pnpm --silent apply:activate-effects` from the workspace root) and checks its one JSON refusal line.

**Found while fixing.**

- The scheduler query first named the schema as a `'dbos'::regnamespace` literal. Postgres resolves that when it plans the query, so the query failed on a database where the schema doesn't exist yet, even though that branch never runs. Every fixture without a real scheduler start was then refused as unreachable. It uses `to_regnamespace('dbos')` now.
- `AND` doesn't order its operands, so `has_sequence_privilege` ran on tables. A `CASE` now limits it to sequences.
- Both were checked by running the query against a scratch `dbos` schema holding a table, a view, a sequence and a function: true for its owner, false for a login with only schema USAGE.
- The root delegate first ran the inner `pnpm --filter` without `--silent`, so pnpm echoed the command line, arguments included, and the disabled test's "no path in the output" assertion failed. The delegate passes `--silent` now.

**RED.**
- The disabled test failed with no JSON line, because there was no root delegate.
- The maintenance-login and scheduler tests failed with "the activation was not refused".

**Impact check.**

- **What changed.** Only `operations/effects-activation.ts`, the exported `RUNTIME_ROLE` constant in `db/grant-plan.ts` (no behaviour change) and the root `package.json` changed. No shared runtime code changed.
- **Readers of the scheduler check.** Searched with `grep -rn "holdsRuntimeGrants\|runtimeIdentity\|RUNTIME_ROLE" src`: `RUNTIME_ROLE` is used in `applyGrantPlan` and the activation; the other two only in the activation.
- **Siblings.** Every fixture and dev role is created `intake_<uuid>` with `NOSUPERUSER NOCREATEDB NOCREATEROLE` (`tests/support/manual.ts`, `dev/setup.ts`), so none is refused.
- **Ordering.** Identity runs on each probe session after the database probe and before the grant check. The runner and apply comparison follows all three probes. All of it precedes every read that plans the activation, and therefore the configurations and the fence.
- **Set and cleared.** No new state.

Checks: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The covering PG and process files (pg effects-activation and dev-effects-migration, pg and process effects-cutover, dev-retained-grants, pg/executor and process effects-activation) passed 92 of 92. The fast suite wasn't rerun: the only shared-code change exports an existing constant.

### Review round 10 (`a9467747`, 2026-12-11)

**Stopping decision (Claude's, relayed by the coordinator).** Preflight completeness against operator misconfiguration is open-ended. After this round, one confirmation round is scoped to these fixes. Any further preflight gap becomes a Low known issue: task 11 runs the real command end to end, which is where the remaining provisioning shapes meet the real runtime.

**Fixed:**

1. **An empty or half-migrated `dbos` schema passed.** If DBOS 5.4.0 finds no version table (`dbos.dbos_migrations`, read by `getCurrentSysDBVersion` in `sysdb_migrations/migration_runner.js`), it migrates the schema from the start and creates its tables. With the schema present but that table missing, the scheduler login now needs CREATE on the schema. Regression: an empty precreated `dbos` schema with a USAGE-only scheduler login is refused before the fence.
3. **The blocked-switch test didn't establish that the configurations precede the fence.** A test-only `beforeFence` hook now runs once the configurations are written, just before the fence. The test reads both there through the runner's own reader and sees no cutover row, then checks they remain after the blocked switch.
4. **The dual-failure test didn't prove the restore was tried.** Publication and restore now have separate fault spies. The test asserts publication is tried first, on `activation.json`, and then the restore links the deployment's aside back to `activation.json`. It passed on the existing code: it proves the behaviour rather than finding a defect.

**Deferred** (a Low known issue to register at merge, with the others above):

- **#2: a runtime login whose role or connection `search_path` omits `public`.** Preflight looks relations up as `public.*`, but the runners use unqualified names, so such a login passes and then fails at the first unqualified query. The fix is to check on the probe sessions that unqualified runtime names resolve to the `public` relations, or to set the search path explicitly in both. Registered as #682.
- **A `dbos` schema whose version table is behind the pinned DBOS.** DBOS would run the remaining migrations, which may need CREATE. Preflight doesn't compare the version with the required migration count. This falls under the stopping decision above.

**RED.** The blocked-switch test failed because the hook never ran (`atFence` undefined). The empty-schema test failed with "the activation was not refused".

**Impact check.**

- **Code changed.** Only `operations/effects-activation.ts`, in two places:
  - one more clause in the scheduler's existing-schema branch;
  - a test-only hook, called once per invocation between the configuration writes and the fence and absent in production.
- **Siblings.** Searched with `grep -rn "beforeFence\|dbos_migrations" src`: the hook is used only in the module, and the table name only in the scheduler check.
- **Ordering.** The configuration writes and the fence keep their order; the hook sits between them. The scheduler check still runs on the probe session, before any write.

Checks: typecheck, lint:readability, lint:unused, format:check, lint:markdown, test:known-issues and `git diff --check` pass. The covering PG and process files passed 93 of 93. The fast suite wasn't rerun: no shared code changed.

### Test placement after #652

`main` now places intake tests by kind, tier and area (#652). Merging it moved this task's three test files, classified by `intake-server/TESTING.md`'s rules:

| Was | Now | Why |
| --- | --- | --- |
| `tests/pg/effects-activation.test.ts` | `tests/functional/pg/operations/effects-activation.test.ts` | It drives the HTTP app through the cutover helpers and runs the `apply:activate-effects` main program; it covers `src/operations` |
| `tests/pg/dev-effects-migration.test.ts` | `tests/functional/pg/dev/dev-effects-migration.test.ts` | It drives the HTTP app through the same helpers; it covers `src/dev` |
| `tests/process/effects-activation.test.ts` | `tests/system/process/operations/effects-activation.test.ts` | It starts real runner processes, as its sibling `system/process/execution/effects-cutover.test.ts` does |

Earlier review rounds above name the files by their paths at the time. The disabled-command test now finds the workspace root through `tests/support/paths.ts`'s `PACKAGE_ROOT` instead of counting its own depth.

### RED (16.2)

All ten PG tests and the process test failed on their assertions against stubs that threw `not_implemented` (the shipped command printed `code":"failed"` instead of `effects_activation_disabled`; the `/2` dev state expected `invalid_dev_profile`).

### Open items

- #626: a retained deployment whose writer stopped before an unsent create's witness can never bind its gate or switch (16.1).
- #679 (Low): a configuration directory replaced by a symlink mid-command can redirect a runner configuration into a gate's `witnesses/` (round 3).
- #680 (Low): the dev migration can bind a claim location in a restored copy of a fresh dev database, through a mispointed pool, before the identity check (round 6).
- #681 (Low): a gate on a filesystem that refuses hard links is left without an activation after the switch (round 6).
- #682 (Low): a runtime login whose `search_path` omits `public` passes preflight and fails the runners' unqualified queries (round 10).
- #683 (Low): a scheduler login with USAGE and CREATE on an empty precreated `dbos` schema but no CREATE on the database passes preflight; DBOS 5.4.0's first migration, `CREATE SCHEMA IF NOT EXISTS "dbos"`, needs CREATE on the database even when the schema exists (round 11, deferred under round 10's stopping decision).

Each `TODO(#n)` sits at its one code site: #679, #681, #682 and #683 in `operations/effects-activation.ts`, #680 in `dev/effects-migration.ts`. The command ships disabled until task 11, so none is reachable yet.

## Task 17 (PR-G2c2): drain fence and completion check

### Boundaries that create or requeue a `/3` attempt (17.1)

Mapped on `main` at `c799fb60`, by searching `createSessionAttempt(`, `createAttempt(`, `queueJob(`, `queueSessionResume(`, `setSessionState(` with `'queued'` and raw `session_state='queued'` writes in `intake-server/src`. Every match is listed; a `/3` configuration seals `/6` inputs, so the `/7` paths can't create a `/3` attempt.

| Boundary | Where | Fence |
| --- | --- | --- |
| Examine trigger's new lead | `processing/examine-trigger.ts`, `triggerExamine`'s `createSessionAttempt` | Skips the batch, which stays without a lead; an existing lead still gets its evidence notice, which stays pending |
| `onLeadIdentity`'s successors | `processing/stable-identity.ts`, the `/6` path's `queueJob` | Returns `waiting` before the settings read, as with no provider on; revision notices to live successors are still written |
| Start | `processing/commands.ts`, `startProcessing`'s `queueJob` | Refused `vm_agent_draining` (409) before the first write |
| Replacement | `processing/session-replacement.ts`, `replaceSession`'s `createSessionAttempt` | Refused `vm_agent_draining` before the first write |
| Answer and dependency continuations | `processing/answers.ts:283`, `processing/continuations.ts:69` (`createAttempt`) | Session profiles never take them (`createAttempt` refuses an answer or dependencies for a session profile); the backstop below covers them anyway |
| Any `/3` attempt | `processing/session-attempts.ts`, `createSessionAttempt` | Refuses as the last check; the boundaries above refuse first |
| `/7` lots and groups | `processing/match/start.ts`, `processing/match/queue.ts`, `processing/lot-claim.ts` | Not reachable on `/3`: `requireStageInputs` refuses `/3` |
| Resume sweep and the wake on a new inbox item | `agents/session/session-runner.ts`, `queueSessionResume`, called only by `wakePendingSessions` (`agents/session/session-execution.ts`) | Returns without queueing; the item stays pending |
| Resume sweep's queued scan | `wakePendingSessions` | Still wakes a queued, unparked `/3` session: that is the drain; skips a parked one |
| Settlement: unstarted turn | `runSessionTurn`'s `settle`, `requeueUnstartedTurn` | Parked (`unstarted`), turn count put back |
| Settlement: provider admission retry | `settle`, `requeueStartupTimeout` | Parked (`startup_timeout`), its count kept |
| Settlement: unread inbox | `settle`, `pending > 0` | Settles `waiting_input` or `finished`; items stay pending |
| Settlement: owed continuation | `settle`, `turnOwed` | Settles without it; the modes stay unspent. `/6` inputs never apply a mode, so a `/3` attempt can't reach it today |
| Claim: paused or archived batch | `runSessionTurn`'s claim | Parked (`paused`, `archived`) |
| Claim: Inventory gate | the claim's `claimGate`, `agents/session/claim-gate.ts` | Parked (`inventory_gate`) |
| Claim: paired-profile wait, slot wait | the claim | Left queued and claimable |
| Group, Match and identity waits | the claim | `/7` only |

### Decisions the task left open

- **Where the operator reads the completion check.** In the drain worker's log: `vm_agent_drain_waiting` with the running, queued, held-slot and held-lane counts each time they change, then `vm_agent_drain_complete`. A switched start that refuses logs `vm_agent_drain_incomplete` with the same counts and names `INTAKE_VM_AGENT_DRAIN`, then stops with that code. Counts only; no ids or text.
- **When the parking pass runs.** On every session worker supervisor pass while the actor's fence is set and the worker runs `/3`, before `wakePendingSessions`, so its first run is the worker's first pass after start. It parks paused and archived batches' queued `/3` attempts and Inventory attempts whose gate is shut, each decided again under its batch row's `FOR NO KEY UPDATE` lock (the claim's `FOR SHARE`, pause's `FOR UPDATE` and archive's row update all conflict with it) and the session row's lock. A failed pass logs `vm_agent_drain_pass_retrying` and runs again next pass.
- **Where the switched worker's check runs.** After `requireFreeCapacity` and `interruptRunningSessions`, before the tool server, DBOS, claims, wakes or sweeps. Placing it after the interruption lets a `/3` session a crash left `running` without a slot settle, instead of blocking the drain forever; both steps only settle retained work and start none.
- **Retained queued attempts keep running.** The resume sweep's queued scan still wakes a queued, unparked `/3` attempt under the fence: that run is the drain. The fence stops new queueing, not the queue already there. A turn claimed under the fence runs with its inbox withheld (review round 1).
- **The drain needs `/3`.** `INTAKE_VM_AGENT_DRAIN=true` with any profile other than `shared-vm-agent/3` refuses (`unsupported_vm_agent_drain`), and the API with the setting on and no database refuses (`vm_agent_drain_database_required`). Only `true`, `false` or unset are accepted by the server (`invalid_vm_agent_drain`); the launcher takes its usual switch values and passes `true` or nothing.
- **Refusal text.** Start and replacement under the fence return 409 `vm_agent_draining` with "Agents are finishing their current work before an upgrade. Start this again once it is done." The eligibility read is unchanged; task 18 owns the UI pointer.

### Departures from the plan

- **Constant injection in process tests.** The children are real entry points, so they can't take `enabled: true`. A preload (`tests/support/workers/drain-enabled-build.ts`, a `module.registerHooks` load hook) replaces `src/agents/drain-build.ts` with the constant `true`, and nothing else; the shipped-build regression starts the same children without it.
- **The worker's admission check is in `session-worker-main.ts`,** not `agents/worker.ts`: that file only holds the lock helpers, and the startup order the check must sit in lives in the entry point.
- **`cutoverPhase` landed with the RED commit,** as the tests' contract; its unit test passed in RED. Every other part failed in RED.
- **Tests live under `tests/functional/pg/agents/`:** the scenario test archives a batch over HTTP, and the sequence test edits, removes and restores lots through it.
- **The sequence test can't inject inside the settle transaction.** Its events land at the claim, at the provider send, between every tool call and between turns. Settlement's requeue decisions and the fence setter are ordered by the drain key's advisory lock, which a single connection can't interleave; the scenario tests cover each settlement branch under the fence. Restarts are modelled as the fence being set or not; the process tests cover real restarts.

### Adversarial pass (on `2b6c9c9b`)

What each part does, and what was tried against it:

- **Fence setter against every boundary.** Each boundary reads the fence holding the drain key shared to its commit (Start and replacement as their command's first step, the trigger after locking the lead row, `onLeadIdentity` before the settings read, `queueSessionResume` after the batch share lock, the claim after the batch share lock, settlement after the session lock, `createSessionAttempt` last). The setter takes the key exclusively and holds no other lock, so it can't deadlock with them and lands only between their transactions. Gaps tried: fence set between a claim's commit and its settle (settle reads it and doesn't requeue); between the resume sweep's queued scan and the workflow's claim (the claim still runs a retained attempt, or refuses a parked one); between a Start's capture lock and its insert (the setter waits).
- **Claim parking.** Tried: a parked attempt whose attempt is then cancelled (`settleCancelledIdleSessions` settles it `cancelled`; the mark stays and counts for nothing); a cancelled or superseded attempt on a paused batch (not parked, so the claim's own cancellation still settles it); unpause after parking (stays parked, regression test).
- **Parking pass.** Each candidate is decided again under its batch row (`FOR NO KEY UPDATE`, which the claim's `FOR SHARE`, pause's `FOR UPDATE` and archive's update all wait on) and the session row, so a claim that won leaves the session `running` and the pass skips it. Found and accepted: an Inventory attempt whose Research or Images result lands just after the pass decided the gate shut is parked though it could now run. That is the plan's outcome for a gated Inventory under the drain, and task 18 restarts it on `/4`.
- **Settlement.** Every branch that set `queued` reads the fence first; unstarted and admission-timeout turns are put back then parked only when the put-back left them `queued` (a cancellation since stays a cancellation).
- **Completion and admission.** The check counts actor-wide through `command.actor_id`. Tried: a `cancelling` session with an unconfirmed reap and a held slot (incomplete until freed); a crash-left `running` session with no slot (the worker's `interruptRunningSessions` runs before the check, so it doesn't block forever); a fresh actor on each role's pool (admits).
- **Not covered, out of scope:** a mixed launch (a `/4` API beside a `/3` worker, or a drain API started while a switched worker is past its check) can create `/3` work after admission; `pnpm dev` starts both children with one profile, so a normal launch can't reach it.
- **Sequence test checks.** Mutation runs on this commit: removing the settle `pending` fence failed seed 6 of 12; removing the claim's parked check failed seed 3 of 12. Both restored from a backup copy. Added after review of the generator: a cancelled attempt's session counted as claimable at the fence (fixed in the oracle with one `claimable` rule) and chat to an archived batch, which Review refuses (now recorded, not thrown). The inbox-loss invariant was added in this pass; no new event types were needed.

### Checks (17.4)

On `2b6c9c9b`, with the disposable test PostgreSQL (`bench-intake-test-pg`):

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite): passed. `pnpm test:dev` (launcher): 443 passed.
- PG, individually: `vm-agent-drain.test.ts` (18), `vm-agent-drain-sequence.test.ts` (8 seeds by default; a 12-seed search passed), `examine-trigger`, `session-slots`, `stable-identity`, `session-replacement`, `startup-timeouts`, `turn-capacity`: 72 passed.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`: 4 passed.
- Not run locally: the full PG and process tiers, left to CI.

### Follow-ups

- **Docs for the setting** (`docs/development.md`, `.env.example`): deferred to task 11. The setting refuses on this build, so documenting it now would point operators at a refusal.
- **`pnpm dev` second launch** ("Drain then switch", serving `/4`): task 11, as the plan says.

### Review round 1 (Codex, on `b4778cb5`)

Scope and bar as agreed for task 17: the `/3` drain phase on a `/3` worker of this build; blocking is what a normal `pnpm dev` drain reaches. Four blocking findings and two non-blocking, all fixed here.

1. **Blocking: a turn claimed after the fence could read and acknowledge pending chat.** Fixed by deciding at the claim, under the drain key's shared lock, whether the turn's inbox is withheld, and storing that (`agent_session_drain_turn`, design state table row added first): `runSessionTurn` (`session-runner.ts`) records it with `withholdTurnInbox` and carries `inboxWithheld` on the turn, so `turnPending` gives the first prompt and the opening recheck no count and `nextDelivery` gives nothing; the tool server's `principalPending` and `read_inbox` (`tools/handlers.ts`) read `turnInboxWithheld` and return no items and no count, acknowledging nothing. A turn claimed before the fence keeps today's delivery to its end, the fence set mid-turn included. Regressions: a fenced resumed turn that calls the real `read_inbox` from the start and again acknowledging up to the last seq (items sent before the fence, after it and mid-turn all stay pending, the cursor stays 0); the control, a turn claimed before the fence with the fence set mid-turn, reads and acknowledges both.
   - **Decided, then reverted in the same round:** skipping a fenced resume as "withdrawn" when its inbox is withheld. A resume is also queued for an interrupted turn, which must still run, and the claim can't tell the two apart; the turn runs with its inbox withheld instead ("You have 0 new inbox item(s)"), which is the drain.
   - **Stored, not derived:** neither the fence's `set_at` nor any claim timestamp orders the claim against the fence; only the advisory lock does, so the decision is recorded where it is made.
2. **Blocking: the parking pass could park an attempt whose Resume committed first.** `parkIfStranded` (`vm-drain.ts`) now locks the batch row in one statement and reads archived and paused in a fresh statement under the lock, as the claim does. Regression: a competing transaction running Resume's statements (`setBatchPause`: the batch `FOR UPDATE`, then the pause row's delete) held open until `pg_blocking_pids` shows the pass waiting on it; after the commit the pass parks nothing and the attempt stays queued.
3. **Blocking: the sequence test couldn't see a forbidden delivery, and seeds didn't replay.** The driver now records each turn's prompt count, live deliveries, every tool result's items and pending count, and the lineage cursor before and after the turn, and fails if a turn claimed after the fence was given or acknowledged anything. The loss check tracks inbox item IDs, not a row count. Every seeded choice picks from rows ordered by stable logical names (batch, stage, lot label, attempt number), not UUIDs; `VM_DRAIN_SEQUENCE_TRACE=1` prints the sequence of a passing seed, so a replay can be compared.
4. **Blocking: the startup tests didn't show the worker setting the fence.** New process test: the enabled drain worker started first on an unfenced actor writes the fence (`set_by='worker'`) before its first claim, shown by that claim finding it (its turn's inbox withheld); restarted with the setting off while a queued `/3` attempt is retained, the worker still runs that attempt under the fence, leaves chat to the finished session pending with no turn queued, and the fence stays the worker's. The PG test that claimed "whichever child starts first" now covers both setter orders and is named for what it checks; the off/no-fence control now calls replacement.

- **Medium: a failed worker fence write could leave shutdown waiting on the lock's client.** `session-worker-main.ts` assigns `owner` and its loss handler right after the supervisor lock, before `enterDrain`.
- **Low: leadless batches could crowd out evidence notices for existing leads.** `candidates` (`examine-trigger.ts`) takes `leadless` and, when the fence is set for `/3`, filters batches without a lead before the 50-row limit. The filter reads the fence outside any lock; the transactional `drainFenced` check before a new lead stays, so a fence set after the read still stops the lead. No dedicated regression: showing the crowding needs more than 50 quiet leadless batches beside a lead; the fenced-trigger scenario test and the sequence test's evidence events cover leadless batches still getting no lead and the lead still getting its notices.

#### Impact check before round 2

- **Readers of the withheld mark:** the claim (writes it), `turnPending` (first prompt and `openingChanged`), `nextDelivery`, the settle's acknowledgement of `accepted` (stays 0 when nothing is delivered), `principalPending` (the pending count in every tool result, including the photo fetch, capture edits and evidence sends at `handlers.ts` 672, 1117 and 2589) and `read_inbox`'s lineage branch. Retry paths: a startup-timeout retry and an interrupted resume are new claims of the same attempt; under the fence they find the mark from the earlier turn (`d.turn <= turn_count`), so they stay withheld; the mark is never cleared, matching the fence. A claim before the fence writes nothing, so the startup retry of a pre-fence turn claimed after the fence is withheld from then on, which the invariant requires.
- **Sibling search for inbox delivery:** `grep -rn "pendingSessionInbox(\|readSessionInbox(\|acknowledgeSessionInbox(\|deliverableInboxItem(\|groupPendingInbox(\|readGroupInbox(\|nextGroupDelivery(\|principalPending(" src`. Matches: `inbox.ts` 338, 414, 424 (inside `pendingSessionInbox`, `readSessionInbox`: covered through their callers); `handlers.ts` 672, 948–954, 978, 1117, 1152, 2589 (all through `principalPending`: applies), 3264 (`readGroupInbox`: `/7` only, `/3` never has a group, not applied), 3287 (`read_inbox`: applies); `lot-delivery.ts` 63, 96, 123, 170, 208 (wake and resume decisions and group acknowledgement, not delivery to a turn; the fence already stops `/3` wakes, not applied); `session-execution.ts` 142 (the resume sweep's scan, not delivery, not applied); `session-runner.ts` 960–961 (`turnPending`: applies), 1340, 1361 (`nextDelivery`: applies), 1717 (settle acknowledging delivered `accepted`: nothing is delivered when withheld), 1726–1727 (settle's requeue decision, already fenced). Reply-target lookups (`sessionInboxItem` at `handlers.ts` 1694 and 3202) validate an id the agent names and deliver nothing; a withheld turn never learns an id. `readSessionHistory` is an operator route.
- **Sibling search for lock-then-read:** `grep -rn "agent_batch_pause\|agentBatchPauses" src` and `grep -rn "FOR NO KEY UPDATE" src`. Matches: `lot-claim.ts` 84, `session-execution.ts` 108, 163, 262, `slots.ts` 137 and `continuation.ts` 380 are unlocked scans whose result each claim decides again; `vm-drain.ts` 237 is the pass's own unlocked candidate scan; `session-runner.ts` 1057 is the claim, already a fresh statement after its batch `FOR SHARE`; `vm-drain.ts` 260–266 is the fix. None other locks and reads in one statement.
- **What moved:** in the worker's start, `owner` and its error handler now run before `enterDrain`, so a throw from the fence write reaches cleanup with the lock's client owned; nothing else runs between them. In the trigger, the fence read moved before the candidate scan; the lead-creating transaction's own check is unchanged.
- **Where touched state is set and cleared:** `agent_session_drain_turn` is set only by the claim's transaction (the one that marks the turn `running`, under the drain key) and never cleared. The pause row is still set and cleared only by `pause.ts`; the pass only reads it.

#### Adversarial pass on the fixes

- **Fence set between a claim's commit and its first tool call:** the turn was claimed before the fence, has no mark, and keeps delivery; the scenario control covers it. Fence set before the claim but committed after the claim read it: impossible, the setter takes the key exclusively and the claim holds it shared to commit.
- **Two claims of one attempt under the fence (startup retry):** the second insert conflicts and keeps the first turn number; `turn <= turn_count` holds for both.
- **A withheld turn reads with `after_seq` above its cursor:** returns no items and writes no cursor, so a later `/7` upgrade still finds every item pending; regression covers it.
- **A withheld turn's tool results:** each reports 0 pending, so the agent isn't told to read an inbox it can't read.
- **Opening recheck:** both the claim and `openingChanged` use `turnPending`, so a withheld turn's opening never looks changed by chat arriving.
- **Parking pass with an archive committing first:** the archive's row update conflicts with `FOR NO KEY UPDATE`, and the fresh read sees `archived` as committed; the same holds for a Pause committing first (the pass then parks, which is right).
- **Trigger filter:** a fence set after the filter read lets a leadless batch through to the transactional check, which refuses; a fence read true makes leadless batches invisible, which only defers lead creation the fence forbids anyway.
- **Sequence test:** mutation on this round's code: making `inboxWithheld` false and removing the handler check failed seeds 1, 3, 5, 6 and 7 of 8 and the new scenario test; restored from a backup copy. Reverting `parkIfStranded` to the combined statement fails the competing-Resume test (below). No new event types were needed: the existing injections at the claim, around each tool call and between turns already reach the gaps these fixes close; live delivery is now taken at random after each tool call.

#### Checks on the round-1 fix commit

With the disposable test PostgreSQL (`bench-intake-test-pg`):

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite): 2,069 passed; `synthetic-lead.test.ts`'s random-sequence test timed out at 60 s while the PG files ran beside it and passed run alone.
- PG, individually: `vm-agent-drain.test.ts` (21), `vm-agent-drain-sequence.test.ts` (seeds 1–8, then a search over seeds 9–40), `examine-trigger`, `examine-lead`, `session-tools`, `session-slots`, `stable-identity`, `session-questions`, `session-continuation-groups`, `lot-groups`, `session-replacement`, `startup-timeouts`, `turn-capacity`, `send-gate-sequence`: passed. One group continuation case failed on a fixture HTTP request while the fast suite ran beside it, and the file passed run alone.
- Replay: seed 3 traced twice gave the same 41-line sequence.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`: 5 passed. Removing the worker's `enterDrain` call fails the new worker-first test (fence rows empty); restored from a backup copy.
- Not run locally: the full PG and process tiers, left to CI.

#### Deferred limits

None. Reverting the fenced-resume skip (finding 1) keeps the session view's resume prediction (`continuation.ts`), which calls the same `resumeWithdrawn`, in step with the claim.

### Review round 2 (Codex, on `f6852e9b`)

Round 2 confirmed round 1's fixes. Three blocking findings and one Medium, all fixed here.

1. **Blocking: a build without the drain still wrote drain state on a retained fence.** Rolling back from a switch-on build mid-drain leaves the fence set, and the worker went on parking and withholding. Both children now refuse to start as `vm_agent_drain_fence_unsupported` when `VM_AGENT_DRAIN_ENABLED` is false and the actor's fence is set (`refuseFenceWithoutDrain`, `vm-drain.ts`). The API checks after its schema check and before any drain branch or route (`main.ts`); the worker checks after its schema check and before the supervisor lock and recovery (`session-worker-main.ts`). The fence is neither ignored nor cleared. Both startup failure lists name the code. Regression (process): a queued `/3` session and a set fence, both children started on the shipped build with the setting unset; both exit 1 with the code, the API never reports ready, and the fence, parked, withheld-turn and slot rows and every session's state and turn count are unchanged. Recover-only starts (`pnpm agents:reap`) refuse too on such an actor, which is intended: their recovery would settle `/3` turns under a fence this build can't drain.
2. **Blocking: the sequence test could make a stranded queue look drained.** The fake scheduler is replaced by `SequenceScheduler`, which keeps each enqueued workflow's status as DBOS does (`ENQUEUED`, `PENDING` while it runs, then `SUCCESS` or `ERROR`; `getWorkflow` undefined for an ID never enqueued), with each behaviour cited to `session-execution.ts` (`liveWorkflow`, `wakePendingSessions`), `workers/delivery.ts` (`deliverCommand`'s identity checks) and `session-worker-main.ts` (the two registered workflows). A turn now runs only by running a scheduled workflow: a command the real `dispatchProcessingCommands` delivered (through `executeSessionCommand`, so the retained `/5` payload and outbox are checked) or a resume the real sweep enqueued. The new `dispatch` event and the final drain call the dispatcher; the final drain runs only what is enqueued, and steps `Date.now` a minute between passes so the sweep's wake bucket turns over. Each seed starts with a real Start whose first turn the dispatcher schedules and the setup runs (run, startup timeout or unstarted), so the fence can find a session with turns behind it and an ended workflow. A workflow whose claim refuses `session_not_queued` (a stale resume or a duplicate) ends in `ERROR`, as the worker's step does with retries off; seed 11 of the search first reached one. Seeded picks among scheduled workflows go by stable logical names: one Start's commands share a creation time, so the dispatcher sends them in command ID order.
3. **Blocking: the sequence test didn't read a fresh turn's prompt count.** `promptedInbox` (`tests/support/opening-prompt.ts`) decodes both forms `openingText` writes (the resumed sentence and the fresh JSON's `pending_inbox`) and throws on any other; the sequence driver records a throw as a violation. New PG test: a fresh `/3` turn with two pending chats, claimed under the fence, opens with `pending_inbox` 0; the unfenced control opens with 2.
4. **Medium: a duplicate claim could race a parked mark.** The claim (`runSessionTurn`, `session-runner.ts`) now locks the session row `FOR UPDATE` right after the batch's share lock and rereads state, turn count, startup timeouts and the provider conversation under it, before the parked check and every decision after it. Claims share the batch lock, so before this two claims of one queued attempt could both pass the parked check while one parked it. A claim whose unlocked read already shows the session running or cancelling (with a live attempt) refuses before the lock, as it did, so it never waits on a running turn's tool calls, which hold the row. Other states go on to the lock, so a stale claim of a waiting session in a paused batch still returns from the pause check as before (`session-continuation-groups.test.ts` caught a first version that refused every non-queued state). Regressions: a competing transaction doing a duplicate claim's park (batch shared, the session row, the mark) is held until `pg_blocking_pids` shows the claim waiting; after the commit the claim leaves the attempt parked, queued and unrun. Control: a claim of a running session whose row a tool call holds refuses `session_not_queued` without ever waiting.
   - **Decided:** the reviewer's settlement interleaving can't reach the transition, because a claim that read the session before the settlement committed sees `running` and refuses. The race is between two claims, which the regression shows.

- **Not changed:** the process test's resumed-turn fixture (`requeuedAfterTurn`) still sets `turn_count` by hand. That test checks that the worker writes the fence before its first claim; a real dispatched first turn, its ended workflow and the sweep's resume are now covered by the sequence test against the real dispatcher, sweep and command execution.

#### Impact check before round 3

- **Readers of the fence on a build without the drain:** `grep -rn "drainFenced(\|drainFenceSet(\|parkSession(\|withholdTurnInbox(\|parkStrandedAttempts(\|setDrainFence(\|enterDrain(\|refuseFenceWithoutDrain(\|requireDrainComplete(\|stampDrainCompleted(\|drainPass(\|VM_AGENT_DRAIN_ENABLED" src`. Matches: `main.ts` 165, 182, 186, 188 (phase, the new refusal, `enterDrain` and `requireDrainComplete`, both behind the phase, which a disabled build never enters); `examine-trigger.ts` 143, 181; `session-attempts.ts` 224, 241; `stable-identity.ts` 278; `vm-drain.ts` 74, 257, 286, 317, 335 (inside the helpers); `session-worker-main.ts` 165–166 (`drainPass`), 177, 241 (the refusal), 250, 316–317 (behind the phase), 547; `session-runner.ts` 641 (`queueSessionResume`), 1061–1064 (the claim's parking), 1229 (`withholdTurnInbox`), 1697–1710 (settlement's parking). With the fence set, every one of them in the API and the session worker is unreachable, since neither child starts; with no fence they read false and write nothing. The `/1` worker (`agents/worker-main.ts`) reaches `drainFenced` only for `/1`, which the fence never applies to.
- **Sibling search for the claim's lock:** `grep -rn "FOR UPDATE\|for('update'" src` on `agent_session`: `photo-release.ts` 14 and `outbox.ts` 21 (a running turn's appends), `handlers.ts` 937 (the capability check, running only), `session-runner.ts` 466 (interruption recovery, attempt first, no batch lock), 1043 (this fix), 1677 (settlement: batch shared, then the session row, the same order as the claim), and `parkIfStranded` (batch `FOR NO KEY UPDATE`, then the session). Every path that takes both locks takes the batch first; the tool-call paths take only the session row of a running session, which the claim's early refusal no longer waits on.
- **What moved:** the claim's session read moved from the unlocked join to a locked statement after the batch lock; the parked check, the fenced parking, the `queued` check and the slot claim now run after it. The superseded and cancelled settlement still runs from the locked state.
- **Sequence test:** `turn` and the final drain no longer run rows directly, so a seed's turns depend on the dispatcher's 10-command limit and the sweep's 50-row limit; neither is reached in these batches.
- **Set and cleared:** no new stored state. The refusal reads the fence and writes nothing.

#### Adversarial pass on the fixes

- **Fence set between the API's refusal check and its routes:** only an enabled build sets it, and an enabled build never refuses; a mixed launch of two builds against one database stays out of scope, as recorded in round 0.
- **Duplicate claims both reading `queued`:** the second waits on the first's session lock and rereads the parked mark and the state; if the first ran, the second sees `running` and refuses; if it parked, the second returns parked.
- **A stale read of `running` while a settlement puts the turn back:** the claim refuses before the lock, and the sweep wakes the session later as it did before.
- **Fresh prompt forms:** a `/7` stage opening (`stageOpeningText`) isn't JSON with `pending_inbox` and would throw in the decoder; the drain tests run only `/3`.
- **Scheduler fake against DBOS:** a duplicate `enqueue` of a known ID keeps the first status, as `initWorkflowStatus` does, so the sweep's bucket logic sees an ended workflow as ended and skips it until the next bucket, as it does in production.

#### Invariants the sequence test asserts, and the mutation each catches

| Invariant | Mutation | Result |
| --- | --- | --- |
| No `/3` attempt created after the fence | Start and `createSessionAttempt` skip `drainFenced` | Fails seeds 1, 3, 4, 5, 7 and 8 ("Start under the fence: accepted") |
| No requeue or resume after the fence | Settlement doesn't park a startup timeout under the fence | Fails seeds 5 and 8 |
| A parked attempt is never claimed or run | The claim skips `sessionParked` | Fails seed 1 |
| Nothing given to a post-fence turn | `turnPending` ignores `inboxWithheld` (fresh prompt only) | Fails seeds 2, 5, 6, 7 and 8, and the focused fresh-turn test |
| Nothing given to a post-fence turn | `inboxWithheld` false plus the handler check removed | Round 1: failed seeds 1, 3, 5, 6 and 7 |
| The completion check agrees with the rows | `drainComplete` ignores queued work | Fails seeds 1–8 |
| The drain always finishes (only scheduled work runs) | The sweep never enqueues | Fails seed 7 ("the drain did not complete") |
| The settle leaves pending items unread (round 0) | Settlement's pending-fence check removed | Round 0: failed seed 6 of 12 |

Mutations run on the final test code, each over seeds 1–8. Not mutated this round: "the fence stays set" and "an attempt runs at most once after the fence". No code path clears the fence, and a second run needs a second claim of one turn, which the claim-race regression covers. Every mutation was restored from a backup copy.

#### Checks on the round-2 fix commit

With the disposable test PostgreSQL (`bench-intake-test-pg`), all on the committed tree:

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite), run alone: 2,070 passed.
- PG, individually: `vm-agent-drain.test.ts` (24), `vm-agent-drain-sequence.test.ts` (seeds 1–8, then a search over seeds 9–40), `session-continuation-groups` (16); and, before the early exit was narrowed to running and cancelling sessions (a change that only lets more claims reach their old paths), `examine-trigger`, `examine-lead`, `session-tools`, `session-slots`, `stable-identity`, `session-questions`, `lot-groups`, `session-replacement`, `startup-timeouts`, `turn-capacity`, `send-gate-sequence`: passed.
- Replay: seed 7 traced twice gave the same 50-line sequence.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`: 6 passed. Making `refuseFenceWithoutDrain` never refuse fails the new disabled-build test (both children start).
- Claim regressions: restoring the round-1 claim fails the duplicate-claim test (the parked attempt runs to `finished`); dropping the early exit fails the running-session control (the claim waits on the row). Each restored from a backup copy.
- Not run locally: the full PG and process tiers, left to CI.

#### Deferred limits

None.

### Review round 3 (Codex, on `85e62a31`)

Two blocking findings and one Medium, all fixed here.

1. **Blocking: the claim and the cancellation sweep could deadlock.** Round 2's claim took the session row right after the batch, and its cancelled branch then took the job and attempt through `setSessionState`; `settleCancelledIdleSessions` takes the job and attempt, then the session row. The claim (`runSessionTurn`, `session-runner.ts`) now takes, after the batch's share lock, the order every session transition takes: `lockGroupJobs`, `lockProcessingAttempt` (job, then attempt), then the session row, and rereads the attempt's state with the session's. The early refusal of a session read as running or cancelling still comes before every lock. Regression: a competing transaction holds a cancelled queued attempt's job; the real sweep, then the claim, wait on it (`pg_blocking_pids`); after the commit the sweep settles the session and the claim returns `cancelled` without running. Restoring round 2's claim fails it with `deadlock detected`.
   - Round 2's tests now model the transactions they stand for in this order. The duplicate-claim holder takes the batch shared, the job, the attempt and the session row before parking; the claim waits on it, and restoring round 1's claim still fails the test (the parked attempt runs to `finished`). The running-session control's holder is a tool call (`requireRunningSession`: job, attempt, session row); the claim refuses without waiting, and dropping the early exit still fails it ("the claim waited").
2. **Blocking: the shipped API opened local stores before refusing a retained fence.** `main.ts` now runs the schema check and `refuseFenceWithoutDrain` before `openSecretsDir`, `claimStore`, `loadSavedCredential` and `configuredMediaStore`; the enabled build's `enterDrain` stays after them, before any route. The worker had the same gap: `privateDirectory` created its state root before the refusal, and now runs after it (`session-worker-main.ts`). The process test gives the API an existing empty secrets directory and blob root and the worker a state root that doesn't exist; after both refuse, both directories are empty with their mtimes unchanged and the state root was never created. Restoring the old API order fails it (the secrets directory's mtime changes: its claim lock was placed and removed); restoring the old worker order fails it (the state root exists). The blob root is resolved through `realpath`, because `BlobStore.initialize` refuses a root reached through a symlink, as macOS's temporary directory is.
3. **Medium: the recover-only check could set a fence.** `pnpm agents:reap` passed `agentChildEnvironment`'s drain setting, and the worker wrote the fence before its capacity check. The launcher now builds the check's environment with `recoverOnlyEnv` (`tooling/dev/stack.cjs`), which drops `INTAKE_VM_AGENT_DRAIN` from both the shared and the agent environment and sets `INTAKE_AGENT_RECOVER_ONLY`. The worker never calls `enterDrain` in recover-only mode. The shipped build's refusal of a set fence still applies to the check. Regressions: the tooling test gives the check a drain launch's settings and a shared env with the setting and finds none; mutating the strip fails it. A process test starts the switch-on build's check with the setting on: it exits 0, `held_capacity_checked` with nothing released, and the actor stays unfenced (mutating the worker's guard leaves a `worker` fence and fails it). The shipped build's check on a fenced actor then refuses `vm_agent_drain_fence_unsupported` and changes nothing.

- **Decided:** recover-only still parses the setting through `cutoverPhase`, so a shipped build given `INTAKE_VM_AGENT_DRAIN=true` directly still refuses `vm_agent_drain_disabled`, as both children do. `pnpm agents:reap` no longer passes it.

#### Impact check before round 4

- **Lock-order sibling search.** `grep -rn "lockProcessingAttempt(\|lockGroupJobs(" src` (16 matches) and `grep -rn "FOR UPDATE" src` on `agent_session`, plus `update(agentSessions)`:
  - Job, then attempt: `processing/commands.ts` 204, `messages.ts` 198, `answers.ts` 114, `continuations.ts` 52, `session-answers.ts` 239, `runner.ts` 118 and 165, and `handlers.ts` 921 and 1086 (after any capture or batch lock, then the session row).
  - `session-runner.ts` 336–337 (`setSessionState`: group jobs, job, attempt, then the session row), 460 (interruption recovery: job, attempt, then the session row), 1045–1046 (this fix, after the batch shared), and 1676–1677 (settlement: batch shared, group jobs, job, attempt, then the session row).
  - Session row without job or attempt: `photo-release.ts` 14 and `outbox.ts` (a running turn's appends), `capability.ts` 20 and 35 (inside the claim, after its locks), `requeueUnstartedTurn` and `requeueStartupTimeout` (inside settlement, after its locks), `sessions.ts` 721 and 776 (effort and progress, which take no job or attempt lock), and `parkIfStranded` in `vm-drain.ts` (batch `FOR NO KEY UPDATE`, then the session row; no job or attempt).
  - Every path that takes more than one of batch, job, attempt and session takes them in that order. A claim now meets the drain pass at the batch, the sweep and recovery at the job, and a tool call at the job only after the early refusal, which a running session never passes.
  - The slot's advisory lock (`claimSessionSlot`) is taken only by claims, after the session row.
- **What moved:** in the claim, the job and attempt locks moved from the cancelled and superseded branch's `setSessionState` to before the session row; the branch takes them again, which is a no-op in the same transaction. In `main.ts`, the schema check and the fence refusal moved before both stores; `enterDrain` and `requireDrainComplete` still follow both stores. In the worker, `privateDirectory` moved after the refusal and before the supervisor lock; nothing between them reads the state root.
- **Startup-order readers:** `startupFailureCode` (both lists already name the refusal's code); the API's `catch` releases a store only once claimed (`releaseStore` stays a no-op until then); the worker's `finally` doesn't touch the state root.
- **Set and cleared:** no new stored state. The fence is still set only by `enterDrain`, now never in recover-only mode; nothing clears it.

#### Adversarial pass on the fixes

- **A claim of a session in a paused batch** (the stale-claim case round 2 kept): it now waits on the job and attempt before the session row. Those are held only by transitions and tool calls of that attempt, and a tool call means a running session, which refuses early. `session-continuation-groups` covers the paused path.
- **A group's claim:** `lockGroupJobs` locks every member job in ID order, as settlement does, before the anchor job; a lot job's own answer locks one member job, so the two can't cross.
- **A claim of a superseded or cancelled attempt whose job has a newer attempt:** `lockProcessingAttempt` locks by the attempt's own lot row, not the job's current attempt, so it doesn't refuse; settlement then runs as before.
- **Refusal before the stores when there's no database:** the schema and fence checks run only with a database, as before; a run with no database still opens its stores.
- **`pnpm agents:reap` with the setting in `.env`:** the dotenv allowlist passes it into the shared env; `recoverOnlyEnv` drops it there too (the tooling test's shared env carries it).
- **A switch-on build's recover-only check on an actor mid-drain:** no fence is written, and an existing fence is left as it is; recovery interrupts crash-left turns as before.

#### Invariants and mutations, rerun on the round-3 claim

The claim moved, so round 2's sequence mutations were rerun on this tree, each over seeds 1–8 and each restored from a backup copy. Every one fails the same seeds as in round 2:

| Invariant | Mutation | Result |
| --- | --- | --- |
| No `/3` attempt created after the fence | Start and `createSessionAttempt` skip `drainFenced` | Fails seeds 1, 3, 4, 5, 7 and 8 |
| The completion check agrees with the rows | `drainComplete` ignores queued work | Fails seeds 1–8 |
| A parked attempt is never claimed or run | The claim skips `sessionParked` | Fails seed 1 |
| No requeue or resume after the fence | Settlement doesn't park a startup timeout under the fence | Fails seeds 5 and 8 |
| Nothing given to a post-fence turn | `turnPending` ignores `inboxWithheld` | Fails seeds 2, 5, 6, 7 and 8 |
| The drain always finishes | The sweep never enqueues | Fails seed 7 |

Focused regressions added or changed this round, each proven the same way:

| Regression | Mutation | Result |
| --- | --- | --- |
| The claim and the sweep take one lock order | Round 2's claim | `deadlock detected` |
| A duplicate claim's park is seen | Round 1's claim | The parked attempt runs to `finished` |
| A running session's claim never waits | No early refusal | "the claim waited" |
| The shipped API refuses before its stores | Round 2's `main.ts` order | The secrets directory's mtime changes |
| The shipped worker refuses before its state root | Round 2's worker order | The state root exists |
| Recover-only sets no fence | The worker's recover-only guard removed | A `worker` fence is written |
| `pnpm agents:reap` passes no drain setting | `recoverOnlyEnv` keeps the setting | The tooling test fails |

#### Checks on the round-3 fix commit

With the disposable test PostgreSQL (`bench-intake-test-pg`), all on the tree committed here:

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite), run alone: 2,070 passed. `pnpm test:tooling`: 598 passed.
- PG, individually: `vm-agent-drain` (25), `examine-trigger` (7), `examine-lead` (1), `session-tools` (22), `session-slots` (6), `stable-identity` (17), `session-questions` (18), `session-continuation-groups` (16), `lot-groups` (43), `session-replacement` (4), `startup-timeouts` (8), `turn-capacity` (4), `send-gate-sequence` (6): passed.
- Sequence: seeds 1–8, then a search over seeds 9–40: passed. Seed 7 traced twice gave the same trace.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`: 7 passed.
- Not run locally: the full PG and process tiers, left to CI.

#### Deferred limits

None.

### Review round 4 (Codex, on `5ba1b4f9`)

Two blocking findings, one Medium and one Low, all fixed here.

1. **Blocking: other profiles' queued work could hold `/3` back forever.** The slot order (`claimSessionSlot`, `agents/session/slots.ts`) counted every older queued session ahead, whatever its sealed profile, and the resume sweep's queued scan (`wakePendingSessions`) read its 50 oldest queued sessions the same way. A `/1` lead left queued by a launch with VM tools off is never claimed by the `/3` worker (the claim's paired-profile wait), so with one free slot `/3` never ran, and 50 such sessions kept the sweep from reaching any `/3` turn. The claim's rule now lives in one helper, `workerRuns` (`agents/session/worker-profiles.ts`), and its SQL form `workerRunsColumn` over `processing_attempt.profile_id`. The claim uses `workerRuns`; while the fence is set, a `/3` worker's slot order and queued scan use `workerRunsColumn`. Both columns come from the same `profileId` when the attempt is created (`createSessionAttempt`), and nothing changes either later. Regression: one slot, the fence set, an older queued `/1` lead and 52 older queued `/1` lot sessions, then a requeued `/3` session; the real sweep enqueues only the `/3` resume, the scheduled run finishes it, the lead stays queued, and the completion check passes. Dropping the filter from the slot order leaves the `/3` turn `queued`; dropping it from the scan enqueues nothing.
   - **Decided:** the completion check counts `/3` work only, as before. A queued session of another profile holds no slot and can't be run by the `/3` worker, so it never blocks the drain; it waits for a worker of its profile or task 18's upgrade. A slot that another profile's turn still holds does block it, since the design requires every slot of the actor free (the switched-start test holds one with a real `/1` turn).
   - Without the fence the order and the scan are unchanged; that limit is merged behaviour and is reported for the register below.
2. **Blocking: the ended-workflow regressions never ran a workflow.** The PG test now pauses two batches, starts each with a real Start, dispatches both commands (`dispatchProcessingCommands`) to the scripted scheduler, and runs each workflow through `executeSessionCommand`. Each ends `SUCCESS` with its attempt `queued` and unparked. It then archives the second batch through the edits route, sets the fence with `enterDrain`, checks that the real sweep enqueues nothing and that the drain is incomplete, runs the pass (paused and archived, then nothing more), and checks that the drain completes with the pause row kept and the driver never run. In the process test, a non-drain `/3` worker first runs the paused batch's real command workflow; the test waits for `processing:<attempt>` to reach `SUCCESS` through a `DBOSClient` (created once the worker has made DBOS's tables), stops the worker, checks that the attempt is queued and unparked, and only then makes the drain launch. Making `parkStrandedAttempts` a no-op fails both.
   - The scripted scheduler moved to `tests/support/session-scheduler.ts` (`ScriptedScheduler`, `steppedClock`), with its DBOS citations, so the drain scenarios and the sequence test share it.
3. **Medium: a stale claim could park a session that is no longer queued.** The claim's paused and archived branches parked whenever the fence was set; they now park only when the locked session state is `queued`, and otherwise return `paused` or `archived` as before. Regression: a competing transaction stands in for a first claim and a Pause. It holds the batch for update; the stale claim waits on it (`pg_blocking_pids`); the holder sets the session and attempt running and adds the pause row, then commits. The stale claim returns without running anything, and the session stays `running` with no mark. Restoring the old branch writes a `paused` mark.
4. **Low: `pnpm agents:reap` refused a drain setting it would have dropped.** The launcher resolved the settings before the recover-only branch stripped the drain setting, so `INTAKE_VM_AGENT_DRAIN=true` with `/1` selected failed `vm_agent_drain_requires_vm_agents`. `tooling/dev.cjs` now drops it with `withoutDrain` (`tooling/dev/stack.cjs`, also used by `recoverOnlyEnv`) as soon as it sees `--reap-agents`, before anything is resolved. Regression (`tooling/tests/dev-docker.test.cjs`): the real launcher entry, `tooling/dev.cjs --reap-agents` with those settings, reaches setup (the fake Docker's stopped-engine sentence) without the drain error; the same settings without `--reap-agents` are still refused. Restoring the old launcher fails it.

#### Impact check before round 5

- **Readers of the slot order and the queued scan:** `claimSessionSlot` is called only by the claim; `wakePendingSessions` only by the supervisor pass and the sequence test's worker pass. The filter applies only while the fence is set and the worker serves `/3`: `drainFenced` returns false for any other profile, and the scan checks `config.profileId === DRAINED_PROFILE` first. A retired `/2` attempt still counts, since the `/3` worker settles it.
- **Sibling search for profile rules:** `grep -rn "vmProfile\|workerRuns\|'shared-vm-agent/2'\|shared-vm-agent/1'" src` and `grep -rn "processingAttempts.profileId\|a.profile_id\|profile_id=" src`. The claim's paired-profile wait was the only rule about which worker runs which profile; it now calls `workerRuns`. The other matches are input and policy definitions (`session-input.ts`, `model.ts`, `session-policy.ts`, `read.ts`, `config.ts`, `session-attempts.ts:107`, `handlers.ts:2209`, `guest-turn.ts:130`), which describe a profile and don't decide which worker claims it, and per-profile reads (`stage-reads.ts`, `capability.ts`, `history.ts`, `authority.ts`, `answers.ts`, `sessions.ts`), which don't order claims. `retainedVmWork` and `parkStrandedAttempts` already filter on `/3`.
- **What moved:** the local `vmProfile` left `session-runner.ts` for `worker-profiles.ts`. In the claim, the paused and archived branches now read the locked state, which was already read before them. In the launcher, the drain setting is dropped before `resolveDevelopmentSettings` on the reap path only; `recoverOnlyEnv` still drops it from the shared env.
- **Lock order:** the slot claim reads the fence through `drainFenced` after the actor's slot lock. Under the fence, the claim already holds the drain key shared from its own earlier `drainFenced`, so this read takes no new lock. For another profile, `drainFenced` takes no lock at all. `enterDrain` takes only the drain key, so no cycle is possible.
- **Set and cleared:** no new stored state. The parked mark is now written only for a queued session; nothing else about when it is set or cleared changed.

#### Adversarial pass on the fixes

- **The fence set between the scan's fence read and its query:** the scan's read is a plain read. One pass may run unfiltered, and the next pass filters. The slot claim reads under the drain key, so it is consistent with its own transaction.
- **A `/1` session with new chat while the `/3` worker is fenced:** `queueSessionResume` doesn't refuse it (its profile isn't drained), so it is requeued as before. It isn't claimable, is filtered out of the order, and doesn't count toward completion.
- **The stale claim finds the session `finished`, `waiting_input` or `failed`** rather than `running`: no mark is written, and it returns as an unfenced claim did. The cancelled and superseded paths never compute `fenced`.
- **`--reap-agents` with an invalid drain value (`drain`):** ignored, since the check is never a drain launch; a normal launch still refuses it (`dev-settings`). Other settings are still resolved and refused as before.
- **The process DBOS client:** opened only after `session supervisor ready`, read-only (`getWorkflow`), pool size 1, destroyed at the end of the test.

#### Test audit: each scenario's seam and the mutation that fails it

Rounds 1, 2 and 4 each found a test that didn't exercise what it claimed, so every task-17 scenario and every test title in the changed test files was checked. Scenarios whose named path was stood in for by hand-set rows or direct helper calls were rewritten to drive it: the ended workflow (finding 2), chat to a finished session (now the real sweep, not a direct `queueSessionResume`), the retained-turn drain (now a real Start and dispatch), the inbox tests (now requeued by a real first turn, not a hand-set `turn_count`), the open-question settlement (now the real `ask` tool), completion at once (now a real finished turn), and the unconfirmed reap and held slot (now a real turn cancelled through `cancelProcessing`, with the reap pending, then released by `recoverHeldCapacity`). "Seeded" below marks a precondition row inserted with `lotSession` or `leadSession`. Each is a state the real system produces; the path under test is real.

| Scenario | Test (file: title) | Seam driven | Mutation that fails it |
| --- | --- | --- | --- |
| Fence kept first-writer | PG: the fence keeps whichever setter wrote it first | `enterDrain` twice | Upsert `set_by`: fails |
| Each boundary refuses under the fence | PG: with the fence set, Start and replacement refuse before writing and the trigger forms no lead | `startProcessing`, `replaceSession`, `triggerExamine` | Both Start checks removed: fails. Either one alone is covered by the other in the same transaction (removing only `refuseWhileDraining` passes) |
| Setting off, no fence: as today | PG: with the setting off and no fence ever set, … work as today | Same functions | `drainFenced` always true for `/3`: fails, with the other controls (4 tests) |
| Stable identity queues no successor | PG: under the fence a stable identity queues no /3 successor | Real lead turn through the lot pipeline (`formedBatch`) | Identity fence check removed: fails |
| Chat to a finished lead stays pending | PG: chat to a finished /3 session stays pending under the fence | Real turn, chat via `submitSessionInbox` (the route's handler), real sweep | Wake's fence check removed: fails |
| Control | PG: without the fence, chat to a finished /3 session queues its resume | Same | Always-fenced: fails |
| Retained `/3` work drains | PG: a retained queued /3 attempt drains … | Start before the fence, dispatch, scheduled workflow run, chat mid-turn | Settle's unread fence check removed: fails |
| Evidence during a running turn; nothing given after the fence | PG: a /3 turn claimed under the fence is given no inbox item … | Real requeue, real `read_inbox` and live delivery | `inboxWithheld` false: fails |
| Control | PG: a /3 turn claimed before the fence keeps its inbox … | Same | Always-fenced: fails |
| Fresh opening counts nothing | PG: a fresh /3 turn claimed under the fence counts no pending item … | Real claim and prompt | Round 2: `turnPending` ignores the withhold: fails |
| Unread items settle without requeue | PG: a turn settling with unread items under the fence waits on its open question | Real `ask` tool, real settle | Settle's unread fence check removed: fails |
| Control | PG: without the fence a turn with unread items goes back to the queue | Real settle | Always-fenced: fails |
| Unstarted turn and admission timeout parked | PG: under the fence an unstarted turn and an admission timeout are parked | Real errors through the runner | Unstarted park removed: fails. Round 2: timeout park removed fails seeds 5 and 8 |
| Paused batch and gated Inventory parked; unpause keeps it | PG: a fenced claim parks a paused batch's attempt and a gated Inventory | Real claim and `setBatchPause` | `parkable` false: fails |
| Control | PG: without the fence a paused batch's attempt stays queued | Real claim | Always-fenced: fails |
| Ended workflow parked by the pass | PG: a paused batch's command workflow ends with its attempt queued … | Start, dispatch, workflow run, edits route, `enterDrain`, sweep, pass | Pass no-op: fails |
| Other profiles hold no place | PG: during the drain, queued work of a profile this worker can't run holds no place … | Real sweep, scheduled run, real slot claim | Slot filter removed; scan filter removed: each fails |
| Pass ordered against Resume | PG: the parking pass waits for a Resume committing | Competing transaction as `setBatchPause` | Round 1: combined statement fails |
| Duplicate claim's park seen | PG: a claim waits for a duplicate claim that parks the attempt | Competing transaction as a claim | Round 3: round 1's claim fails |
| Running session never waited on | PG: a claim of a running session refuses without waiting | Competing transaction as a tool call | Round 3: no early refusal fails |
| Claim and sweep lock order | PG: a claim and the cancellation sweep … take its locks in one order | Real sweep and claim | Round 3: round 2's claim deadlocks |
| Stale claim writes no mark | PG: a stale claim that finds its session already running … | Real claim, competing transaction | Park without the state check: fails |
| Completes at once | PG: the drain completes at once with no unfinished /3 session | Real turn, `requireDrainComplete` | Counting `finished` as running: fails |
| Cancelled, reap unconfirmed | PG: a cancelled attempt whose reap is unconfirmed keeps the drain incomplete … | Real turn, `cancelProcessing`, reap pending, `recoverHeldCapacity` | Treating a cancelled attempt's session and slot as gone: fails |
| Switched start refuses, then admits | PG: the switched start refuses retained /3 work with no fence ever set … | Real turn; a real `/1` turn holding the slot | Held slots ignored: fails |
| Stamp once | PG: a set fence is stamped completed once … | `stampDrainCompleted`, real sweep | Stamp without `completed_at IS NULL`: fails |
| Fresh actor admits | PG: a genuinely fresh actor admits a switched start | `requireDrainComplete` on all three pools | Control |
| Sequence | Sequence: drain sequence, seed N | Real tool handlers, Review events, scripted scheduler | The six sequence mutations below |
| Shipped build refuses the setting | Process: the shipped build refuses a drain start in both children | Real children | The `vm_agent_drain_disabled` refusal removed: fails (times out waiting for the refusal) |
| Shipped build refuses a fenced actor | Process: the shipped build refuses to start either child on an actor whose fence is set | Real children | Round 3: old start orders fail |
| Recover-only sets no fence | Process: the recover-only check sets no fence … | Real worker check mode | Round 3: guard removed fails |
| Drain launch, restart with setting off | Process: a drain launch fences the actor and drains a retained /3 turn … | Real API, worker and guest; command workflow ended first; the retained resume is seeded with the state a settle with unread items leaves (cited) | Pass no-op: fails |
| Worker first fences before its first claim | Process: a drain worker started first fences an unfenced actor … | Real worker and guest; retained resumes seeded as above | Worker's `enterDrain` removed: fails |
| Switched API refuses before `web_ready` | Process: the switched API refuses before web_ready … | Real API child | API admission removed: fails (times out waiting for the refusal) |
| Switched worker refuses, then stamps | Process: the switched worker refuses under its lock … | Real worker child | Worker admission removed: fails (times out) |
| Cutover phase | Unit: the four `cutoverPhase` tests | `cutoverPhase` | Disabled refusal removed; `/3`-only check removed; switched phase removed: each fails |
| Setting accepted from `.env` | Tooling: the switches load from the file … | `developmentEnvironment` on a real file | Dropped from the dotenv allowlist: fails |
| `dev:intake` API child gets it | Tooling: dev:intake passes the drain setting to its API child | `apiEnvironment`, which `tooling/dev/api.cjs` calls | Dropped from `API_SETTINGS`: fails |
| Launcher's drain row | Tooling: the drain setting serves shared-vm-agent/3 with the fence … | `resolveDevelopmentSettings` | Refusal removed: fails |
| Both `pnpm dev` children get it | Tooling: a drain launch gives both children the drain setting … | `apiChildEnvironment` and `agentChildEnvironment`, which `tooling/dev.cjs` calls | `drainSetting` empty: fails |
| Recover-only gets none | Tooling: the recover-only check never gets the drain setting … | `recoverOnlyEnv` | `withoutDrain` dropped: fails |
| `agents:reap` launch | Tooling: pnpm agents:reap ignores a drain setting … | `tooling/dev.cjs --reap-agents` entry | Old launcher: fails |

The `pnpm dev` child environments are tested at the functions `tooling/dev.cjs` calls, not through a full `pnpm dev` run, which needs PostgreSQL, the VM and the services. The `agents:reap` entry test stops at Docker, after the settings are resolved.

#### Invariants and mutations on the final tree

The six sequence mutations of round 3 were rerun on this tree, each over seeds 1–8 and restored from a backup copy. Each fails the same seeds as in round 3:

| Invariant | Mutation | Result |
| --- | --- | --- |
| No `/3` attempt created after the fence | Start and `createSessionAttempt` skip `drainFenced` | Fails seeds 1, 3, 4, 5, 7 and 8 |
| The completion check agrees with the rows | `drainComplete` ignores queued work | Fails seeds 1–8 |
| A parked attempt is never claimed or run | The claim skips `sessionParked` | Fails seed 1 |
| No requeue or resume after the fence | Settlement doesn't park a startup timeout under the fence | Fails seeds 5 and 8 |
| Nothing given to a post-fence turn | `turnPending` ignores `inboxWithheld` | Fails seeds 2, 5, 6, 7 and 8 |
| The drain always finishes | The sweep never enqueues | Fails seed 7 |

#### Checks on the round-4 fix commit

With the disposable test PostgreSQL (`bench-intake-test-pg`), all on the tree committed here:

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite), run alone: 2,070 passed. `pnpm test:tooling`: 599 passed.
- PG, individually: `vm-agent-drain` (27), `examine-trigger` (7), `examine-lead` (1), `session-tools` (22), `session-slots` (6), `stable-identity` (17), `session-questions` (18), `session-continuation-groups` (16), `lot-groups` (43), `session-replacement` (4), `startup-timeouts` (8), `turn-capacity` (4), `send-gate-sequence` (6): passed.
- Sequence: seeds 1–8, then a search over seeds 9–40: passed. Seed 7 traced twice gave the same trace.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`: 7 passed.
- Not run locally: the full PG and process tiers, left to CI. The branch predates the `pnpm impact` tooling on `main`, so the impact check is the one recorded above, not a recorded `pnpm impact ack`.

#### Deferred limits

None. One finding in merged code is out of scope: without the fence, a worker's slot order and queued scan still count other profiles' queued sessions, so a retained `/1` lead can hold a `/3` or `/4` worker's turns until it runs. This is reported for the known-issue register.

### Review round 5 (Codex, on `16f92af2`)

Three blocking findings and one Low, all fixed here. Codex confirmed round 4's fixes and found nothing wrong in the merge of `main`.

1. **Blocking: a newer lead could be starved behind the wake scan's limit.** During the drain the resume sweep (`wakePendingSessions`) read its 50 oldest queued sessions by time, but the slot claim puts Examine leads first. With one slot, 50 or more older `/3` lot sessions that each defer to the lead (`claimSessionSlot`) filled the scan, so the lead was never woken and nothing ran. The claim's order now lives in one place, `claimOrder` (`agents/session/slots.ts`): leads first, then `queued_since`, then `attempt_id`. The claim's "ahead" set is `queuedAhead`, a row comparison on that key. The sweep's candidates are `wakeCandidates` (`agents/session/session-execution.ts`), which reads in `claimOrder` while the fence is set. Regression (PG): one slot, 52 older `/3` lot sessions, then a newer lead from a real photo and trigger whose command workflow ran and ended with the lead `queued`; the real sweep enqueues the lead first, and running the enqueued workflows finishes it and completes the drain.
2. **Blocking: the restart process test never showed the drain was incomplete at shutdown.** It created the second attempt after the worker stopped. Both attempts are now queued before any fence. An admin transaction holds the second batch for update, so the drain worker claims and finishes the first attempt and then waits on that lock for the second (`pg_blocking_pids`). The test stops the worker there and checks that the second attempt is `queued` and unparked, was never claimed under the fence, that no `vm_agent_drain_complete` line was written, and that `requireDrainComplete` refuses. A worker restarted with the setting off then claims that same attempt under the fence, runs it with chat sent to the first session, and completes the drain with the first session's chat still pending.
3. **Blocking: the sequence test's operator actions came only between workflows.** Evidence upload with the trigger (for a batch with a lead and for one without), Start, replacement and archive are now in the same `operatorEvents` table as the Review events, and `inject` draws from it at the claim, before and after each tool call, and at the send. Traced over seeds 1–8, 17 evidence events and 15 Start, replacement or archive events landed inside a turn, 9 of them evidence for a lead that sent it a notice. Focused case (PG): evidence uploaded during a drained lead's turn (the trigger sends it a notice) is still pending after the turn settles `finished`, no `/3` attempt is created, and the sweep wakes nothing.
4. **Low: scripted turns could not be aborted.** `ScriptedScheduler` (`tests/support/session-scheduler.ts`) runs each workflow through `ownedTask`, passing its signal to `runSessionTurn` and `executeSessionCommand`. It needs an owner only to run workflows; the sweep-only callers record enqueues without one. The drain fixture's direct turns use `ownedTask` too.

#### The two rules behind the repeated findings

- **A. A bounded wake scan must include the work that can block the claims it wakes.** Rounds 4 and 5 each found one case of this. The scan and the claim now share one ordering (`claimOrder`), and the scan's filters are a superset of the claim's ahead filters (it also reads slotted sessions and Inventory, and its `attemptNotHeld` is the wider form). So every woken session's ahead set is a prefix of the scan, whatever the limit. The sequence test checks the rule directly: after each fenced sweep, with a scan limit of 3 so it binds in most sequences, every session the sweep woke has its `queuedAhead` inside `wakeCandidates`. Reverting the scan to age order fails the PG regression and seed 10 ("woken main/images/16 mhz crystal#0001 waits on 1 session(s) the scan didn't read").
- **B. A test must drive the transition its scenario names, not only reach its end state.** Rounds 1, 2, 4 and 5 each found a test that seeded the state the transition should produce. The audit below was redone against that rule.

#### Design decisions

- The scan uses `claimOrder` only while the fence is set; without it, it stays oldest first, as merged. The same starvation without the fence is merged behaviour and is reported below rather than changed here.
- `WAKE_SCAN_LIMIT` (50) stays the default; `wakeCandidates` and `wakePendingSessions` take the limit as a parameter, so the sequence test can bind it.
- The merge of `main` turned raw-output retention on, so the worker now opens its pools in full: the DBOS system pools use the scheduler role's whole limit, and the turn pool plus the raw-output connection use the runner role's. A test's `DBOSClient` on the scheduler role then hung in `getWorkflow`, and runner-pool reads failed with "too many connections for role". The process tests now read `dbos.workflow_status` and the inbox through the fixture's admin pool.
- The barrier turns off its own session's idle-in-transaction limit. The pool's 10-second limit ended its transaction during a slow run, so the retained claim ran and the stop interrupted it (the first final-tree run failed this way; holding the stop 12 seconds fails without the setting and passes with it). Its release destroys the connection rather than sending `ROLLBACK`, which could hang when a test failed before releasing it.
- The wait for the restarted worker's first turn is 180 seconds: the stopped worker left that attempt's resume workflow pending, and the sweep counts it as live until its wake bucket moves on.

#### Impact check before round 6

- **Readers of the claim order:** `queuedAhead` is called by `claimSessionSlot` and by the sequence test's scan check. `claimOrder` is read by `queuedAhead` and `wakeCandidates`. `wakeCandidates` is called by `wakePendingSessions` and the sequence test. `wakePendingSessions` is called by the worker's resume sweep (`session-worker-main.ts`) and by PG tests that run the sweep by hand, none of them under the fence, so their order is unchanged. The claim's ahead set is unchanged in meaning: the same filters, with the old `(lead, queued_since, attempt_id)` comparison written as one row comparison.
- **Sibling search:** `grep -rln "queuedSince\|queued_since" src` for every reader that orders queued sessions: `slots.ts` (the claim) and `session-execution.ts` (the scan) now share `claimOrder`; `session-runner.ts` only sets it when a session is queued; `grants.ts` grants the column; `schema.ts` declares it. `retainedVmWork` and `parkStrandedAttempts` count or list sessions without a limit, so order cannot hide work from them.
- **What moved:** the scan's paused and scope filters are inline in `wakeCandidates`, unchanged in meaning. The fence read happens before the query, as in round 4.
- **Set and cleared:** no new stored state.

#### Adversarial pass on the fixes

- **The fence is set between the scan's fence read and its query:** that pass reads oldest first, and the next reads in claim order. A starved lead waits one pass at most.
- **Two leads, or a lead and lot sessions with equal `queued_since`:** `attempt_id` breaks ties in both the claim and the scan, so they agree. `queued_since` is `NOT NULL` with millisecond precision, so the ISO value in `queuedAhead` compares exactly.
- **A woken session whose ahead set includes a slotted or held session:** the claim excludes those, so they never count against it; the scan's superset reads them but that only spends scan slots, and the sequence check found no case where it hid a blocker.
- **`ScriptedScheduler` without an owner asked to run:** throws `scripted_run_unowned`, so a test cannot leave an unowned turn running past its fixture.
- **Process restart test, worker stopped while blocked:** the stop sends SIGTERM and, after 45 seconds, SIGKILL; the barrier is released after the stop, so the blocked claim's transaction is gone before the restart. Two mutations confirm the test fails when the worker writes no fence, and when a restarted worker honours the setting rather than the stored fence.

#### Test audit, redone against rule B

Each row of the round-4 audit was checked for whether its test drives the transition the scenario names. Rows not listed drive it as the round-4 table says.

| Row | Transition named | Finding | Action |
| --- | --- | --- | --- |
| Worker first fences before its first claim | Drain incomplete at shutdown, then the same attempt drained on restart | The second attempt was created after shutdown | Rewritten (finding 2) |
| Evidence during a running turn | Evidence uploaded mid-turn stays pending | The upload happened only between turns in the sequence | Focused PG case and sequence events (finding 3) |
| Newer lead behind the scan limit | Sweep wakes the lead | Not covered | New PG regression (finding 1) |
| Pass ordered against Resume | Resume commits while the pass waits | A competing transaction runs `setBatchPause`'s statements (`agents/pause.ts`): lock the batch, delete the pause row | Kept: the real Resume can't be held mid-transaction |
| Duplicate claim's park seen; running session never waited on; stale claim writes no mark | A claim or tool call racing the one under test | Competing transactions stand in for the racer | Kept, same reason; the claim under test is real |
| Paused batch and gated Inventory parked | Claim parks them | Real claim and `setBatchPause`; the Inventory is a seeded queued lot | Kept: the seeded state is one the gate produces |
| Stamp once | Stamp written once | `stampDrainCompleted` called directly in PG | Kept: the process switched-worker test drives the real stamp |
| Switched API and worker admit once done | Admission after completion | Completion is set by hand before "starts once done" | Kept: the transition tested is admission; completion is driven by the drain tests |
| Drain launch, restart with setting off | Retained turn drained | Retained resume seeded with `turn_count=1`, as a settle with unread items leaves it (cited); its ended workflow is real | Kept |

#### Mutations on the final tree

Each was restored from a backup copy and checked with `git status`.

| Rule or path | Mutation | Result |
| --- | --- | --- |
| A: scan in claim order | `wakeCandidates` reads oldest first under the fence | PG lead-starvation regression fails; sequence fails seed 10 |
| Restart: worker fences before its first claim | Worker's `enterDrain` not awaited or called | Restart process test fails at the fence check |
| Restart: the stored fence, not the setting, governs | `inboxWithheld` false when `INTAKE_VM_AGENT_DRAIN=false` | Restart process test fails at the retained attempt's fenced-claim check |
| Mid-turn evidence stays pending | Settle requeues on unread items under the fence | Evidence focused case fails (`queued`, not `finished`) |

The six sequence mutations of round 4 were not rerun: the generator now draws more events from the same seeds, but each invariant's mutation is unchanged, and seeds 1–40 pass on the final tree.

#### Checks on the round-5 fix commit

With the disposable test PostgreSQL (`bench-intake-test-pg`), all on the tree committed here:

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite), run alone: 2,122 passed. `pnpm test:tooling`: 639 passed.
- PG, individually: `vm-agent-drain` (29), `session-slots` (6), `session-continuation-groups` (16), `examine-trigger` (7), `examine-lead` (1), `session-tools` (22), `stable-identity` (17), `session-questions` (18), `lot-groups` (43), `session-replacement` (4), `startup-timeouts` (8), `turn-capacity` (4), `send-gate-sequence` (6), and the other callers of `wakePendingSessions` or `claimSessionSlot`: `session-continuation` (16), `session-failures` (13), `identify` (24), `match` (45), `records-proposed` (7), `stage-outputs` (44), `step-instructions` (13): passed.
- Sequence: seeds 1–8, then a search over seeds 9–40: passed.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`, twice: 7 passed each time. The PG, sequence, fast and tooling runs above ran before the barrier's idle-limit line was added to this process test; that line touches no other file.
- Not run locally: the full PG and process tiers, left to CI.

#### Deferred limits

None. Out of scope, in merged code: without the fence, the wake scan still reads its 50 oldest queued sessions, so a newer lead behind more than 50 older lot sessions that defer to it is never woken. It is the same rule as finding 1 and round 4's other-profiles finding, and is reported for the known-issue register with that one.

### Review round 6 (Codex, on `e740850c`)

Two blocking findings, both fixed here. Codex confirmed round 5's claim order, the unfenced scan, the restart barrier, the mid-turn evidence case and the scripted turns' ownership.

1. **Blocking: without the fence, a duplicate wake of a running turn on a paused or archived batch failed.** Round 3 moved the "running or cancelling" fast exit ahead of the archive and pause reads, so such a wake threw `session_not_queued` (the workflow ends in ERROR) where `main` returned `paused` or `archived` (the turn ends `queued`, the workflow in SUCCESS). The claim (`runSessionTurn`'s `claim`, `agents/session/session-runner.ts`) now reads archive and pause under the batch's share lock first, as `main` does, and only then decides. The locked recheck (group jobs, job and attempt, session row) runs only under the fence and only for a session not read as running, so the claim still never waits on a running turn's row, and a fenced claim still re-reads the state before it parks. Without the fence the claim takes no row locks, as on `main`. The `shared-vm-agent/2` retirement leaves a running session alone (`'cancelled'`, as `main`'s `setSessionState` gives after its wait) instead of waiting on its row. Regression (PG, pause and archive): a real turn blocks mid-turn; the batch is paused with `setBatchPause`, or archived through the edits route; a transaction holds the job, attempt and session rows as a tool call does; a second claim of the same attempt returns `queued` without waiting on that transaction, and the first turn then settles with no parked mark. Restoring round 5's claim fails both cases (`session_not_queued`).
2. **Blocking (rule B): the switched-start coverage stopped at `requireDrainComplete`.** The PG test that called it directly is renamed to say it tests that helper. New process cases start the real API and worker children on the switched profile (`/4` under the test switch) against an actor that never had a fence: with a queued `/3` attempt retained (requeued after a turn), both refuse before readiness (`vm_agent_drain_incomplete`, no `web_ready`, no health response, no "supervisor ready", no fence written); an ordinary `/3` worker then runs the turn through the guest, and both switched children start. With only a held slot (a real `/1` turn cancelled with its VM reap unconfirmed, through `runSessionTurn`, `cancelProcessing` and `ResearchReapPendingError`), the API refuses with `vm_agent_drain_incomplete`; the worker refuses earlier, at its own startup capacity check (`requireFreeCapacity` in `session-worker-main.ts`, `agent_reap_confirmation_required`), because a held slot whose reap it cannot confirm stops every worker start. Once the reap is confirmed both start. The fenced case now starts the API as well as the worker, refused while the drain is incomplete and admitted after the worker stamps the fence. A fresh-actor case starts both switched children with no `/3` work.

#### Claim outcomes against `main` (`c799fb60`), fence off

Every input state of the claim with no fence ever set, compared with `main`'s claim. "Same" means the same return or error.

| Input | `main` | This change | Note |
| --- | --- | --- | --- |
| No session, or lineage mismatch | `session_not_queued` | Same | Unchanged code |
| Command bound to another account | `session_command_binding_invalid` | Same | Unchanged code |
| Archived batch, any session state | `archived` | Same | Round 5 threw for a running session |
| Paused batch, any session state | `paused` | Same | Round 5 threw for a running session |
| `/2` attempt, queued | `retired` | Same | |
| `/2` attempt, running or cancelling | `cancelled`, after waiting on the session row | `cancelled`, without waiting | Same outcome |
| `/2` attempt, superseded or cancelled | `cancelled` | Same | |
| Profile this worker doesn't run | `waiting` | Same | `workerRuns` is `main`'s rule, round 4 |
| Instruction digest or tool profile invalid | `agent_input_invalid` | Same | Round 5 threw `session_not_queued` for a running session |
| Stage pack, superseded or cancelled attempt, state not `queued`, lot group, Inventory gate, withdrawn resume, slot, start | As `main` | Same | Unchanged code on the unlocked row |

Without the fence, `drainFenced` takes the drain key's shared lock and reads no fence. `setDrainFence` takes the exclusive key only in `enterDrain`'s own transaction, which holds no other locks, so this adds no lock cycle. `inboxWithheld` and the settlement's fence are false. A parked mark is read only under the fence; marks are written only under it.

#### Startup matrix (task 17), by real-entry test

All rows are process tests in `tests/system/process/agents/vm-agent-drain.test.ts` that start the real children (`src/main.ts`, `session-worker-main.ts`).

| Row | API | Worker |
| --- | --- | --- |
| No fence ever set, a queued claimable `/3` attempt: refuses before admitting work | "both switched children refuse … queued /3 attempt" and "the switched API refuses before web_ready …" | "both switched children refuse … queued /3 attempt" |
| No fence ever set, a held slot only: refuses | "… only a held slot is retained …" (`vm_agent_drain_incomplete`) | Same test (`agent_reap_confirmation_required`, the worker's capacity check, before admission) |
| Fence set, drain incomplete: refuses | "both switched children refuse while a set fence's drain is incomplete …" | Same test |
| Drain complete: allows, the worker stamps the fence | Same test (API after the stamp); the two unfenced tests (no stamp) | Same test (stamp); the two unfenced tests |
| Switched API refuses before `web_ready`, so it takes no Start | Every API refusal above checks no `web_ready` and no health response | — |
| Genuinely fresh actor: both start as today | "on a genuinely fresh actor …" | Same test |
| Setting off, no fence ever set: every boundary as today | The control start in "the shipped build refuses a drain start …"; the boundaries themselves are PG tests ("without the fence …", including the two duplicate-wake regressions) | The first `/3` worker in "a drain launch fences the actor …", started with the setting off before any fence |

#### Impact check before round 7

- **Readers of the claim's result:** `runSessionTurn` maps `archived`, `paused`, `waiting` and `parked` to `queued`; its callers (`executeSessionCommand`, the resume workflow, the scripted scheduler, the PG and sequence tests) see the same values as on `main` for every fence-off row above.
- **Sibling search:** `grep -n "session_not_queued\|sessionParked\|drainFenced" src -r`. `session_not_queued` is thrown by the claim's lookup and its not-queued check (both as `main`) and by `requireRunningSession` (tool calls, unchanged). `sessionParked` is read by the claim (now only under the fence) and the completion check, the resume sweep and `claimSessionSlot`, which filter on the mark in SQL and are unchanged. `drainFenced` callers: `examine-trigger.ts`, `session-attempts.ts`, `stable-identity.ts`, `vm-drain.ts`, `slots.ts`, `queueSessionResume` and the settlement; none read the claim's locals.
- **What moved:** the pause read moved from after the locked recheck to before the fence read, under the same batch share lock; the fence read moved before the row locks. Under the fence the claim locks the rows as in round 3, then rechecks the state before parking.
- **Set and cleared:** no new stored state.

#### Adversarial pass on the fixes

- **Pause or Resume commits between the pause read and the decision:** both take the batch row lock (`setBatchPause`), which the claim's share lock blocks, so the claim sees one state throughout.
- **A fenced, queued session that a racing claim starts while this one waits on the row locks:** the locked recheck sees `running` and the claim neither parks nor runs (round 4's stale-claim test, kept).
- **A fenced session read as running that settles meanwhile:** the claim takes no locks and returns the held state or `session_not_queued`; the settlement requeues nothing under the fence, so there is no later wake to lose (round 3's never-waited test, kept).
- **The fence set after the claim's fence read:** `drainFenced`'s shared key blocks `enterDrain` until the claim commits, so the claim is wholly before the fence.
- **A parked attempt that is later superseded:** it is no longer live, so the claim skips the mark and returns `cancelled`, as for any superseded attempt.
- **Process cases:** the held-slot case uses a slot the real runner held, not a hand-made row; slot rows are created lazily, so a seeded row would not match what the worker reads. A failure path in the PG regression releases the blocked first turn in a `finally`, so the file ends instead of hanging (the first mutation run hung on it).

#### Mutations on the final tree

Each was restored from a backup copy and checked with `git status`.

| Rule or path | Mutation | Result |
| --- | --- | --- |
| Fence-off claim order matches `main` | Round 5's claim (fast exit before the archive and pause reads) | Both duplicate-wake regressions fail (`session_not_queued`) |
| Worker admission doesn't depend on a fence | `requireDrainComplete` in the worker only when a fence row exists | The queued-attempt case fails: the switched worker never refuses (within 60 seconds). The fenced and held-slot cases still pass, as they should |
| A running session is never waited on | The fenced row locks taken for a running session too | Round 3's never-waited test fails; the two fence-off regressions still pass, since they take no locks |
| A fenced claim rechecks the locked state before parking | `parkable` without `row.state === 'queued'` | Round 4's stale-claim test fails (a parked mark is written) |

Round 2's duplicate-claim park, round 3's claim-and-sweep lock order and the parking pass against Resume still drive what they claim: each runs the fenced path, whose lock order and recheck are unchanged, and passes on the final tree.

#### Checks on the round-6 fix commit

With the disposable test PostgreSQL (`bench-intake-test-pg`), all on the tree committed here:

- `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:known-issues`, `git diff --check`: passed.
- `pnpm test:intake` (fast suite), run alone: 2,122 passed.
- PG, individually: `vm-agent-drain` (31), `session-slots` (6), `session-continuation-groups` (16), `examine-trigger` (7), `examine-lead` (1), `session-tools` (22), `stable-identity` (17), `session-questions` (18), `lot-groups` (43), `session-replacement` (4), `startup-timeouts` (8), `turn-capacity` (4), `send-gate-sequence` (6), `session-continuation` (16), `session-failures` (13), `identify` (24), `match` (45), `records-proposed` (7), `stage-outputs` (44), `step-instructions` (13): passed.
- Sequence: seeds 1–8, then a search over seeds 9–40: passed.
- Process: `tests/system/process/agents/vm-agent-drain.test.ts`: 10 passed.
- Not run locally: the full PG and process tiers, left to CI.

#### Deferred limits

None. The two Medium out-of-scope findings of round 5 (the fence-off wake scan's oldest-first limit, and its counting of other profiles' work) are unchanged.

### Review round 7 (Codex, on `2426d7d3`)

No runtime finding. Codex confirmed that round 6's claim restores `main`'s outcomes with the fence off, and that under the fence the batch lock still orders the claim against parking and the job → attempt → session recheck orders it against settlement.

It found three test gaps, each a mutation a test would miss with no defect in the code today: the held-slot start's hand-written VM command and unconditional reap proof, the API refusal tests probing health only after exit, and no sequence injection at settlement's requeue decision. Under the weak-test bar (a weak test blocks only when the missed mutation is a present defect) these are filed together as #754 (Testing, Low) and the loop stops here.

### CI on #755

The full PostgreSQL tier failed three tests, all one defect:

- `capture-process`: "actual capture web process restart …";
- `inventory-credential-process`: "a replaced token is used by the running server …";
- `live-bounds-process`: "stalled projections under the four-connection role …".

The API refused startup (`web_startup_refused`, caused by `permission denied for table agent_vm_drain_fence`). Every API start of a build without the drain reads the actor's fence (`refuseFenceWithoutDrain` in `src/main.ts`), but only `grantProcessing` and `grantAgentWriter` granted that read. The Capture web process those tests start (`tests/support/capture-process.ts`) connects as a role with only the foundation and Capture grants. It is the same Capture-only role the Capture and Media suites use to catch a missing grant.

- **Fix:** `grantFoundation` (`operations/grants.ts`), which every API role is given, now grants `SELECT` on `agent_vm_drain_fence`, beside `schema_migration`, which the same start reads.
- **Search:** `grep -rn "agent_vm_drain_fence" src` finds the existing grants in `processing/grants.ts` (`SELECT` for every processing purpose, `INSERT` for the API, `INSERT, UPDATE(completed_at)` for the runner) and in `grantAgentWriter`. Its readers are `refuseFenceWithoutDrain` and `drainFenceSet` (`vm-drain.ts`) and `drainFenced`. `grep -rn "refuseFenceWithoutDrain\|drainFenceSet\|requireDrainComplete\|enterDrain" src` finds the two startup callers below, plus the processing paths (`examine-trigger.ts`, `session-execution.ts`), which run only under processing grants.
  - `main.ts` runs `refuseFenceWithoutDrain` on every start with a database: the gap. Its `enterDrain` and `requireDrainComplete` run only for a `/3` drain or `/4` switched profile, which needs the processing grants anyway.
  - `session-worker-main.ts` connects as the processing runner (`grantProcessing(…, 'runner')`), which reads the fence.
- **Every place an API role is provisioned** (`grep -rn "grantFoundation(" src tests`):
  - Production and development (`operations/deployment-provision.ts`, `dev/setup.ts`, `dev/readonly-setup.ts`) give the API role foundation, Capture, Manual, Media and Processing, so it already read the fence.
  - Of the test helpers that start `src/main.ts`, only `capture-process.ts` (also used by `tests/fixtures/capture-browser.ts`) grants foundation and Capture alone: the failing case.
  - `manual-process.ts` grants processing.
  - `media-startup-authority.test.ts` and the local startup tests (`app/startup`, `media/media-startup`, `inventory/inventory-credential`) use the admin URL or no database.
  - The drain process tests and `dev-stack.test.ts` use the provisioned roles.
- **The other grant plans** (`db/grant-plan.ts` with `execution/grants.ts`, `review/grants.ts` and the projection plan in `operations/grants.ts`) provision the apply runner, Manual and projection roles. None of them starts `src/main.ts`.
- **Regression** (`capture-process.test.ts`): a Capture-only web process starts with no fence, then refuses with `vm_agent_drain_fence_unsupported` once one is set, with no permission error. Without the grant, its first start fails with `web_startup_refused`.

### Open items

- #753 (Medium, in merged code): without the fence, the wake scan reads its 50 oldest queued sessions and both it and the slot order count other profiles' work. Found in rounds 4 and 5; `TODO(#753)` at `wakeCandidates` and `queuedAhead`.
- #754 (Low, Testing): round 7's three drain-test gaps.
- **For task 11 or 18:** a mixed launch (a `/4` API beside a `/3` worker, or a drain API started while a switched worker is past its check) can create `/3` work after admission. `pnpm dev` starts both children with one profile, so a normal launch can't reach it.

### Review round 8 (Codex, on `3a80a1d0a`)

- Important, fixed: an in-place deployment upgrade refreshes only the API login's grants, so a separately provisioned coordinator role could refuse to start on the fence read. `tooling/deployment/README.md` now gives `0075` the same "refresh the coordinator and API roles' grants" step as `0049` and `0068`. Same class as the Capture failure (a start-path read with no grant on one supported role); the search above found no other role.
- Minor, fixed: the agents architecture said every start reads the fence; it now says a database-backed start of a build without the drain does. The caller inventory above also covers `tooling/dev/capture-setup.cjs` and `dev-services.cjs`, which grant after migrating.

## Task 8 (PR-H): the brief on the session page

- **Where the brief travels.** The history read says where each `/7` attempt's brief sits, as `briefs` beside the page's entries: the attempt id, its queue time, and the brief's stage and section counts as sealed, from the manifest the page already decodes. The entries are a read of their own (`GET …/processing/:jobId/attempts/:attemptId/brief`). Not a history entry: a brief is the attempt's input, not an inbox or outbox row, and an entry would have reached every reader of history entries (the drawer, the batch activity read) and the page's 200-row count. Not the entries inline either, as first built: review found that a page could carry any number of briefs (attempts with no rows of their own), each up to 64 stored pages, read again on every poll, the drawer's included, and that one unreadable stored page would fail the whole history. A brief sorts before every row at its attempt's queue time, and its place comes on the page whose span holds that time. Earlier inputs had no brief, so their responses keep their shape: no `briefs` key, and the brief read is not found.
- **Read when opened (Mitch's decision, 2026-11-26).** Reading every brief as its card mounted still fanned out: live updates invalidate everything under the server scope, so each hint re-read every mounted brief. The collapsed line is now built from the sealed counts the page carries, and the entries are read only when the operator opens the card, and again each time they do, under a query key outside the scope's prefix (still keyed by scope, and cleared with the cache when the scope changes), so live updates neither cancel nor re-read them. The trade-off: the collapsed line is the brief as sealed ("Brief at start · …"), so its counts include entries whose evidence was removed since and count the human section as sealed, not today's corrections; it doesn't present them as current totals. The opened brief still leaves removed evidence out.
- **What the brief read carries.** Every page of the sealed brief, from the manifest and `processing_input_page`, without what concerns evidence removed since (`withoutRemovedMedia`), as a session's read tools serve it, with its sealed sections. Each opening of the card reads under a key of its own and shows only that read, so evidence removed while it was closed never shows from an earlier read, even one still in flight, and a failed read shows as failed, not as the earlier copy. Since live updates don't re-read it (the decision above), evidence removed while a card is open shows gone when it is next opened.
- **Corrections and readings.** Each correction an observation had is listed under it, and a reading shows its markings and then, labelled "read as", its transcribed text, so moving words between them reads as a change; one with neither reads "no markings or text". A lot edit shows the quantity the operator left, and an item to keep out of frame its photo, page and region. The list of questions is headed "Already asked": not asking them twice is task 2's to enforce.
- **The drawer leaves it out.** The spec names the session page; the drawer keeps its history as before.
- **Collapsed every time.** The canvas board (D43, "Lot session hand-off") notes the brief opening on the first visit and collapsing after it; the spec's scenario has the operator expanding it to see the correction. The page always shows it collapsed: remembering visits would be new per-viewer state that neither the spec nor the tasks ask for. Open item below.
- **Examine's brief.** The canvas draws Research's brief. An Examine lead's brief reads "Brief at start · the batch", with its lots and Parts; an Images brief adds the items to keep out of frame. The empty Match and vocabulary sections show nothing until their data arrives.

### Open items

- The canvas's "collapsed after the first visit" (open on the first) isn't built; it needs a decision on remembering visits per viewer.

## Task 7 (PR-G1): the stage profile, packs and guides

### Mitch's decisions on the wording (2026-11-26)

Mitch reviewed the draft base instructions, stage packs and guide sections and approved them, with these choices:

1. **The opening under `/4`.** The packs carry the lead's instructions, the ask guidance and the catalogue guidance, so a `shared-vm-agent/4` opening leaves those three out and keeps the brief, status-line, inbox, description-style and web lines. `synthetic-session/1`'s opening is unchanged.
2. **Web search for Examine.** Allowed only to read an unfamiliar logo or marking, never to work out what the part is. Images researches nothing.
3. **Ask guidance** is sealed in the base. The `ask` tool's description keeps its unsealed copy, which isn't version-bound: only the base's copy changes with a new profile.
4. **Tags aren't Examine's.** Examine reports NOS signals, the seal and a visible NSN, never tags; tags are derived by rule in Records.
5. **Quantity.** Examine never claims a count. "Counted from the photo" is the estimate's basis, not an exact quantity.
6. **The vocabulary is the batch's.** It is the batch's retained catalogue observations (at most 100 read observations), not the whole InvenTree catalogue. Full-catalogue reads are an open item below.
7. **The Research guide has nine sections**, each under about 1.8 KB: modes, nsn-and-data-books, datasheets, identity-and-specifications, naming-and-notes, vocabulary-and-gaps, logos, logo-look-alikes and same-part.
8. **The brief's vocabulary section** is filled in this PR, from the same lookup `read_vocabulary` uses.

### Wording after review

- The Examine pack said to pass `base_revision` "on every write", but only `record_observation`, `propose_lot` and `regroup` take it (the strict `propose`, `ask` and `reply` contracts refuse it). The pack now names those three. This is a correction to the approved text, not a change of what it asks for.
- The Research guide's vocabulary section said a record missing from the vocabulary was missing from the inventory. The vocabulary is only what the batch has looked up, so it now says to report such a gap as not in the batch's vocabulary, and to check the vocabulary's templates before naming a new one.
- The Research pack's `config_gaps` line now says the same as the guide: a gap is what the batch's vocabulary doesn't hold, not what the inventory lacks.
- The base's no-repeat rule now says a question covering the same subject and any of the same fields, as the spec says, not only the same lot and fields.
- The Examine pack said a response with `suggested: true` changed nothing else. One `propose_lot` or `regroup` call can apply some changes and turn others into suggestions, so the pack now says to read the batch again before relying on its lots. The opening's unsealed lead instructions for earlier profiles keep the older sentence.
- The Examine pack and the quantities guide said an observation marked `same_item_as` counts once by the one it names. `lotItemCount` counts such a group once by its largest visible count, so both now say that.
- The base keeps the `/3` web lines for every stage, as approved; the Examine and Images packs limit their stages' web use. Until the web gates admit `/4` (PR-G2), its inputs seal web research off and its opening carries no web line.

### Guides are sealed as a whole

The guide table's rows can't be changed or deleted, but a row could still be added for a profile. So `processing/stage-policy.ts` records each stage guide's digest (`stageGuides`): the SHA-256 of the canonical ordered list of its sections' names, titles and text digests. `read_guide` serves a guide only while its stored sections give that digest; otherwise the call fails (`tool_failed`) rather than serve a section the profile wasn't sealed with.

### `read_vocabulary`'s lookup interface

- **Both a filter and paging.** `read_vocabulary({ kind?, search?, page_token? })`. `kind` is category, parameter_template, category_parameter or company; `search` (1–100 characters) keeps entries whose label contains it as literal text under Unicode case folding, so a capital sigma finds a final one. Results come 50 to a page (`VOCABULARY_PAGE_SIZE`), ordered by kind, label and observation, with the total and a `next_page_token` while more remain.
- **Tokens** are the cursor as canonical JSON in base64url: a digest of the kind and search, a digest of the matching list (its observations in order) and the offset. Digests keep a token within the 512-character token bound whatever the search. A token continues only the kind and search it came with; any other call with it is a correctable `validation_failed`. When the matching records change between pages, the token is refused as `stale` and the session reads again from the first page, so no entry is repeated or skipped. Tokens aren't bound to the attempt: the read is of the session's own batch and writes nothing.
- **Current, not sealed.** The brief's vocabulary section is the list as sealed; `read_vocabulary` reads it again from the batch now, in one query of its read observations (`observationsInTransaction`), with the same projection (`processing/vocabulary.ts`), so a lot added during the read can't fail it. Observations from an earlier target context are left out, since a proposal can't cite them.

### How `/4` is reached before activation

- `configuredInputVersion` seals `/7` for `shared-vm-agent/4` when `ProcessingConfig.stageInputs` is `local`, as for `synthetic-session/1`. Configuration can't select `/4` (`INTAKE_PROCESSING_PROFILE` refuses it, with or without the switch), so only tests reach it.
- `/4` is stage-only: sealing a `/6` input for it is refused as `unsupported_processing_profile`, and its `/6` fields are checked only as part of the `/7` input.
- `webAccess()` stays `/3`-only until PR-G2 changes the web-policy gates together, so `/4` inputs seal web research off. The packs and base keep the web lines; they apply once activation turns the gates on.
- Tests run `/4` sessions with the synthetic driver (`formedBatch` takes the profile). Admission, pairing and the VM path stay PR-G2's.

### Open items

- **Full-catalogue vocabulary.** The vocabulary is the batch's observed catalogue records (at most 100 read observations), not InvenTree's whole catalogue. Reading the full catalogue needs an InvenTree reader in the API process, since the session worker has none; until then Research mostly proposes new categories and reports gaps.
- **The ask picture wording.** The base keeps BI-019's ask guidance as approved, which asks for a caption "naming what to look at and why it is shown", while a figure has separate `caption` and `why` fields. The `ask` tool's schema names both; a later profile may say so in the base.
- **The session page doesn't list vocabulary entries.** The brief on the session page (PR-H) shows the entries it knows; a Research brief's vocabulary entries are left out of the opened card, and its collapsed line doesn't count them.

## Task 10 (PR-E2): image tools, `propose_images` and the Images review

### Decisions the plan left open

- **Where the review's pictures come from.** `propose_images` queues each crop as an unmarked view render in the question figures' queue (`processing_figure_render`, rendered by `render_view` with recipe `/2`'s light step), and `processing_proposal_image` keeps the view while the proposal names it. `preview_images` stays synchronous through `media-preview/1`; the decoder's own tests prove its crops and the derived crop are the same pixels.
- **Confirming is a media edit.** `select_images` (`media/image-selection-edit.ts`) takes the recipes the operator keeps, derives each through the ordinary derivation path (reusing a queued or ready derivation of the same recipe; a failed one is never reused, so it can't be replayed), and appends the lot's set to `media_image_selection`. Items name the derivation (`derivation_id`), since a new crop has no version until the worker publishes it; the derived version has the same id. The set holds one Part image and up to eight ordered stock images, and creates no effect: PR-F reads it.
- **A selected crop whose derivation fails stays in the set** and reads as failed in the review; preparation is to block on it (PR-F).
- **Redo is a chat message.** "Ask Images to redo one" sends an operator chat message to the proposal's Images session naming the crop, its role and source, and what to change.
- **Extras aren't attached.** The board shows an "Attach to the Part" checkbox on an extra, but the plan's selection keeps only a Part image and stock images, and PR-F has no effect for a Part attachment from Images. An extra is shown with its flags and the line "Extras aren't attached; crop it yourself in Capture to keep one." Open item below.
- **Confirming names the review's revision.** The review read carries the media revision it was read at, and a confirmation sends the revision the operator's choices were based on, so a change in another tab is a conflict, never a silent replacement. A lot confirmed or cleared to no images reads as that, not as never confirmed. Crops that aren't rendered can't be chosen.
- **Image tools recheck after rendering.** The session and the photos are checked again once the decoder returns, so an image of a photo removed meanwhile is withheld; the run's spent budget and the pages' total size are refused before any page is read. `propose_images` takes only photos in the lot's scope now (linked to it, or holding one of its active observations), and refuses a recipe given twice.
- **The final check comes after encoding.** An image tool's last check, under the batch's share lock and then the session's, runs once its image is encoded, so nothing removed meanwhile reaches the agent. Grid and logo tools read originals only. A crop's photo must be one of the proposal's cited sources, so removing it stales the proposal. Labels are refused when the decoder would count them too long (it counts UTF-16 units).
- **Image tool calls are bounded per worker.** At most two image tool calls run at once in a worker (`IMAGE_TOOLS_AT_ONCE`); another is refused as `capacity_reached` before it reads any page. A call holds its slot until its image is encoded and authorized, so pages, decoder packets and encoded images stay bounded whatever the dispatcher's queue.
- **Newest by publication.** The review orders each lot's proposals by attempt and then by the attempt's outbox sequence, not by the outbox's timestamp, which is a transaction's start time.
- **The review waits for what the operator saw.** Confirm waits until every chosen crop's picture has loaded; matching confirmed images to crops compares role as well as recipe, and a confirmation that would drop confirmed images says which; a redo request is written for the proposal it was started on until the operator retargets it; an uncertain confirmation can always be retried exactly. A confirmation or redo in flight holds the navigation guard from the moment it is sent until its receipt, a definite refusal or an explicit discard. Untouched defaults can't confirm while crops are still rendering or as an empty set; keeping none is the explicit "Confirm no images". A redo message names the proposal and the crop's region and page. After a confirmation the controls stay locked until the reads show it, so no later edit is erased; stock images keep their confirmed order, a newly ticked one going last; a redo draft whose crop or proposal changed holds the guard until it is sent or discarded.
- **A confirmation takes only the lot's photos.** `select_images` refuses a recipe whose photo isn't in the lot's scope now (`image_source_outside_lot`), so an old proposal can't confirm a photo since moved to another lot. It doesn't require the recipe to come from a proposal or its render to be ready: confirming is the operator's act, and the review only offers rendered, loaded crops.
- **A worker without image tools says so.** The image tools refuse with their own code, `tool_unavailable`, so the synthetic Images session publishes nothing on such a worker and fails its turn on any other refused preview.
- **Crops have no title.** `images/1` gives a crop no name, so each card is titled "Crop N" where the board names it.
- **The tool profile.** The image tools join `native-session-stage-tools/1` without a new tool profile, as `read_guide` and `read_vocabulary` did in PR-G1: no configuration seals `/7` before PR-G2.
- **Negative angles in media recipes.** `canonicalMedia` refused negative integers, so a recipe `/2` straightened anticlockwise couldn't be retained; it now accepts any safe integer. Bytes it accepted before are unchanged.
- **The PR-E1 open item** is closed: recipe `/2` is now a derived version's recipe (`MediaDerivedRecipe` in `MediaVersion`, the snapshot's derivations and the media-input manifest), and the server parses the preview, grid and logo-match outputs (`media/decoder-output.ts`). PR-E1's other open item, two PNG header cases covered only by the header check, has a 14-byte IHDR case and a direct chunk-scan test.

### Departures

- **2026-11-27, task 10:** the server tool tests (`tests/functional/pg/agents/image-tools.test.ts`) were written after the handlers, not before; a negative control (the Images-only check removed from `preview_images`) made them fail. The relay, media selection and frontend tests failed first.
- **2026-11-27, task 10:** the worktree was installed with `pnpm install --frozen-lockfile --offline`, as in task 2, because contracts changed; the lockfile is unchanged.
- **2026-11-27, task 10:** the fixes for the first review round (an image returned after its photo was removed, a photo moved out of the lot, a second recipe on a page left unchecked, confirmation against the review's own media revision, drafts and unresolved requests kept per lot) were written before their regressions; each regression fails on the earlier code.
- **2026-11-27, task 10:** the relay stages the image tools' replies on the `shared-vm-agent/3` tool-worker route the coordinator has today; the packaged `/4` worker and the dispatcher in the coordinator are task 11's, as the task says. (Now task 14's, delivered by PR-G2a, #510.)

### Open items


- An extra crop has no way to be attached; attaching one to the Part would need a selection role and a PR-F effect.
- The coordinator doesn't yet refuse image tools without a dispatcher socket; that comes with mounting the socket (task 11; now task 14.2, delivered by PR-G2a, #510).
- The relay accepts any image type listed in a reply's `images`; the host sends only PNG or JPEG.
- A `propose_images` whose commit acknowledgement is lost reports a tool failure, as `propose` does, rather than `outcome_uncertain`; a retried call could publish a second proposal.
- After a confirmation, a failed read-back unlocks the review's controls with the earlier selection on screen until the next read; the controls should stay locked, the save shown as confirmed, until a read reaches the confirmed revision.
- A lot whose newest proposal has only extras can't clear its confirmed images from the review; a dedicated "Clear confirmed images" action is open.
- A crop whose view render failed after its retries (for example while the decoder was down) stays failed; a redo that proposes the same recipe reuses that failed render. Requeuing a transiently failed render for a new proposal needs the runner to update render rows, which it can't today.
- `header-work.test.ts`'s "rotated target context fences cached connection observations" fails on the trunk too, unrelated to this change.

## Task 9 (PR-I1): multi-lot Research and Images sessions

### Mitch's decisions (2026-11-30)

1. **Failure requeue.** When a group's session fails, each lot it hadn't finished is requeued automatically once, as an unclaimed lot. If its next group also fails, the lot stays Failed until Start fresh. This bounds billable retries.
2. **Inbox, a departure from the design.** Each lot's inbox items stay on its own job lineage, so the existing per-job cursor is the per-lot cursor; a released lot's pending items move with it because they were never on the group's lineage. A group's session reads its own group lineage plus each active member lot's lineage. The group lineage carries only group items: lot releases (`lot_left`), `match_hold`, and chat sent from the session drawer. Batch instructions reach a group's conversation once per lot, deduplicated by instruction id. The design's "Multi-lot sessions" section is updated to match.
3. **PR-I is split in two.** PR-I1 (task 9) is the server core: the migration (group lineages `agent_session_lineage`, memberships `processing_attempt_lot`, `processing_lot_group`, the nullable current attempt and the `unclaimed` job state), the grouped claim, capability and handler projection to the lot, routing, release and requeue, failure requeue, recovery, unclaimed jobs and `/2` receipts, the two caps in agent settings with the Settings › Agents › Sessions steppers, and PG and process tests, on `feat/agent-stage-inputs-outputs-lot-groups`. PR-I2 (task 13) is the Processing read showing unclaimed lots and groups, the session rows and pages naming their lots, and the demo video, on `feat/agent-stage-inputs-outputs-lot-group-ui`, after PR-I1. BI-023 PR-F waits for PR-I1, and PR-G2 for both.

### Mitch's decisions (2026-12-01): the structural rework

On 2026-12-01 Mitch confirmed that session drawer chat stays queued while every lot waits on Match. It takes no slot until a member can run.

Review round 7 kept finding blockers in the group model's lifecycle edges, so Mitch decided on these structural changes to PR-I1.

1. **Lot-work state machine.** One module, `intake-server/src/processing/lot-work.ts`, owns every lot-job transition. `queueLotWork` queues the job as `unclaimed` under the next `processing_job.queue_generation`. `claimLotWork` takes the entry the claim read, by its generation, or the claim fails whole. `endUnclaimedLot` and `endUnclaimedStages` end an unclaimed entry as superseded, cancelled or failed, and only the entry with the generation they name. `leaveGroup` ends a lot's membership as released, finished, cancelled or failed while the group goes on. `finishLotWork` finishes a lot because Match skips the stage. `settleFailedGroup` applies the failure requeue-once. A Start fresh records `processing_lot_restart`, which earns the lot a failure retry again.
2. **One membership-aware view.** `processing_lot_work` (migration 0062) gives the lot job, its current attempt, its own membership state and input in it, and its group's lineage. Per-lot readers (the Match queue scans, the Processing read's selected jobs, Start fresh and the group lookup) read the lot's input from it instead of their own joins.
3. **A one-lot claim is always a group.** There is one code path, and `read_token` applies to every claimed session. Only the tests' `requeueLot` fixture still seals a `/7` lot attempt outside a group (`ungrouped`), standing for retained `/7` inputs sealed before groups.
4. **One delivery module.** `intake-server/src/agents/session/lot-delivery.ts` owns a group's delivery lineages, pending counts, live-steering deliveries acknowledged per lineage through the accepted prefix, `read_inbox` with its signed `read_token`, and whether a group is owed a turn for an acknowledged mode. Interleaving tests cover a lost `read_inbox` response, a lot released between a read and its acknowledgement, a forged token, and a claim whose queue entry changed.
5. **The review bar from round 8.** A claim, slot, recovery or cancellation race finding blocks only with a concrete interleaving that gets past the generation check or the state machine and leaves a lot stuck, double-claimed, lost or wrongly Done; anything else in those areas is should-fix. Identity and Match currentness keep the narrowed bar. Review stops at round 12 if blockers keep appearing in one area.

### Decisions the plan left open

- **Each lot keeps its own sealed input.** A group's attempt keeps its anchor lot's input; every other member's `/7` lot input, sealed at claim with the group's lot ids and cap (`group`), is named by its membership, so per-lot checks (scope, citations, the Match gate, pins) read the lot's own input.
- **Every claim is a group, including a one-lot claim** (Mitch's decision, 2026-12-01). A claim seals what the lot is allowed under at that moment (its Match outcome and mode, identity revision, pins and binding), not what the caller queued it with; a lot Match doesn't allow stays unclaimed, and one whose outcome skips the stage ends superseded. Claimed sessions share one code path, and `read_token` applies to each. Only the tests' `requeueLot` fixture seals a `/7` lot attempt outside a group, through the `ungrouped` option, standing for retained `/7` inputs sealed before groups; such a lot runs on its job's lineage.
- **Lineages.** `agent_session_lineage` holds every job's lineage (backfilled, then added by a trigger on `processing_job`) and each group's; `agent_session`, the inbox and the cursor reference it. Every attempt keeps a membership for its own job (backfilled and added by a trigger on `processing_attempt`), so the job's current pointer, questions and answers reference memberships uniformly.
- **The principal acts as the lot.** A group's capability lists its active lots; a lot-scoped tool call (`read_lot`, `propose`, `ask`, `propose_images`, and evidence and image tools by the versions their arguments name) runs as that lot, with its job, lineage and input (`principalForLot`), so the existing per-lot checks apply unchanged and a lot the group doesn't hold now is refused (`validation_failed`, or `tool_not_allowed` for `read_lot`).
- **`read_inbox` in a group** returns `read_token` naming, per lineage, the last item it gave; the next call passes it to acknowledge exactly those. `after_seq` is still required by the contract and ignored for a group. Items name their `lot_id`. A turn's live steering numbers its deliveries and acknowledges each lineage only through the prefix the provider accepted.
- **`match_hold` and `lot_left` are revision changes** on the group's lineage, not new inbox kinds, so history, activity and delivery read them unchanged; the group lineage is delivered ahead of the lots', which is the hold's own path.
- **Media.** A group's command pins the union of its lots' media scopes; each lot's input still seals its own scope. The claim adds a lot only while the union stays within one input's 64 versions. Jobs are locked after media, in the global lock order; the batch's capture lock already orders the claim against Start, cancel and regroup.
- **Proposals' lots.** `processing_proposal_job` maps a group's proposal to its lot's job, for the readers that tell a proposal's session about it and for the Processing read, which lists each lot job's own proposals.
- **Answered-question delivery (9.1.1).** A lot's answer item stays on its own lineage, so a released lot carries it with its answer identity and first read time, and each lot's cursor advance is logged in `agent_session_ack` as before. An `ask` runs as the lot it names, so its figures must cite evidence in that lot's scope, as proposals must. Tests of a moved lot's Answered card and of a cross-lot figure aren't added here.
- **Failure settlement** runs in the claim pass on `agent_writer`, which may repoint jobs; the runner settles the session as failed as before.

### Departures

- 2026-11-30, task 9: the worktree was installed with `pnpm install --frozen-lockfile --offline` because contracts changed; the lockfile is unchanged.
- 2026-12-01, task 9: the PG tests were written alongside the implementation rather than failing first, as in tasks 2–4.

### Open items

- **The Processing read lists a lot job only once a claim gives it an attempt**; an unclaimed lot, and a session naming its lots, are PR-I2's (task 13). Done in task 13.
- **Group opening (implemented 2026-12-01).** The 48 KiB brief budget is divided equally between the shared batch section and each active lot. Matching batch facts are shown once. Each lot receives its own redacted, sealed entries and a continuation for its own pages.
- **Not covered by tests here:** the per-lot ordering cases around a declined delivery and a crash after an acknowledgement through an actual supervisor restart, a group whose combined evidence passes 64 versions, a held lot's chat at sequence 10 beside a runnable lot's answer at 11, an all-held group woken by one lot's decision, and the anchor lot released while a peer settles and resumes.

## Task 13 (PR-I2): lot groups in the Processing read and session views

### Departures

- 2026-12-06: the Processing read lists unclaimed lot jobs through a read of their own, `unclaimedJobs`, appended to the snapshot, instead of left-joining `selectedJobs` through the nullable attempt as the task's scope says. `selectedJobs` also feeds the activity, summary and brief readers, which decode each job's input. A left join would have put a null attempt and input into every one of them.
- 2026-12-06: only `unclaimed` jobs are listed. A queue entry that ended before any claim (`cancelled`, `superseded` or `failed` with no attempt) stays out, as before. Such a lot's step reads Not started rather than its ended state, and the 100-job snapshot isn't spent on entries that never ran.
- 2026-12-06: `ProcessingJob`'s attempt fields became optional, absent only for an unclaimed lot. No new contract version was added, because the frontend and server ship together.
- 2026-12-06: the PG test was written first and failed on the missing unclaimed lot. The frontend tests were written after the implementation; negative controls (one session per job again, and titles without the lot count) made them fail.

### Decisions the plan left open

- **A session page after a profile switch.** A job whose current attempt isn't a session (the earlier native runner's) now leads its session page with its newest session, as the Agents list opens it, rather than naming a current attempt the page doesn't list. Its Start fresh stays disabled there, since the job's live attempt differs.
- **Which lots a row names.** A group's row lists every membership of its attempt, the anchor lot first and then in the order they joined. Each lot shows its own job's state while active, "Waiting on Match" while Match holds it, and how it left otherwise ("Left this session" when released, which says nothing of a later claim, then Done, Cancelled or Failed). A one-lot group keeps the lot's own title and lists its lot only while Match holds it, the one status its title and state can't say.
- **Agents-list keying.** BI-019 keyed rows by each anchor job's newest attempt. Once a group's anchor lot moved on, the group dropped out of the list while it still ran and held a slot. A row is now each lot job's newest session (its current attempt, or the newest it took part in while it waits), keyed by the anchor job while that is the anchor's newest and otherwise by the first lot whose newest it is, so a row's job opens its session. A job's newest session follows the session history's rule: its current attempt while that is a session, else the newest session it took part in; an earlier native-runner record, with no session state, is listed only for a job with no session, and beside a session folds only while it still holds a slot or the lane, so every counted place shows somewhere. The batch's first start still reads every attempt with a session record, the earlier native runner's included. A session that is no lot's newest folds under the row of its anchor lot's newest session and names that lot, whose page opens the row's session and lists it, since a row's own page lists only the attempts its job took part in. A folded session still holding a slot says so and is carried past the 20 a row folds. Rows page by queue time and attempt, and the client merges pages by job and by attempt. Two earlier versions were dropped after review: rows keyed by each lot's newest session by queue time (it folded attempts under rows whose page couldn't show them), then rows kept by anchor with orphaned groups added (a chain of claims could still hide a running group, and a row could open another group's page).
- **Unclaimed wording.** An unclaimed lot's step pill says "Waiting for a session" (`lotStepWord`), keeping the Queued tone and glyph. Paused batches still read Paused.

### Review loop

**Scope.** The Processing read lists unclaimed lot jobs and each session job's earlier sessions; the Agents list, Processing's session rows, the session drawer and the session page show a lot group as one session naming its lots; each row, folded attempt and link opens a page that shows what it names; the step card's earlier-attempts fold; "Waiting for a session" and "Waiting on Match" wording.
**Non-goals.** The grouped claim, routing, release and requeue (PR-I1); Match pagination; PR-G2's live requalification; live push of session activity (BI-028).
**Blocking bar.** A defect an operator reaches in normal use of a batch with lot groups: a row, fold, link, count or drawer that shows, opens or answers the wrong session or lot, or loses an answer. Fixture-only paths and rare paging or ordering races are recorded, not fixed in the loop.

**Not converging (rounds 3 to 5).** Each round found one more place where a row, fold, link or drawer pointed at something its page or state didn't show: round 3 the folded attempts' anchor links, round 4 a legacy record holding a slot and the first-start window, round 5 the drawer's questions from other lots, a legacy folded attempt's link and the step card's count. The shared rule: everything the list or the Processing read points at is on the page it points to, and a group's drawer shows every lot of its live attempt. `assertPagesShowRows` (`tests/functional/pg/processing/lot-groups.test.ts`) now states the whole server side of that rule and runs in five group scenarios: a row's job opens its session, naming the same lots in the same states, a folded attempt with a session is on its lot's page and one without is on none, and each step card's `earlier_sessions` matches its page. The drawer's side became attempt scoping in round 6 (below).

**Round 5 (Codex, on 8e07a1ea), fixed.**
- (Important) The group drawer asked only the row's lot's questions. It now takes every lot sharing the live attempt; the closed and Answered groups follow the same helper, found by the impact check.
- A legacy (no session state) folded attempt linked to a page that never lists it; it has no link now (`foldedPageHref`).
- The step card hid its fold on a lot whose group numbers attempts on another lot. The read carries `earlier_sessions`, counted by the session history's rule, and the card reads it.
- "Moved to another session" became "Left this session", since a released lot may still be waiting for a claim.
- The batch-summary cap is 1,000, not 200, and the first start reads attempts with a session record (`accounted`).

**Round 6 impact check (before round 6).** `groupOf`: readers are the open list, `questionLink`, `DrawerAnswers` and the closed and Answered groups; a drawer kept for an unsaved draft after its session left uses the kept job and any lots still sharing its attempt. `earlier_sessions`: set only for jobs with a session state and skipped when the read skips sessions (summaries); its only reader is the card; `attempt_number` keeps its other reader, the card's "Attempt N" label, which names the attempt's own number. `foldedPageHref`: its only caller is `earlierFromList`. Wording: no other copy used the old label.

**Round 6 (Codex, on c6c79ebc): four Important, same class again.** Codex named the cause: a lot job is the route to a session, not its identity. Mitch's decision (2026-12-08): rework the drawer and page so the attempt is the session's identity, rather than narrow the drawer to one lot.
- A session view shows exactly what its attempts asked: `questionsInSessions` (`processing/source.ts`) picks questions by `attempt_id`, whichever lot's job holds them. The drawer passes its attempt, for its open, closed and answered questions; the page passes the attempts its history lists, for its Answered group. This replaces `groupOf`, which took every question of a job sharing the attempt, an earlier session's included.
- A page's history includes another lot's inbox items (answers, chat, evidence) that arrived while both lots were in one of its sessions, by their memberships' `joined_at` and `ended_at` (`historyRows`). Each such row is read against its own lineage's cursor, and the lineage, not a constant, breaks ordering ties, since lineages number their items separately.
- The drawer titles a group as its row does ("Research · 2 lots", `SessionDrawerSubject`), lists its lots as the page does (`groupLots`, now in `processing/source.ts`), and names each question's lot on its form, visibly and in its accessible name, while the session serves several lots.
- The drawer header counts every attempt but the shown one as earlier, by ID: numbers repeat across a group's anchor lots.
- `assertPagesShowRows` also compares each row's lots with its page's. The notes' scenario count is corrected.

**Round 7 impact check.** `questionsInSessions` readers: the drawer's open list, `questionLink`, `DrawerAnswers`, closed and Answered groups, and the page's Answered group; the step page's Answered group still takes the step's jobs. A question from an attempt with no session (the earlier native runner's) is no longer in a page's Answered group, since no page lists that attempt. `historyRows` peer items: read only by the history route; `activity.ts` builds its own rows and keeps its constant tie-breaker; an old cursor holding the constant is read as the page's own lineage (`readCursor`, added in round 7). `SessionPage`'s `answered` became a function; its only caller is the workspace. `SessionDrawerTop`'s new props have one caller. Searched `answeredGroup(`, `storedHistoryRow(`, `INBOX_ORDER_ATTEMPT` and `attempt.number <`: no other site compares attempt numbers or reads a job's questions for a session view.

**Round 7 (Codex, on 8a808690): four Important, no Critical. All fixed.**
- Two lineages' inbox items with the same sequence number had the same entry ID on a page. A peer lineage's entry is now `inbox:<lineage>:<seq>`; the page's own keeps `inbox:<seq>`, which pending-send receipts match.
- An open drawer took the job's next session when a requeue moved the job on. The drawer now keeps the attempt it opened on (from its row, or the first read that holds the job live), carries it through the answer reload, and closes once the job's live attempt differs, unless it holds an unsaved answer.
- A group whose anchor lot was cancelled routed its row, and so its drawer and composer, through the cancelled lot. The row is keyed by a lot still in the session first (`listed` in `agents/session/sessions.ts`). A lot whose membership ended while the session goes on can't send from its page or drawer, and says why (`leftSessionReason`); a session that ended for every lot keeps its composer as before.
- A lot back in the queue lost its earlier sessions' questions from the read, so the Answered folds lost them. Unclaimed jobs now carry their retained questions; any still open reads as superseded, since the job has no attempt. A lot cancelled before another claim leaves the read: #454.
- (Minor) A legacy cursor holding the constant tie-breaker is read as the page's lineage (`readCursor`).
- (Minor) A failed group's "Open lot in Review" link is named for the lot it opens, not the group's count, in the Agents list and Processing's rows.
- (Minor) `SessionDrawerSubject` moved to its own file; `drawerAttemptOf` is shared by it and the drawer header.
- (Minor) The frontend group fixtures cite the intake-server code for each behaviour they model.
- (Minor, deferred) The PG tests don't walk a page boundary through peer inbox items or check peer acknowledgements across pages. The page reads use the same cursor and acknowledgement code as single-lot pages; follow-up with #450's paging work.

**Round 8 impact check.** `listed` order: its readers are the row's `job_id` (drawer, page link, composer) and `NOT EXISTS (… listed …)` for orphan counts; neither depends on which member keys the row, and each job still keys at most one row, since `served` holds only each job's newest attempt. `assertPagesShowRows` runs on the new scenario. Peer entry IDs: read by the page's conversation keys, `newestInboxSeq` (own lineage only, by its `^inbox:(\d+)$` pattern) and the contract pattern, which was widened and regenerated. Drawer attempt: `setSessionJobId` has two callers, the row opener (passes the row's attempt) and the close (null); a route change and a session link start unpinned and pin on the first live read; `sessionLeft` already closes a drawer whose live job is gone and keeps one with an unsaved answer; `drawerRestore` carries the attempt. `leftSessionReason`: read by `SessionPage` and the drawer's `SessionPanel`; it also disables the unconfirmed-send retry, through `sendUnavailable`. Unclaimed questions: the step page's Answered group now includes a waiting lot's earlier answers, as it did while the lot was claimed; open counts skip superseded questions; figure states and the per-job cap cover the waiting jobs; summaries (`sessions` false) still read no questions. Searched `unclaimedJobs(`, `staleOpenQuestion(`, `sendUnavailable` and `setDrawer(`; every match is listed above.

**Round 8 (Codex, on df114ecf): two Important, two Minor, the same class.** A drawer kept for an unsaved answer read the job's history, so after the lot moved on its header, activity, composer and link showed the next session; and a group's row and composer could route through a lot Match holds, whose lineage the group skips. Mitch's decision (2026-12-08): finish the redesign so a session view reads and sends through the session it shows, with up to two more review rounds.
- The drawer reads its job's history pinned to its attempt (`attempt_id` on the history read): the attempt's own outbox and the inbox items of its lots while each was in it, with that attempt as the read's current one. A kept drawer keeps showing the session it opened on.
- A send names the session it is for (`attempt_id` on the inbox submission). The server refuses it (`session_not_reading`) unless the job's current attempt is that session, its membership is active and Match isn't holding it. The composers say why a lot can't send, before trying.
- A group's row is keyed by a lot still working in it (active and not held), then any active lot, then as before.
- The drawer pins its attempt only from a fresh read, never a restored snapshot's stand-in ID.
- Departure from the plan put to Mitch: the server refuses a send through a lot that can't deliver it rather than choosing another lot. A send's receipt, pending-send matching and idempotency are all per lineage; routing a send to another lot would have needed them rebuilt across lineages. The composer names a lot to send from instead.

**Round 9 impact check.** Searched `CLASSIFIED_SESSIONS`, `scopeParameters(`, `submitSessionInbox(`, `readSessionHistory(`, `useNewestHistory(`, `readNewestHistory(`, `'newest'`, `leftSessionReason` and `setSessionJobId(`.
- `listed` now takes `$9`, the held lot jobs (`heldGroupLots`); the page, count, batch-summary and earlier-attempt queries shift their own parameters by one; only `listed` reads `$9`, and the counts don't depend on which lot keys a row.
- `submitSessionInbox` has one caller, the inbox route, which passes `attempt_id` only when the request names one; Ask and Tell Examine send without it, so they are unchanged. The check runs after the receipt replay, in the submission's transaction.
- `readSessionHistory` has one caller; without `attempt_id` it reads as before, and the 404 check applies only to a pinned read. Nothing pages a pinned read: the drawer reads only its newest page, and the page reads unpinned.
- `useNewestHistory` serves the drawer's panel, top and title, all with the drawer's pin. `JobEarlierAttempts` read the unpinned newest page under the old key; it now uses `newestHistoryKey` with no attempt, the drawer's key before it pins. `retireCoveredSends` finds every newest read under the job's prefix. A pinned read of an earlier session can keep a saved send from retiring until the cache drops it (5 minutes); a kept drawer can't send, so the send never shows there.
- `sessionSendReason` (was `leftSessionReason`) is read by the page and the drawer's panel; it now also refuses a lot Match holds while another lot works on.
- `setSessionJobId` has two callers: the row opener, which pins only from a verified read, and the close. The in-render pin waits for a verified read too, and `drawerRestore` carries only a pin set that way.

**Round 9 (Codex, on d3d57af7): five Important, the same class.** The attempt still dropped out of navigation, retries and some projections. Fixed, each test first with a negative control:
- "Open full session" opened the lot's next session: the page route takes an attempt (`…/sessions/<job>/<attempt>`); the drawer's links name its pinned session, and that page reads only that session's newest and older pages.
- The page sent without naming a session, and the drawer could send before it pinned: every send now names its session. The page sends to the session it shows (the route's, or the history's current one) only while the verified Processing read shows the lot in it; the drawer sends only once pinned. A `session_not_reading` refusal says the message wasn't sent instead of leaving it unconfirmed.
- A retry could send a lost message to the lot's next session, and a session's pending text could show in another's drawer: pending sends are kept per session (`pendingSendKey` takes the attempt), so a retry replays the same request and only reads of that session, or of all the job's sessions, show or retire it. Rows are numbered per lot, so the matching floor stays the lot's. On the server, a replay that names a session returns the receipt only when the saved item belongs to that session, by the history's own-item rule (`session-spans.ts`), derived rather than stored.
- A kept drawer counted the lot's next session as an earlier attempt: `earlierAttemptsOf` takes the shown attempt and returns only those before it; the step card counts from its own attempt.
- A failed ungrouped session replaced by Start fresh keeps an open membership (`supersedeJobAttempts` ends only live ones), which hid the new session's messages from its pinned history: a membership without an end ends when the lot's next one began (`sessionSpans`), for own and peer items alike.

Limits left: a replay without `attempt_id` of a message sent naming a session still returns its receipt, as before; the job-level page shows only the current session's unconfirmed send, so one left from an earlier session is retried from that session's drawer or page.

Found while checking: #458, an App test of Settings' back link that fails since 2026-12-08 on `d3d57af7` too, likely time-dependent; not part of this change.

**Round 10 impact check.** Searched `pendingSendKey(`, `usePendingSendKey(`, `SessionChatPanel`, `sessionPageHref(`, `'page'`, `earlierAttemptsOf(`, `historyRows(`, `sessionSpans(`, `ownItemInSession(` and `appendSessionInbox(`.
- `usePendingSendKey` has two callers, the drawer's panel and the page, both now passing the session; `pendingSendKey`'s other caller is its test. `retireCoveredSends` reads the session from the store and filters reads by the key segment after `newest`/`page`; a key without one counts as all sessions.
- `sessionPageHref`'s other callers (rows, step cards, Images, answered items, history links) pass no attempt, so they open the job-level page as before; only the drawer's two links name one.
- The `'page'` key is read only by `useSessionPageHistory` and `settledReads`.
- `earlierAttemptsOf` has two callers, the drawer header and the step card, both changed.
- `historyRows` has one caller; `sessionSpans`/`ownItemInSession` are used by it and by the inbox replay. Of the six `appendSessionInbox` callers only the HTTP route sets `attemptId`, so answers, revisions and notices replay as before.

**Round 10 (Codex, on 7a2a3ec1): five Important, one Minor; stopped for Mitch.** Four are the same class (a session view's content or links still depend on the lot that opened it, or on the job): a pinned page's dividers, header and Answered fold use every attempt's headers; history-row folds and Processing/Agents row links still open the job-level page; a pinned group read through a lot that left omits the other members' later answers and proposals; and an unconfirmed send can't be retried once the lot moves on, though the server would replay its receipt. The fifth is separate: the session page's answer forms don't name their lot when two members get the same question. Minor: the retirement tests use only legacy keys, so they don't exercise the attempt filter. Rounds 3–10 have each found more cases of the first class, so the loop isn't converging case by case. The rule to test directly: a session view is a function of its attempt alone, so a pinned read through any of its lots is the same, and every link and send from it names that attempt.

**Round 10 fixes (Mitch's decision, 2026-12-08: test the rule, fix, one more round).** The rule is now tested directly: a PG test reads one group session pinned through each of its lots, after one left and another was answered and messaged, and requires the same content; `sessionPageHref` takes `attemptId: string | null`, so every link chooses one session or the lot's whole history, and a DOM sweep checks a pinned drawer's session links. Fixes, each test first with a negative control:
- A pinned read selects by session: the attempt's whole outbox, every lot's proposals included (`members` in the resolver's context), and each member lot's own items that belong to it by the span rule. Unpinned reads keep the opening lot's view.
- A pinned page narrows the read to its session's header, so its header, dividers and Answered fold show that session alone.
- History-row folds, the failure link, Processing and Agents rows, earlier-attempt links, Images' "Open session" and answered questions' links name their session; only a link with no session in hand opens the lot's whole history.
- A retry repeats its saved request, so it's gated only by a wait for a read, an archived batch or an unpinned drawer (`retryUnavailable`), not by whether the session still reads the lot; a cancelled session's panel offers it too.
- The session page's answer forms name their lot when the question's session holds more than one.
- The retirement test exercises per-session keys.

**Round 11 impact check.** Searched `historyRows(`, `resolveHistoryEntries(`, `context.jobs`, `sessionPageHref(`, `retryUnavailable`, `sendUnavailable`, `nameLots` and `onlySession`.
- `historyRows` has one caller; only a pinned read sets `members`, which the resolver reads only for proposals; inbox IDs still follow `jobs`, so the activity read and unpinned reads are unchanged.
- Every `sessionPageHref` caller passes an attempt or `null` (checked by the type); `null` is passed only where no session is in hand: a workspace opening a job with no row, and links whose context or proposal names no attempt.
- `retryUnavailable` is set by the drawer's panel (unpinned only) and the page (the workspace's read and archive reasons); `sendUnavailable` is unchanged.
- `nameLots` is set by the drawer and now the page; `onlySession` is used only by the page.

**Merging `interactive-app` (restored-history boundary, #369).** That change gates chat sends with a write gate, keeps unsent chat text as a draft, and renders a cancelled session through the same panel. The merged panel keeps both:
- `deliver` takes the gate and returns `saved`, `refused` or `unconfirmed`; a send discarded or fenced off by a boundary counts as unconfirmed.
- A retry is blocked by the gate or `retryUnavailable`, not by the session no longer reading the lot, and shows in a cancelled session as well.
- The chat route passes `outdatedWrite(request)` and the named attempt.
- Closing the drawer clears its session's draft, and any draft typed before the session was pinned (`UNPINNED_SESSION`, now shared by the drawer and the page).

**Round 11 (Codex, on 3061888d): no Critical, five Important, three Minor; stopped for Mitch.** The shared cause is the same class: the opening lot still controls some of a session's behaviour.
1. A named send is checked against its session when accepted but stored by lot lineage, so after the lot leaves the group an unread message can reach the lot's next session.
2. A group's unconfirmed send is held under the lot it went through, so reopening the session through another lot hides its Retry.
3. A draft typed in an unpinned drawer vanishes when the first verified read pins the session, and closing then deletes it.
4. A row drawn from a restored snapshot can link to its stand-in attempt ID, which the history read doesn't know.
5. A pinned page's opening brief and first divider come from the lot in the URL, not the session.
Minor: the boundary check isn't applied to a decoded refusal; earlier-attempt folds name attempts without linking them; the drawer's retry isn't gated on archive or a pending read, and the notes overstate `sessionPageHref`'s `null` callers.

**Round 11 decision (Mitch, 2026-12-08): register all eight and merge.** No round-11 finding was Critical. The five Important and three Minor findings are #459 to #466, each marked with a `TODO` at its code site; a follow-up change would make the session, not the lot, own sends, drafts and the opening brief.

**Execution.** Each fix's test was written first and failed; each fix, removed again from a backup copy, made its test fail, and the file was restored from the backup and checked with `cmp`.

### Open items

- `App.feature.test.tsx`'s "Settings opened from a batch Review route names it, and reload and Back keep the link" fails on the trunk base (39d329ad) too, unrelated to this change.
- #454: a lot whose queue entry is cancelled before another claim leaves the Processing read, and with it its earlier sessions' answered questions from the session views' Answered folds.
- #452: the header summary and the activity popover count only claimed work.
- #449: `ProcessingJob`'s attempt fields are each optional rather than modelled as distinct claimed and unclaimed shapes, so the contract accepts a claimed job missing one of them. The job card reads the `unclaimed` state, not a missing field. Splitting the shape would make every reader of `attempt_id` narrow first.
- A group's session page has one "Open lot in Review" link, for the lot the row opens.
- The stored Processing snapshot replaced every attempt ID with one placeholder, which would have merged unrelated sessions into one row after a reload; each attempt now gets its own stand-in.
- A Processing session row opens its drawer only when the Processing read holds that row's attempt live; otherwise, as for a failed group whose lots wait for another claim, a lot that has left the read, or a row older than the lot's live session, it opens the row's session page.
- #448: a folded attempt's link opens its lot's session page, which lists the attempt as a conversation divider once its history is loaded that far back; it doesn't scroll to the attempt or load its history first. A one-lot retry's fold has always worked this way.
- #450: a row that reappears above an issued cursor, because a lot moved between page reads, isn't returned by later pages; the next first-page read shows it. Paging isn't tied to a list revision.
- #451: lots that joined a group in the same claim share `joined_at` and list by job ID, not in the claim's queue order; keeping that order needs a stored ordinal (a migration).
- The page, counts and batch summaries each classify the scoped sessions. The cost on a long retained history isn't measured.
- Processing's Sessions cards take their visibility and count from the loaded Agents list where it has loaded, so a failed group stays visible while its lots wait for another claim. An unclaimed lot counts in its step's Queued figure but not in the header's queued total.

## Task 5 (PR-E1) status

Merged in #274. Task 5 (PR-E1) adds recipe `/2` and the decoder operations behind `inspect_region`, `preview_images` and `match_logo`; nothing outside tests calls them yet. Task 1 (PR-A) is recorded above.

## PR-G2 split and gap analysis (2026-12-08)

After PR-I2 merged, a read of the code against task 11 found almost none of it built, so Mitch split PR-G2 into three PRs: PR-G2a (task 14, the VM stage profile behind the test switch), PR-G2b (task 15, the activity popover's Match row) and PR-G2c (task 11, the switch-on, cutover, effects activation and live run). He also chose to revise `/4`'s pack web lines now, to cut `pnpm dev`'s owned fake over to `/3` effects at switch-on, and to keep the route setting; the design's "Switch-on decisions" records them. He asked that the VM be what this change delivers working, so the VM live run is the acceptance test.

What the read found:
- Only the building blocks exist: the `/4` and `synthetic-session/1` profile rows, the test switch `INTAKE_TEST_STAGE_INPUTS=local` read by `configuredInputVersion` and the bridge refusal, PR-F2's effects fence and switch with no caller, and the evidence-image release confirmation on `/3`.
- "Admission" isn't a profile list in `session-admission.ts` any more; that file checks the provider CLI only. A profile is checked in `processingConfig`, the bridge configuration and driver map, and the coordinator, guest and tool-worker routes, so task 14 lists those.
- The web gates named in the plan are still the right ones after `bi-017-simplify-vm-agent-web-and-setup`; `webAccess` also has readers in `main.ts`, the history read and the session runner. Several of the plan's line references have moved.
- Since `concurrent-vm-relay-turns`, one relay carries several turns, so the release acknowledgement's bounded hold must fit concurrent turns, and 14.4's re-check runs after the coordinator acquires a peer.

## 2026-12-11: PR-G2c split

PR-G2c (task 11) was the last unbuilt part of the change and too large for one PR: the effects activation, the drain, the upgrade action, the lead-less transition, the route setting and the live run each carry their own retained-state risks. Claude split it on 2026-12-11, under Mitch's standing go-ahead to continue planned work, so that each part is reviewable and mergeable alone and the switch-on and the live run come last, after every part they switch on has merged.

| Task | PR | Branch | What it took from task 11 |
| --- | --- | --- | --- |
| 16 | PR-G2c1 | `feat/agent-stage-inputs-outputs-effects-activation` | The `/3` effects activation: a trusted operator command over PR-F2's fence and switch, `pnpm dev`'s migration of its owned fake to `owned-fake-effects/3`, the provisioning checks, both refused until switch-on (split review round 1). Independent of agent profiles. |
| 17 | PR-G2c2 | `feat/agent-stage-inputs-outputs-drain` | `INTAKE_VM_AGENT_DRAIN`, the persisted per-actor fence and its boundary checks, the completion check over `agents/held-capacity.ts`, parking unrunnable `/3` attempts, `pnpm dev`'s `/3` drain phase. Ships behind `VM_AGENT_DRAIN_ENABLED`, false; only PR-G2c enables it to write a fence. |
| 18 | PR-G2c3 | `feat/agent-stage-inputs-outputs-upgrade` | The upgrade action (server, contract, route, session drawer), superseding successors with their inbox and questions carried over, the switched-actor refusal of Start and replacement, the resume sweep's sealed-profile check. Tested with `/4` under the test switch. |
| 19 | PR-G2c4 | `feat/agent-stage-inputs-outputs-lead-less` | The lead-less transition at activation, Start waiting for the `/7` lead, evidence-free batches entering Match directly. Still behind the test switch; shares task 18's helpers. |
| 11 | PR-G2c | `feat/agent-stage-inputs-outputs-activation` | The route setting replacing `INTAKE_TEST_STAGE_INPUTS`, the default profile changes, `tooling/dev` selecting `/4`, the Compose and README defaults, the effects activation's switch-on calls and README steps, the end-to-end activation test, the activated UI's checks and demo, and the live requalification. |

- **Order:** PR-G2c1 needs only PR-F2 and can run beside PR-G2c2; then PR-G2c2 → PR-G2c3 → PR-G2c4 → PR-G2c, and PR-Z (task 20) syncs and archives last (split review round 1).
- **Live run:** Mitch gave the go-ahead for the live requalification on `bench-agent-m1-local` on 2026-12-11.
- **Keeping the 2026-12-08 decisions:** switch-on still activates the `/3` effects deployment in the same build. PR-G2c1 builds the command and `pnpm dev`'s migration, both refused while `EFFECTS_ACTIVATION_ENABLED` is false (split review round 1); PR-G2c flips it and calls them, so both retained-format boundaries stay at PR-G2c (design, "Rollout is forward-only").
- **Correction:** the design said task 11 extends the hard-coded VM profile gates to `/4`; task 14 (PR-G2a) did that, and the design now says so.
- **Open items re-owned** (each has an owner note where it is recorded): the bridge worker refusing a `/7` input stays task 11's; waiting for a `/7` lead is task 19's; the first configured `/7` write (the migration `0051` notes) is task 11's; the inventory identity and gate volume provisioning checks, the legacy gate missing an unsent create's witness, and the cutover's missing operator command are task 16's; `pnpm dev`'s `/3` drain phase is task 17's and its `/4` selection task 11's.

### Split review round 1 (`e739de7f`, 2026-12-11)

The review found eight blocking findings; each was checked against the cited lines and `origin/main` at `0cc53251` before fixing.

1. **PR-G2c1 let a packaged target activate before switch-on.** Fix: task 16 builds and tests the command and the dev migration against disposable targets, and both refuse, changing nothing (no fence, no gate or dev-state write), while the build-time constant `EFFECTS_ACTIVATION_ENABLED` is false, as shipped; task 16 tests that refusal. Task 11 flips the constant in the switch-on build. A constant needs no persisted state and can't be set early by an operator; an environment setting could be, and checking the switched-on configuration would tie the guard to the test switch `INTAKE_TEST_STAGE_INPUTS`, the only way `configuredInputVersion` reports `/7` before task 11. The README's operator steps moved to task 11.
2. **The effects wiring had no checkbox in task 11, and the dev tests missed the stock state.** `dev/state.ts:199` accepts only `owned-fake-effects/1` today, so there is no `/2` dev state. Fix: task 16 owns the migration tests, from a retained stock `/1` dev state, a fresh state, a rerun, and a `/2` dev state refused unchanged (or migrated, if the task widens the reader). Task 11 gains the call sites in scope, GREEN line 11.6, and integration tests that `pnpm dev`'s real setup and the packaged switch-on sequence reach `/3` before the API or worker accepts work.
3. **The drain and route settings named one file for both children.** Fix: tasks 17 and 11 name the real paths: the dotenv input allowlist (`SETTINGS` in `tooling/dev/environment.cjs`), the API child's environment (`pnpm dev`'s `child('api', …)` in `tooling/dev.cjs`, and `API_SETTINGS` through `apiEnvironment` for `dev:intake`), and the worker's from `agentChildEnvironment` in `tooling/dev/stack.cjs`. Their tests assert the values at both child boundaries. Task 17 tests the `/3` drain phase; task 11 tests "Drain then switch" in full, two launches with only the drain setting changed.
4. **The fence and carry-over had no lifecycle table.** Fix: design "State for the cutover" adds rows for the drain fence, the parked mark, the superseded mark, the upgrade link, the reissued-question link and the carried or closed mark on inbox items, and says which facts are derived. Decision: the fence is never cleared; a false setting or a restart leaves it set, and the first `/4` supervisor start after the completion check passes stamps it completed. So a drain has no abort, which is recorded as a decision for Mitch. Task 17 gains the `/4` start check.
5. **Order-sensitive work had only scenario tests, and the drain-to-upgrade acceptance had no full test.** Fix: task 18 gets the full "Chat during the cutover drain" (items sent under task 17's fence, followed through the drain, the switch and the upgrade into `/7`, each delivered once), and task 17 keeps the fence-only regression. Tasks 17, 18 and 19 each get a seeded sequence test with its events, its mid-turn injection points (between a `/3` turn's calls in 17, Review events between the `/7` lead's tool calls in 18 and 19) and named invariants.
6. **PR-G2c lost the switch-on demo and frontend checks.** Fix: task 11 gains the frontend checks and a demo of the activated UI on the real configuration (the Match row in the popover and a `/7` lead), without repeating task 15's or 18's tests and demos (11.7); the PR map's gates say so.
7. **The artifacts disagreed on the schedule and owners.** Fix: the proposal's delivery paragraph and tasks' progress line give the current critical path, PR-G2c1 · PR-G2c2 → PR-G2c3 → PR-G2c4 → PR-G2c → PR-Z; waves 1 to 7, the most parallel moment and the re-carving suggestions are marked historical. Notes' owner pointers for the relay's accepted prefix, the send-point re-check and the decoder socket now name task 14 (14.4, 14.5, 14.2) and PR-G2a (#510). The index's BI-022, BI-038, BI-034 and BI-042 entries point at PR-G2a (#510) or at PR-G2c and PR-Z. Task 11's new checkboxes are numbered 11.6 and 11.7 so 11.4 and 11.5, moved to task 14, aren't reused.
8. **No archive task or PR.** Fix: task 20 and PR-Z (`docs/agent-stage-inputs-outputs-archive`, `docs(agent-stage-inputs-outputs): sync specs and archive`), wave 9, with checkboxes for reconciliation, the two moved reconciliation items (split into 20.2 to 20.4), overlap, sync, final open items, archive and index links. The two items were moved out of "Delivery evidence and lifecycle follow-up", not copied.

**Pre-review impact check.**
- `grep -rn 'unused until switch-on\|unused by default\|without calling them'` over the change and `docs/`: one match, this section's "Keeping the 2026-12-08 decisions"; updated. The design's "Rollout is forward-only" and "Switch-on decisions" lines, matched by `PR-G2c1`, were updated too.
- `grep -rn 'environment.cjs'` over the change: tasks 17 and 11 (fixed); `design.md:106` and notes line 10, which describe the test switch's absence from the allowlist and still hold.
- `grep -rn '11\.4\|11\.5'` over the change: task 14's "was 11.4/11.5" and notes' send-point entry (now pointing to 14.4); no new box reuses either number.
- `grep -rn 'PR-G2[^a-z0-9]'` over `docs/` and `openspec/changes` outside this change: the index's BI-038 and BI-034 lines (fixed); `bi-034-catch-version-skew-early`, `bi-031-explicit-agent-turn-state` and `bi-036-prepared-vm-guests` plans and an archived change. Those are other changes' records: not rewritten. Only BI-034's index line points through its plan, whose task risk note already covers BI-022's guest change merging first.
- `grep -rn 'owned-fake-effects/1\|/2` dev'` over the change: task 16 and 11 (fixed); task 6, notes' "Older deployments" and the spec scenarios describe effects capabilities, not dev state, and still hold.
- Readers of the new state rows: each row names its readers; the claim, the resume sweep, Start, replacement and answer handling are each in the scope of task 17, 18 or 19.

**Decision for Mitch:** the drain fence has no abort. If he wants one, it would be an explicit operator command that clears an incomplete fence, added to task 17.

### Split review round 2 (`3724f406`, 2026-12-11)

The review found five blocking findings. Each cited location was checked on `origin/main` at `0cc53251` before fixing.

1. **The switched API could admit work before the drain check.** `tooling/dev.cjs:509-548` waits for the API's `web_ready` before it starts the worker, and the round-1 plan checked only at the `/4` supervisor and only when a fence was set. Fix: drain completion is derived from the database (retained `/3` work: a running `/3` attempt, a queued one that isn't parked, or a held lane or slot) and is the shared admission prerequisite of a switched start, run by the API before `web_ready` and by the worker under the supervisor lock before its first claim (design "Admission after the drain", task 17). A genuinely fresh actor starts as today. No stored state is added: the "State for the cutover" paragraph now names retained work as derived, and the fence row says the admission check reads the work, not the fence. Task 17 tests an absent fence with retained work (a queued attempt and, separately, a held slot), an incomplete fence and a fresh actor. The launcher spec gains "Switch before the drain completes".
2. **The drain launch could activate the effects too early.** `tooling/dev.cjs:369-386` runs setup before any child. Fix: the dev migration and the packaged command run only in the switch phase, never in an `INTAKE_VM_AGENT_DRAIN=true` launch, after the admission check and before the switched API or worker starts (design "Effects activation at the switch"). Setup gets the drain setting through `setupEnv`. The packaged sequence runs the check, then the command, then the switched children. Task 11's two-launch test asserts the dev state is byte-identical through the drain launch and on `owned-fake-effects/3` before the second launch's API is ready; the packaged test asserts the drain step changes nothing; a third test runs the switch phase with retained work and asserts nothing activates.
3. **The carry-over had no consistent pending state.** Fix: a durable handoff per pending item and open question, keyed to the original and its destination, with outcomes `pending`, `delivered` and `closed` (design "Carry-over through a pending handoff"; the table's "Carried or closed mark" row is replaced, so nothing calls a carried item terminal while it still waits). The supersession writes the handoffs; the lead upgrade delivers its own in the same transaction; a successor's are delivered by the claim that creates the lot's next `/7` group, or closed by the Match decision that skips the stage. **Decision:** an answer while the handoff is pending is accepted against the original, recorded once and delivered with the handoff; after delivery it is refused with a pointer to the reissued question. Refusing until a group exists would leave the operator nothing to answer, possibly for a long time; reissuing on a placeholder would invent an attempt that never runs. Task 18 adds `processing/session-answers.ts:250-257` to its scope and tests a restart after the handoffs commit but before the group exists, a Match skip before delivery and an answer racing the claim; task 19's restart test is restated the same way. The sessions spec gains "Answer to a carried question before its next session".
4. **Task 17 missed settlement requeue branches and mid-turn Review events.** On `main`, `settle` in `session-runner.ts` requeues at 1621-1623 (`requeueUnstartedTurn`), 1624-1628 (`requeueStartupTimeout`), 1659-1663 (unread inbox) and 1666-1669 (`turnOwed`); the claim leaves an attempt queued at 1003-1018 and 1224-1225 (archived, paused), 1090-1113 (claim gate, Inventory at `claim-gate.ts:80-86`), 1045-1052 (paired profile) and 1205-1212 (slot wait); `queueSessionResume` (606-650) wakes on a new item. Fix: task 17 names each with its fenced outcome (park, settle without requeue, or stay claimable and counted) and the sequence test injects the fence and Review mutations at the claim, between real tool calls (`read_inbox` with its acknowledgement, `ask`, `reply`, the propose tools), at the send and around each settlement branch, driven through the real tool handlers.
5. **PR-Z's lifecycle line depended on PR-Z's own merge.** Fix: BI-022 is Done once every implementation PR has merged and Mitch has accepted the live evidence; 20.1 reconciles that line before the sync, and 20.8 updates only the archive links. Task 11 says "the last implementation PR".

Also fixed while checking the citations: the cutover and upgrade bullets cited `session-runner.ts:764-793`, `:497-507`, `:450-470,535-542`, `:282-305`, `session-execution.ts:112-144` and `session-answers.ts:68-75`, which have moved on `main`; they now cite the lines above.

**Pre-review impact check.**
- Readers of drain completion: `grep -n 'completion check\|supervisor'` over the change. Matches: design's state paragraph, fence row, "Admission after the drain" and "Cutover" (all now say retained work and the switched start); tasks 17 (outcome, scope, tests, 17.2, 17.3) and the delivery-map rows (titles only, still accurate). The apply-execution and sessions spec matches are the effects supervisor and capacity rules, unrelated. Applies to all the change's own matches.
- Effects call sites: `grep -n 'dev migration\|activation command\|EFFECTS_ACTIVATION_ENABLED\|switch-on sequence'`. Task 16 (builds the functions, calls none, so the switch-phase rule doesn't apply to it); task 11 outcome, scope, tests and 11.6 (fixed); design rollout and switch-on decisions (say "at switch-on", still true). The admission check sits in task 11's wiring, not task 16's command, since task 16 doesn't depend on task 17.
- Carry-over state: `grep -n 'carried\|reissued\|closed by the\|moving its items\|moves the pending'`. Design table rows, the upgrade bullet (now points at the handoff), tasks 18 and 19 outcome, state, tests and GREEN lines (fixed). Task 18's lead upgrade reissue (361) stays: the lead's handoffs are delivered in the upgrade's own transaction. Specs' "carries it into the `/7` attempt" lines are about the lead, unchanged.
- Requeue branches: `grep -n 'requeue'` with `settl\|/3\|fence`. Task 17 (fixed), the design fence row (now lists each branch and the wake), and the start-before-a-lead bullet's citation (fixed); task 19's "settling turn's requeue for unread items" is the transition's own fence on `/6` sessions and uses the same branches.
- Lifecycle: `grep -n 'last PR\|Done only\|status in the index'`. Task 11's PR line, the lifecycle line and 20.8 (fixed); the delivery map already said "the last implementation PR". The index's BI-022 entry doesn't state a Done rule.
- Ordering moved by fix 2: setup's migration now runs after the admission check and only with the drain setting off, so a drain launch and a refused switch both leave the dev state untouched, and the API and worker still start after setup as before.

### Split review round 3 (`0819f01d`, 2026-12-11)

The review found five blocking findings, each a gap in how a not-yet-built task's mechanism works rather than in the split. Each cited location was checked on `origin/main` at `0cc53251`. **Decision (Claude, 2026-12-11):** three rounds have each found five such gaps, so the loop is not converging on mechanism detail. Each finding is folded into its owning task as a requirement and a named test, without designing the mechanism; the delivery PR designs it against real code.

1. **The packaged activation command could bypass the drain check** once PR-G2c enables it. Task 11: the entry point runs the admission check itself and refuses in a drain launch before any mutation, or the checked sequence is its only packaged entry point; a test invokes it directly during the drain and with retained `/3` work. Design "Effects activation at the switch" says so.
2. **A `pnpm dev` reload could activate the effects while its children keep the old profile.** `tooling/dev.cjs:209-212` and `:422` resolve the profile once; `:637-665` reruns setup on a source change and restarts the children with it. Task 11: setup and both children share one resolved launch plan (profile, route, drain phase), and a reload across the cutover is refused and needs a fresh launch; a test reloads a pre-switch `/3` launch into the switch-on build.
3. **The drain could stall on paused or archived work that never reaches claim.** `wakePendingSessions`'s queued scan (`session-execution.ts:175-203`) skips paused and archived batches. Task 17: a restart-safe parking pass independent of normal dispatch, ordered against claims, pause, unpause and archive; a regression seeded with an already-ended workflow on a paused batch, the drain completing without unpausing it. The design's parked-mark row names the pass.
4. **Handoff delivery was assigned to the runner's turn claim.** The group is created in `claimLotGroups`' own transaction (`processing/lot-claim.ts:68-95`, `claimGroup` at `:223-270`). Task 18 and design "Carry-over through a pending handoff" (and the handoff row) now put delivery in that transaction; task 19's state line follows. Test: a crash after the group commits but before its first turn finds the handoffs delivered.
5. **A pending question wasn't reliably answerable, and an answered one promised a nonexistent link.** `supersede.ts:67-71` supersedes open questions, `read.ts:304-325` projects stale ones as superseded and `session-answers.ts:250-257` requires an open, current question. Task 18 takes the question's write, read and drawer state together: the original stays open and answerable while its handoff is pending, and a later answer gets one of three responses (reissued with a pointer, already answered, closed). Tests go through the read and answer APIs. The design's answer bullet and the sessions spec's "Answer to a carried question before its next session" no longer promise a pointer for an answered question; a new scenario, "Answer to a carried question after its next session", covers the reissued case.

**Pre-review impact check.** `grep -n 'pointer\|claim that creates\|group claim\|reissued'` over tasks, design, proposal and specs: task 18's outcome, scope, state, tests and GREEN line, task 19's state line, design's handoff row, delivery and answer bullets, and the spec scenario were updated; the switched-actor refusal's "pointer to the upgrade action", the lead upgrade's own reissue and the earlier `group claim` mentions in design (the brief's assembly) are unrelated and unchanged. Round 2's entry above records its own decision and is not rewritten.

#### Review bar for the split plan from round 4

From round 4 the split plan is reviewed only for the split itself: nothing from old task 11 lost or duplicated, the dependency order, each PR mergeable alone without changing behaviour before PR-G2c, Mitch's 2026-12-08 decisions kept, and the artefacts agreeing with one another. A gap in how a task's mechanism works is recorded in that task, as a requirement and a named test, for its delivery PR's own review rounds; it is not fixed in this plan.

## PR-G2a (task 14) decisions (2026-12-08)

- **Switch:** `INTAKE_TEST_STAGE_INPUTS=local` is now accepted with `synthetic-session/1` or `shared-vm-agent/4`, and `/4` without it refuses to start, since `/4` seals only `/7`. The bridge refusal of `/7` applies to the paired synthetic worker only.
- **Release acknowledgement:** the guest's MCP proxy acknowledges a `/7` photo fetch after its response is written, carrying the view's `view_seq`; the coordinator then commits the release (`releaseView`) and holds the next tool request of the same turn until the commit finishes or `RELEASE_HOLD_MS` (5 s) passes, whichever is first. The hold is per turn, so other turns on the relay don't wait. A release committed after the bound still records. A fetch that never acknowledges stays uncitable and the turn keeps running.
- **14.4 send gate:** the Match re-check runs inside a transaction that takes `FOR SHARE` on the lots' `processing_match` rows, in lot order, and sends the command frame while holding it. Every Match writer takes `FOR UPDATE` through `lockMatch`, so a hold can't land between the check and the send. `recordChild` runs before the gate, so only the frame send happens under the lock.
- **14.5:** the guest reports every accepted item as a list (`delivered: string[]`); the coordinator still accepts one string from an older guest.
- **Image tools:** the session worker offers them only with both a decoder image and a dispatcher socket. Deployment gets `host-runner-media.compose.yaml`; `pnpm dev` starts its own dispatcher (`decoder` child) whose socket and decoder label are per state root, with the socket in the temporary directory because a state root path can exceed the socket path limit. (Superseded in review round 4: locally the tools take slots from the host's shared decoder owner instead; see that round.)
- **Pack web lines:** the `/4` base pack (migration `0044`) already says what `/3`'s says: provider web search, `WebFetch` to find and skim pages where available, `curl` for raw pages and datasheets, URLs cited in the top-level sources. With the web gates admitting `/4`, its opening adds the per-session public-pages line (`WEB_ON`/`WEB_OFF`) and the datasheet preference. No pack replacement was needed, so the stored digests are unchanged; the wording goes to Mitch for review (14.3).
- **Launcher:** `tooling/dev/profile.cjs` starts the session worker for `/4`, but `settings.cjs` still selects `/3` for VM agents with tools and offers no way to select `/4`. Selecting it would need the launcher to set the test-only switch, which no launcher does, and would seal `/7` attempts into real local data before PR-G2c's drain and upgrade exist. PR-G2c's route setting selects `/4`. (Owners after the 2026-12-11 split: `pnpm dev`'s `/3` drain phase is task 17's, PR-G2c2, and selecting `/4` when the drain setting is false is task 11's, PR-G2c.)
- **Not changed:** `originalType` (the raw original attached for a whole JPEG or PNG) and `deferCitation` stay `/3`-only. `/4` cites through the `/7` view release, and the original-mode test for `/4` did not discriminate, so it was dropped.

### Split review round 4 (2026-12-11, gpt-6.2-sol on 559d5caf)

- **Blocking 1, the drain could persist a fence before PR-G2c:** task 17 now ships behind `VM_AGENT_DRAIN_ENABLED`, `false` until task 11 flips it; while false, both children refuse a true drain setting without writing a fence. Design "Cutover" and 11.6 follow.
- **Blocking 2, verification profiles:** design "Synthetic drivers on `/7`" now names the three configurations PR-G2c2–PR-G2c4 test under the switch and build gate.
- **Non-blocking, for task 11:** a direct server start with `INTAKE_PROCESSING_PROFILE` unset tests the fallback independently of `pnpm dev`; added to task 11's TDD list with a check that both build constants are flipped.
- **Impact check:** searched `EFFECTS_ACTIVATION_ENABLED`, `INTAKE_VM_AGENT_DRAIN` and `PR-G2c2 to PR-G2c4` across the change and the index. The drain setting's other mentions (task 17 outcome and scope, the fence row, "Admission after the drain") describe behaviour with the constant true, which still holds in the PR-G2c build; tasks.md:15 lists PR-G2c2–PR-G2c4 under the test switch, which stays true.

### Split review round 5 (2026-12-11, gpt-6.2-sol on bedf5773)

- **Blocking 1, PR map and notes said the setting alone enabled PR-G2c2:** the task title, PR map row, split table and the fence row now say `VM_AGENT_DRAIN_ENABLED` ships false and only PR-G2c enables it.
- **Blocking 2, the `/3` drain under the stage-input switch:** design and tasks.md's plan context now run the `/3` drain tests with `INTAKE_TEST_STAGE_INPUTS` unset (`config.ts:182-195` rejects it on `/3`), the drain gate enabled through the harness; the switch stays for the synthetic `/7` and switched `/4` cases.
- **Blocking 3, design said PR-G2c1 activates the effects cutover:** design "Outputs into records and approval" now says PR-G2c1 builds and tests the gated command and migration, and PR-G2c alone enables and calls them.
- **Non-blocking, for task 17:** the disabled-build refusal regression named in task 17's outcome.
- **Impact check:** searched `Inert unless set`, `inert unless`, `PR-G2c2 to PR-G2c4`, `activates the cutover` and `INTAKE_TEST_STAGE_INPUTS` across the change and the index; every match now agrees with the build gates and the switch's profile limits.

### PR-G2a pre-review impact check (round 1, 2026-12-08)

- **Readers of the socket:** searched `INTAKE_MEDIA_DISPATCH_SOCKET` and `imageOperations:` in `intake-server/src` and `tooling`. Matches: `decoder-runner.ts` (uses the socket when set), `decoder-admission.ts`, `render-worker-main.ts` (media and figure children; dev passes them no socket, deployment unchanged), `dispatcher-main.ts` (now reads it, defaulting to the deployment path), `session-worker-main.ts` (now through `configuredImageOperations`), `tools/server.ts` (passes the option through). No other reader.
- **Siblings:** the deployment `media` and `figure-render` services already mount `decoder-ipc` read-only; the coordinator now follows the same rule through `host-runner-media.compose.yaml`. The dev `media` child still launches decoders directly with its own slots, and the dev dispatcher's decoders carry a per-state-root owner label, so neither retires the other's decoders.
- **Ordering (round 1; the dev dispatcher was removed in round 4):** the dev `decoder` child starts and reports ready before the `agents` child, so the worker never starts without its socket; a reload stops and restarts it with the other app children (it isn't in `KEPT_THROUGH_RELOAD`), picking up a rebuilt image.
- **Set and cleared:** the dev socket lives in a reused temporary directory; a stale socket from a crashed run is replaced at the next start, after retiring that owner's decoders. The send gate's share lock is set and released inside one transaction per send; a held turn is requeued and `releaseSessionSlot` clears `vmCommand`.

### PR-G2a review round 1 (Codex gpt-6.2-sol, `dc4824fc`, 2026-12-08)

Scope and bar as briefed: the six behaviours of task 14; blocking means reachable in normal use once `/4` is switched on, or now in deployed or dev paths.

- **Fixed — the send gate could deadlock with a Match writer.** `recordIdentityCorrections` locks lots by Part subject, then lot, so the gate's ordered `FOR SHARE` could form a cycle and fail the turn (or the Capture edit). The gate now takes `FOR SHARE NOWAIT` and requeues the turn when a writer holds a row. Test: a writer holding the lot's row across the send puts the turn back unsent (red with a blocking `FOR SHARE`: the turn waited and sent).
- **Fixed — a turn stopped while the gate decided was marked dispatched.** `send` now re-checks the abort signal and the connection before setting `dispatched`. Test in `shared-vm-deliveries.test.ts` (red before).
- **Fixed — a group turn spent the debt of a lot Match held before the send.** The pre-driver check and the send gate narrow `owedAtStart` to the modes of lots still runnable. Test in `lot-groups.test.ts`: the held lot's mode stays owed, its peers' are spent (red without the narrowing). Same class as the first finding: a decision taken at claim and acted on at the send; the rule is that everything the send acts on is worked out again under the send's lock.
- **No change — the release hold "moving into the database".** A release is a one-row transaction on the session lock every outbox append takes. A citation waiting on that lock and then seeing the release is the intended "citation behind a delayed acknowledgement" outcome; `RELEASE_HOLD_MS` bounds only the relay's wait for its own acknowledgement, not the database's lock waits, which every tool call shares.
- **Registered:** #498 (High: a worker crash between `recordChild` and the send leaves a child with no receipt; the window predates this PR and is now one short transaction), #499 (Medium: the per-lot delivery test doesn't check a real `/4` group's cursors), #501 (Low: image operations read the socket when called).

### PR-G2a pre-review impact check (round 2)

- **Readers of `owedAtStart`:** searched `owedAtStart` in `agents/session`. Set at claim (`session-runner.ts`, the claim's transaction), narrowed by the pre-driver check and the send gate, read once by settlement's `markModesContinued`. A turn the gate puts back requeues through `requeueUnstartedTurn` and never reaches that read; its next claim computes the debt afresh.
- **Siblings:** searched `FOR SHARE` in `intake-server/src`: the other share locks are on `capture_batch`, the delivery inbox and the review cutover, none on Match rows, so no other gate needs `NOWAIT`. A single-lot turn needs no narrowing: Match holding its one lot puts the whole turn back.
- **Ordering:** `send`'s abort and connection checks now run inside the gate's transaction, after the Match check and before `dispatched`; a refusal there rolls the read-only transaction back and leaves the turn undispatched, the path the checks before the gate already used.
- **Set and cleared:** the `match_rows` savepoint lives only within the gate's transaction; a lock refusal rolls back to it and the gate then throws, rolling the whole transaction back.

### PR-G2a review round 2 (Codex gpt-6.2-sol, `7d716543`, 2026-12-08)

- **Fixed — the scheduler refused every `/4` command.** `ProcessingCommandV5` listed no `/4`, so `executeSessionCommand` rejected the commands normal queueing seals; the process tests called `runSessionTurn` directly and missed it. `/4` is added and the contract artifacts regenerated. Test: a normally queued `/4` command runs through `executeSessionCommand` (red with `invalid_contract` before). The admission sweep (`git grep shared-vm-agent/3` in `contracts/src`, `intake-server/src`, `frontend/src`, `tooling`) found no other list missing `/4`: the `/6` input profiles leave it out by design, since `/4` seals only `/7`.
- **Fixed — a cancellation committed before the send could still be sent.** For a lead turn, which Match doesn't gate, a cancel committing after the child was recorded and before the watcher's poll was sent. (A lot turn was already refused, as Match's gate checks its lineage.)
- **Design change, not another patch.** Rounds 1 and 2 found the same class: a decision taken earlier (at claim, or by the watcher) and acted on at the send. The rule now: the send gate works the whole send decision out again from a fresh read, under locks held until the frame has gone. `requireTurnOwned` (`agents/session/slots.ts`) checks the supervisor fence and locks the job, attempt and slot rows for share in cancellation's order; then the lots' Match rows are taken `NOWAIT` and Match's gate is checked. A sequence test (`tests/integration/pg/agents/send-gate-sequence.test.ts`) injects every combination of none, cancel, Match hold and a Match writer holding the row at both gaps (before the child is recorded, and between that and the send), for a lot turn and for the lead, and checks the invariant: a command is sent only when nothing landed, a cancellation leaves the attempt cancelled, a hold or held row puts the turn back unsent.
- **Registered:** the release tests' gaps (two turns on one relay, a suppressed acknowledgement, a write that fails after staging) join #499.

### PR-G2a pre-review impact check (round 3)

- **Readers of the gate:** `sendGate` is called only by the coordinator's `send` (searched `sendGate` in `intake-server/src`); local drivers never call it. `requireTurnOwned` is new; `attemptStillRunning` keeps its one other caller, `recordTurnChild`.
- **Lock order:** the gate takes job → attempt (as `attemptStillRunning` and cancellation do), then the slot row and the lots' Match rows, both `NOWAIT`. It waits only on the job and attempt, which writers lock in that order; claims and releases update slot rows in several orders, and Match writers lock lots in several orders, so the gate never waits on either and a contended row puts the turn back.
- **Cancellation timing:** a cancel waiting on the attempt lock commits after the frame is sent; the watcher then aborts the dispatched turn through the existing reap path, as it does for any cancellation after dispatch.

### PR-G2a review round 3 (Codex gpt-6.2-sol, `04a731a9`, 2026-12-08)

- **Fixed — a photo-note edit could make a group's last runnable lot stale inside the gate.** The edit locks the Capture batch, which the gate didn't, and the gate read the runnable lots twice. It now takes `capture_batch FOR SHARE` first (Capture's order, before job and attempt), and a group's runnable lots are read once: the same set decides the send and the debts spent. Test: an edit started during the send waits until the frame has gone (red without the Capture lock: it committed during the send). The same class as rounds 1 and 2: one more input to the send decision; the gate now holds every row the decision reads (Capture batch, job, attempt, slot, Match rows).
- **Fixed — architecture nit:** the image tools section now says both the decoder image and the dispatcher socket are required, and that this PR wires the dispatcher.
- **Registered:** #503 (Medium: the sequence test injects nothing inside the send), #504 (Medium: a backpressured frame can outlive the gate's locks).
- **Stopping:** this is the third round; per the review-loop rule, the loop stops here and the remaining findings are reported.
- **Mitch, 2026-12-08:** approved the `/4` web wording as it stands (the base pack's web lines and the opening's public-pages and datasheet lines), closing 14.3, and asked for a fourth review round.

### PR-G2a review round 4 (Codex gpt-6.2-sol, `5446073f`, 2026-12-08)

- **Fixed — the dev dispatcher gave the image tools decoder slots of their own.** The local media worker takes its slots from the host's shared local owner (`/tmp/bench-intake-media-launcher`, elected on demand and shared across worktrees), so with one slot an upload decode and an image tool could each start a decoder. The per-stack `decoder` child is removed and `dispatcher-main.ts` is back to its deployment-only form. Without a dispatch socket, the session worker's image tools now take each decode's slot from that shared owner through `withWaitingAdmission` (`media/decoder-admission.ts`): they wait up to `IMAGE_TOOL_BUSY_WAIT_MS`, then refuse as busy, and the worker still never launches a decoder itself. Deployment keeps the dispatcher socket. Test: with the one slot held, an image decode reports busy and starts nothing; once the slot frees, a waiting decode runs through the owner.
- **Registered:** KI-103 (High: a VM Examine opening built at claim is sent after a photo removal; fixed in round 5 before merge, so its entry was withdrawn), #506 (Medium: the plain paired guest accepts a synthetic `/7` manifest; fixture-only), #507 (Low: a failed release commit records no diagnostic).

### PR-G2a review round 5 (Codex gpt-6.2-sol, `3eef95ec`, 2026-12-08)

- **Fixed — a fresh group turn could send the brief of a lot that had left.** The opening is built at claim; a lot Match finished while the turn waited for a peer was still named in it. The same class as rounds 1–3, one level further: the rule now covers what is sent, not only whether to send. Under the gate, a fresh turn builds its opening again (the base opening through `openingManifest`, and each group lot's brief from its current membership) and puts the turn back if anything differs; the next claim opens from what is current. Tests: a two-lot group whose lot leaves before the send is put back and opens without it; a fresh Examine turn whose photo is removed before the send is put back and opens without it (both red without the re-check).
- **Fixed with it — KI-103** (round 4: an Examine opening sent after a photo removal) is the same rule; its register entry is withdrawn, as the fix lands before merge.
- **Fixed — a decoder slot offered after an image tool's wait had run out was used.** `withWaitingAdmission` now measures its wait with a monotonic clock and gives a late offer back unused, refusing as busy. Test: a reservation returning after the wait is released and nothing runs.
- **Fixed — a worker given only the decoder image fell back to the local owner.** Locally, `pnpm dev` now selects the shared owner explicitly (`INTAKE_MEDIA_LOCAL_DECODER_OWNER=shared`); a worker with the image but neither a socket nor that setting refuses the image tools. Task 14's text no longer describes the removed per-stack dispatcher.

### PR-G2a pre-review impact check (round 6)

- **Readers of the opening:** `current.opening` and `current.openingLots` are set at claim (`openingManifest`, `openingBriefForInput`) and read by the turn's text (`groupOpening(openingText(...))`) and now by `openingChanged` in the gate (searched `openingLots` and `opening:` in `agents/session`). A resumed turn sends no opening, so it isn't checked.
- **What a put-back does:** `holds` returning true raises `SessionCapacityUnavailable`, as a Match hold does: the turn is queued unsent and the next claim rebuilds the opening. A busy operator editing photos can put a fresh turn back once per edit; each claim rebuilds from current state, so it doesn't repeat for the same change.
- **Siblings:** the pre-gate `holds` transaction runs the same check; local drivers never call the gate, so local turns are unchanged.
- **Image tool modes:** `INTAKE_MEDIA_LOCAL_DECODER_OWNER` is read only by `configuredImageOperations` (searched in `intake-server/src` and `tooling`); the media worker's own admission is unchanged.

### PR-G2a review round 6 (Codex gpt-6.2-sol, `539bd9a1`, 2026-12-09)

- **Fixed — the first prompt carried a claim-time inbox count.** A chat or instruction sent while a VM turn waited for a peer left the prompt saying `pending_inbox: 0` (or a stale count on resume). Under the gate, every turn now counts its new inbox items again and is put back if the count differs; the inbox lanes it counts (a group's lineage row and its lots' jobs, which appends lock for update; a single lot's job is already held) are taken `NOWAIT` with the Match rows, so an append either lands before the count or waits until the prompt has gone. Test: a chat sent between recording the child and the send puts the turn back, and its next prompt counts it (red without the recount). Same class and rule as round 5: the first prompt is built again at the send.
- **Fixed — design drift:** `design.md` now describes the deployment socket and the shared local decoder owner instead of a local dispatcher.
- **Registered:** #508 (Low: an image tool's wait for a local decoder slot can outlast its bound).

### PR-G2a pre-review impact check (round 7)

- **Readers of `pending`:** set at claim (`groupPendingInbox(..., true)` or `pendingSessionInbox`) and read by `openingText` (fresh and resume prompts) and now by `openingChanged`, which uses the same expressions (searched `pending` in `session-runner.ts`).
- **Locks:** appends take the capture batch for share, then the lineage's job or group lineage row for update (`tools/inbox.ts`). The gate takes the capture batch for share, job and attempt for share, then slot, Match rows and inbox lanes `NOWAIT`; it never waits on a row an append holds, so no cycle.
- **Put-back:** as for a Match hold; the next claim builds the prompt with the current count.

### PR-G2a base moved to `main` (2026-12-09)

- **Mitch, 2026-12-09:** `interactive-app` has been merged into `main`, which is now the trunk. PR-G2a, PR-G2b and PR-G2c target `main`; the delivery map's open rows say so (merged rows keep their history). `origin/main` was merged into the branch (`afb716a2`, a clean merge that brought the bi-031-explicit-agent-turn-state work and the rewritten synthetic lead); on it the gate files (80), the intake fast suite (1,084) and the tooling tests (369) pass.

### PR-G2a review round 7 (Codex gpt-6.2-sol, `afb716a2`, against `origin/main`, 2026-12-09)

- **Fixed — an Examine lead could start after its batch was archived.** The claim checked the batch, but an archive while the lead waited for a VM peer didn't change the attempt, and the gate locked the batch without reading it. The gate now reads `archived` in its Capture share lock and puts the turn back unsent; the scheduler's session selection skips archived batches, so it waits there rather than being claimed again. Test: archiving through Capture's own edit before the send leaves the lead queued, unsent and holding no slot (red without the check). Same rule as rounds 1–6: every fact that authorizes the send is read under the locks held through it.
- **Fixed — docs:** the agents architecture says the launcher recognises `/4` but nothing selects it; the delivery map's open rows target `main`.
- **Registered:** #509 (Low: the `/4` release tests bypass the isolated worker socket and the packaged tool worker's `/4` admission).
- Codex found no incompatibility with main's synthetic lead state or explicit cancellation, and confirmed round 6's recount.

### Known issues moved to GitHub issues (2026-12-09)

- `main` now tracks known issues as GitHub issues labelled `known-issue` (#479); the file register is gone. This branch's nine open entries were never on `main`, so they were filed as issues when `origin/main` was merged in, and the references above and the code's TODOs now use the issue numbers:
  - KI-094 → #498
  - KI-095 → #499
  - KI-096 → #501
  - KI-101 → #503
  - KI-102 → #504
  - KI-104 → #506
  - KI-105 → #507
  - KI-107 → #508
  - KI-113 → #509
- KI-103 was fixed before merge (round 5) and is not filed.
- Priorities follow the new scale in `docs/KNOWN_ISSUES.md`. Four changed: #506 (fixture-only) is Low, #507 (a rare database failure) and #508 and #509 (development or CI only) are Medium.
- **PR-G2a open items:** #498 (High), #499, #503, #504, #507, #508, #509 (Medium), #501, #506 (Low).

### PR-G2a review round 8 (Codex gpt-6.2-sol, `559d714f`, draft #510, 2026-12-09)

- **No blocking findings.** Round 7's archive check holds; nothing from the second `main` merge (turn-state and failure-cause changes) breaks the send gate, VM profile, delivery or decoder routing; every `TODO(#n)` names its open issue and the open items match.
- **Fixed — a peer lost while the gate checked the database failed as `agent_unknown`.** The send's own socket check threw a plain error; it now throws `agent_vm_unavailable`, as the check before the gate does, so the operator gets the VM recovery guidance. Test in `shared-vm-deliveries.test.ts` (red before).
- **Fixed — the release-write catch had no TODO comment for #507.** Added at the site.
- **Fixed — design drift:** the release paragraph in `design.md` names task 14 and says what the release tests cover and what they bypass (#509, #499).

### PR-G2a post-merge review (Codex gpt-6.2-sol, squash commit `35462ccd`, 2026-12-09)

Reviewed on `main` as merged, with the round 8 fixes (which no round had seen) and the changes that landed beside it: #512 (turn settlement by its first recorded result) and #483 (sign-in through the intake API).

- **No conflict with #512 or #483.** An unsent put-back requeues only while the attempt is still live under settlement's locks; a committed cancellation isn't revived; a peer lost before or inside the gate fails as `agent_vm_unavailable`. All precede any provider result, so they don't meet #512's first-recorded-result rule. `/4` still uses `/3`'s web readiness after #483.
- **Registered — #516 (Medium):** the gate doesn't repeat the claim's Inventory prerequisite check (`successorsCurrent`), so a `/3` Inventory turn waiting for a VM peer can be sent after a photo removal made its Research input stale. `TODO(#516)` at `sendGate`.
- **Fixed here — #517 (Medium):** the design's release paragraph overstated the bound (it is the relay's own wait for a pending release commit, not one over the acknowledgement and commit together) and described the write-failure test as failing after staging; it is a client disconnect before the reply is written. The after-staging case stays in #499.

### PR-G2b review scope and bar (2026-12-10)

- **Scope:** a `/7` batch's Match work in the header read (`batch_steps[].match_work`) and the attention read (`processing.match_work`), counted by `matchWork` in `processing/match/work.ts`; the popover and masthead bar giving such a batch Examine, Research and Images; the owning row's state (a running agent turn, then a match question or failed search, then searching), its pill, reason and link to Processing › Match; Research and Images queued on held lots; Examine's fraction and done state; the heading's question count. Earlier batches keep four rows and their links.
- **Non-goals:** Processing › Match itself, the Overview's bars, M2 "Match with Examine", live capture.
- **Bar:** blocking is a wrong state, count, link or reason a real operator sees in normal use, or a read that fails or disagrees between the two sources. Wording and style findings are non-blocking.

### PR-G2b pre-review impact check (round 1)

- **Readers of the new field:** `match_work` is read only by `batchStepCounts` (searched `match_work` in `frontend/src`), which feeds `ActivityPopover` and `ActivityIndicator`. The masthead bar now draws three segments for a Match batch, as the popover does.
- **Siblings of the changed helpers:** searched `processingSegments|stageSegment|batchStepCounts|stagePillWord|stageReason|PLANNED` in `frontend/src`. `ProcessingOverview` calls `stageSegment` with no Match argument and is unchanged; `workSummary` reads `PLANNED` only for job labels, which still include Inventory for earlier batches.
- **Ordering:** the attention projection's `processing.questions` already counts Match questions (`matchQuestionItems`); the header-only heading now adds them through `batchQuestions`, so both sources agree.
- **Set and cleared:** `match_work` is derived on every read from the Match rows, the batch's jobs and its live lots; nothing is stored.
- **Known limit:** the header counts at most `MAX_HEADER_BATCH_STEPS` batches; an uncounted `/7` batch falls back to retained jobs and four rows until it is counted.

### PR-G2b review round 1 (Codex gpt-6.2-sol, `49594145`, 2026-12-10)

- **Fixed — a recheck held queued stages without counting the hold, and Images could read Done beside a reported hold** (findings 4 and 5; one rule). `held_lots` followed the stored `waits`, while the claim gate also holds on a pending search. Match work now counts holds per stage (`held: {research, images}`), for each live lot whose job for that stage isn't ready, from the gate's main reasons: an unsettled Match holds both, identifying holds Images, and a settled lot holds what it still waits on. A stage that has finished every lot can't be held, so Done and a hold no longer disagree. Tests: a clear lot rechecked before and after its stages finish; identifying and an Images-only wait; a failed recheck after both finished.
- **Fixed — pausing hid Match work** (finding 3). The pause stops agents, not Match, so a row's match question, failed search or search now outranks Paused. Test: a paused batch's Examine waits on its question, Research searches, and Images still pauses.
- **Fixed — an agent's older line replaced the reason a held row links to Match** (finding 6). A row Match decides shows Match's reason. Test: an Images session's line on a held row.
- **Fixed — the attention read could count a question the rows didn't** (finding 2). It reads Review and Match separately, and Match work filtered questions by Review's live lots. Questions now count as the Match read lists them, as the heading counts them. Test: an open question on a lot a newer Review read retired.
- **Registered — #553** (High, finding 1): outside its batch, the header never lists a Match batch whose only work is a match choice, because held jobs have no current attempt for the activity read to find. This predates PR-G2b (the Match pipeline's held jobs), and fixing it changes how the chip and popover choose batches. Inside the batch, the rows show the Match work.

### PR-G2b pre-review impact check (round 2)

- **Readers of `held`:** `match_work.held` replaced `held_lots` (searched `held_lots` in `contracts`, `intake-server` and `frontend`: only the helper, its tests and `stageMatch`). `stageMatch` reads `held[stage]` for Research and Images.
- **Siblings of the hold rule:** the claim gate (`held.ts`) stays the authority; the display mirrors its main reasons and the ready filter, and leaves out the rare ones (an unsettled amendment, a binding drift without a pending search, an attempt sealed under another outcome), which show as the lot's Match state or as the agent's own job state.
- **Ordering in `countedState`:** a failed job, then a running agent, then Match needs-you, then searching, then the pause, then agent waiting, queued, done and Match holds. `stageReason` and `stageLinkStep` read the same state, so the reason and the link follow it.
- **Questions:** counted from the Match read in both reads, as `processing.questions` counts them.

### PR-G2b review round 2 (Codex gpt-6.2-sol, `ca1dc717`, 2026-12-10)

- **Five blocking, one class** (a row's parts deciding from different facts): a searching lot counted as held for a choice; an agent wait taking a Match row's reason and link while its state came from Match; a failed group's requeue (job back to `unclaimed`) handing a lot's Match back to Examine; the attention read counting Match work from a Records snapshot and a Review snapshot taken apart, so a retired lot returned as unsettled; and an open batch with only Match work drawing no rows or bars.
- **Non-converging, so a design change, not another patch.** Rounds 1 and 2 found the same class. The rule: each stage row has one winning cause, from one snapshot, and that cause alone sets its state, pill, reason, link and hold count. The fixes, together:
  - `stageCause` (`frontend/src/header/workSegments.ts`) picks one cause per counted row, most pressing first; `stagePillWord`, `stageReason` and `stageLinkStep` read the step's cause, never the bare state. A seeded test checks, over 500 mixes, that a row links to Match exactly when Match is its cause and that a match question or failed search never reads as paused.
  - `held` per stage is split into `choice` (question or Something else) and `other` (a search, a failed search, identifying, no Match yet), with reasons "N lots held for a match choice" and "N lots waiting for Match".
  - Ownership reads durable attempt history: Research has run once the lot was claimed into an attempt (`processing_attempt_lot`, or an attempt past queued and waiting for capacity), which a requeue keeps. PG regression: a requeue after a failed recheck keeps the wait on Research's row.
  - The attention read's Match work is built in the records reader's one REPEATABLE READ transaction, beside Records, Processing and Match.
  - The popover lists the open batch, and the chip draws its bars, from Match work alone. Tests: the popover's rows and link, and the chip's bars (red without the change).
  - A seeded property test of `matchWork` (500 seeds) checks: unsettled totals the live unsettled lots; searching plus unavailable within unsettled; holds within each stage's unfinished lots; choice holds only for lots waiting on a choice; ownership never goes back; questions as listed.

### PR-G2b pre-review impact check (round 3)

- **Readers of the step's cause:** searched `stagePillWord|stageReason|stageLinkStep|processingSegments|stageSegment` in `frontend/src`. `StageRow` passes the step; `ProcessingOverview` calls `stageSegment` without Match and reads only state and fraction, so a cause it doesn't use changes nothing there.
- **Readers of `held`:** searched `held\.` and `match_work` in `frontend/src` and `intake-server/src`: `stageMatch`, `hasMatchWork` and the server helper. The contract and generated types are regenerated.
- **Readers of the records reader's result:** searched `recordsReader|readRecords` in `intake-server/src` and `tests`: the attention reader (now takes `matchWork`) and the stage-counts PG test's stub (given `matchWork: undefined`). The records route reads only `records`.
- **Ownership history:** `researchRanLots` reads attempt rows, which a requeue supersedes but never deletes; retention deletes a batch's attempts only with the batch.
- **Ordering:** in `stageCause`, a Match hold outranks queued agent work, since the jobs it holds are themselves queued; a pause outranks agent waits and holds, but not Match's questions or searches.

### PR-G2b review round 3 (Codex gpt-6.2-sol, `548b8e88`, 2026-12-10)

- **Five blocking, the same rule (one winning cause, from one snapshot) at its edges.** Mitch chose to fix all five and keep running rounds until none block.
  - **Fixed — the attention read's lot total and stage counts came from Review's snapshot while Match work came from Records'.** The records reader now returns `stageWork` (live lots and stage counts) from its transaction, and the projection uses it. Test: a projection whose Review read disagrees with the snapshot.
  - **Fixed — a question kept through Check again still decided the row.** A stage's `questions` now count only answerable questions (lot state `question`); `open_questions` counts every open one for the heading. Tests: a retained question behind a pending and a failed search, in `matchWork` and on the rows; the property test checks both counts.
  - **Fixed — identifying, then Check again before Research was claimed, moved the lot to Examine.** Ownership also reads the lot's `identify` outcome history (`researchOwnedLots`). PG regression: a paused batch's identifying lot, rechecked before any claim, stays Research's (red without the fix).
  - **Fixed — a running group's line explained a failed row.** `stageStatus` takes the row's step and shows only a session whose state matches an agent cause. Test: a failed row beside a running session gives its reason, or the failed session's line.
  - **Fixed — another batch's running job took the chip from the open batch's Match work.** `shownWork` keeps the open batch when it has Match work and no listed job. Test: an unrelated running job (red without the fix).

### PR-G2b pre-review impact check (round 4)

- **Readers of `questions` and `open_questions`:** searched `questions` under `match_work`/`MatchWork` in `frontend/src` and `intake-server/src`: `stageCause` (answerable, per stage), `matchReason`, `stageCountText` and `batchQuestions` (now `open_questions`). The attention heading counts `matchQuestionItems`, every open question, matching `open_questions`.
- **Readers of ownership:** `matchOwningStage` is called only by `matchWork` and tests; `researchOwnedLots` only by `readMatchWork`, inside each read's transaction.
- **Readers of `stageWork`:** only `projectAttention`; the fallback to Review's count remains for a source without processing.
- **`stageStatus` callers:** searched `stageStatus(` in `frontend/src`: `StageRow` only. An uncounted row (no cause) keeps the newest line, as before.
- **`shownWork` callers:** the chip only; the popover lists the open batch from `hasMatchWork` already.

### PR-G2b review round 4 (Codex gpt-6.2-sol, `83d293c5`, 2026-12-10)

- **Five blocking, the same rule at its edges.**
  - **Fixed — the popover mixed reads:** a row took counts from a newer attention read but its pause and status lines from the header read. `batchPaused` now takes the pause from the counts' read, and an attention-counted row shows no header session line. Test: a resumed batch the header still lists as paused (red without the fix).
  - **Fixed — a question asked of an identity that has since gone stale counted as answerable.** The answer command's checks are now `answerRefusal` (`processing/match/answers.ts`), which the answer command fails on and the work count calls read-only; such a question counts in `waiting_questions`, with the reason "N match questions wait for Match to search again". PG: the conflict question after its amendment goes stale (red without the check).
  - **Fixed — unclaimed jobs read as not started.** `unclaimed` counts as queued, and the header counts unclaimed jobs (`unclaimedSummary`) as the attention read does. PG: both reads' steps agree before the claim (red without the fix).
  - **Fixed — a paused Match batch outside it fell back to four rows.** The header counts the paused batches it lists, after active ones, within `MAX_HEADER_BATCH_STEPS`, and `match_batches` names every listed batch whose input version is `/7`, so an uncounted one still has three rows. PG: a paused batch read from outside it (red without the fix); popover: an uncounted Match batch.
  - **Fixed — a completed import took the chip from the open batch's Match work.** Only a Processing job of its own keeps the chip off the open batch's Match work. Test (red without the fix).

### PR-G2b pre-review impact check (round 5)

- **`answerRefusal` callers:** searched `requireAnswerable\|answerRefusal` in `intake-server/src`: the answer command (through `requireAnswerable`, with the same codes and order as before) and `answerableLots` in `work.ts`, read-only, with `retired` false because the Match read lists only live lots.
- **`batchPaused` callers:** the popover, the chip and `ResumeBatch` (which passes no counts and still reads the header's paused list).
- **`QUEUED` readers:** `countStageWork` only; Match holds still outrank queued agent work, so a held job reads as held.
- **Header counting order:** the open batch, then batches with active jobs, then paused ones, sorted, up to the cap. `match_batches` reads each listed batch's input version once, inside the header's transaction.
- **`shownWork`:** imports no longer keep the chip off the open batch's Match work; another batch's work still yields to it.

### PR-G2b review round 5 (Codex gpt-6.2-sol, `27c89126`, 2026-12-10)

- **Two blocking, one non-blocking; the loop is converging.**
  - **Fixed — a lot left waiting for Match after its group's turn read as waiting for the operator.** `retainHeldLotWaits` leaves such a job `waiting_for_user` with no question. `countStageWork` now takes the lots Match holds each step for (`matchHeldLots`, from the claim gate's rule) and counts a held, question-free waiting job as queued, in both reads. Tests: a unit case beside a peer's real question, and the parked-member PG test asserting the header's Research counts (red on the old counting).
  - **Fixed — a partial import still took the chip when the batch's finished lead was listed.** With Match work, the chip chooses only among the open batch's Processing jobs, else its Match work alone. The import test now lists the ready lead (red without the fix).
  - **Fixed (non-blocking) — `match_batches` could exceed its limit.** It is derived from the response's bounded lists: at most 100 work items, 50 sessions, 20 paused and 5 counted batches.

### PR-G2b pre-review impact check (round 6)

- **`countStageWork` callers:** searched `countStageWork(` in `intake-server/src`: the header's `currentJobs` and the records reader pass Match's held lots for a `/7` batch; `inboxProcessing` and other callers pass none and count as before.
- **`matchHeldLots`:** uses `holdsStage`, the same rule `matchWork`'s hold counts use, so a job counted queued is one the successor row shows as held.
- **`shownWork`:** with Match work the open batch's own Processing jobs decide; without it, unchanged.

### PR-G2b review round 6 (Codex gpt-6.2-sol, `d0e234fc`, 2026-12-10)

- **One blocking, one non-blocking.**
  - **Fixed — a lot parked for its search still read "waiting for you" in the chip headline and batch pill.** Same class as the earlier rounds: the headline and pill read the job's stored state, not the counts' cause. `jobState(item, read)` now reads a listed `waiting_for_user` Processing job as queued when the same header read counts its stage with nothing waiting; the headline (`workSummary`), the batch pill (`batchState`) and the job's Details line use it. The stored state and lane occupancy are unchanged. Test: the header and popover with a parked Research lot (red without the fix).
  - **Fixed (non-blocking) — the frontend and intake-server architecture docs described the pre-change header.** Both now describe the one-cause rows, Match work, `match_batches`, paused-batch counting and the held-lot rule.

### PR-G2b pre-review impact check (round 7)

- **`jobState` callers:** searched `jobState(` and `batchState(` in `frontend/src`: `workSummary` (`stepsIn`, `focusBatch`), the popover's batch pill and Details line take the read; `ActivityPopover`'s import rows keep the stored state (imports never wait for Match).
- **Uncounted batches:** with no `batch_steps` entry the stored state stands, as before.
- **Real agent waits:** a stage the read counts with a waiting job keeps every listed waiting job as waiting.

### PR-G2b review round 7 (Codex gpt-6.2-sol, `c38dbf9d`, 2026-12-10)

- **Three blocking, all the one-cause class again; the loop is not converging by patching.** Rounds 5–7 kept finding displays that read a job's stored state or an aggregate that only sometimes describes it. Design change: the fact moves to the job. One server helper (`jobParked`: the job waits for the operator while its attempt doesn't) marks a parked job in the Processing snapshot, its summary, the activity read and the header items; every count and display reads that, and the stage-level guesses (round 5's Match-held argument, round 6's read-based `jobState`) are gone. A counted batch's pill takes its most pressing active row's state.
  - **Fixed — one real wait made a parked peer count as a second.** `parked` is per job. Test: a parked job beside a real wait, headline "· 1" and Details (red on `c38dbf9d`).
  - **Fixed — after Match cleared and before the wake, a parked lot read as an operator wait** (and stayed so in a paused batch). `parked` holds until the wake queues the group. The recheck PG test reads the header between settlement and wake; both group tests are red with `jobParked` disabled.
  - **Fixed — a question kept through Check again made the batch pill ask while Match searched.** The pill's state comes from its rows; the all-open count shows only while it asks. Tests through the header's counts and the attention read (red on `c38dbf9d`).

### PR-G2b pre-review impact check (round 8)

- **`jobParked` readers:** searched `parked` in `intake-server/src` and `frontend/src`: snapshot builder, `processingSummary`, `activityJob`, the header's two item builders, `countStageWork`, frontend `jobState`. `inboxProcessing` counts open questions and active jobs only, unaffected.
- **Set and cleared:** derived on every read from the job and attempt rows; nothing stored. It clears when the wake queues the group or a claim moves the job.
- **Batch pill:** uncounted batches keep the job-and-question path; counted ones read rows. A failed row now outranks questions in the pill, as in the headline.

### PR-G2b review round 8 (Codex gpt-6.2-sol, `77424be9`, 2026-12-10)

- **Four blocking; two more of the one-cause class (uncounted rows, the headline), one compatibility gap, one older classification the new pill exposed.**
  - **Fixed — a tab open across the deploy would reject the header read.** New read level 2 (`READ_LEVEL = 2`): `forReadLevel` now takes a field-to-level table and leaves `match_work`, `match_batches` and `parked` out for an older build; the header, attention and activity routes apply it, as the Processing route already did. Tests: the header route at levels 2, 1 and none; a PG test that a level 1 build's schemas take the header, attention, Processing and activity reads unchanged apart from the new fields (both red with the gate disabled).
  - **Fixed — an uncounted row read a parked job as waiting.** `processingSegments` reads a parked job's step as queued (red on `77424be9`).
  - **Fixed — the headline called the batch idle while Match needed a choice.** `workSummary` takes the open batch's Match work from the bars' counts (red on `77424be9`, in `workSummary` and through the chip).
  - **Fixed — the pill called a resumable interruption Failed.** `countStageWork` counts an interrupted job as waiting unless its session is `resume_unavailable`; the header's summary carries each interrupted job's session state. This changed two existing tests' expectations (`processing-steps`, `attention-projection`), which encoded the old rule.
  - **Registered (out of scope, Medium) — #558:** Processing Overview still counts a parked job as waiting. `TODO(#558)` at `frontend/src/processing/source.ts`.

### PR-G2b pre-review impact check (round 9)

- **`forReadLevel` callers:** searched `forReadLevel(`: Processing, agents (sessions, history), header, attention, activity. Each field name in the table is unique to its field across these reads (checked against `origin/main`'s OpenAPI: none of the three existed).
- **Interrupted classification:** searched `'interrupted'` in `intake-server/src/processing/steps.ts` and `attention/projection.ts`: `failedJobItems` still lists an interrupted attempt as a need-you item, and `processing.failed` counts it; the stage counts now say waiting, which also needs the operator.
- **`workSummary` callers:** the chip and the popover's idle flag both pass the same counts as their bars.

### PR-G2b review round 9 (Codex gpt-6.2-sol, `38a43a98`, 2026-12-10)

- **Three blocking, all the one-cause class.**
  - **Fixed — an unresumable session read "Waiting for you" in the headline, Details and an uncounted row.** The header marks it `resume_unavailable`; `jobState` and uncounted steps read it as failed. Tests: PG header read for both interrupted outcomes, inside and outside the batch; frontend unit (all red without the fix).
  - **Fixed — the batch pill disappeared with Match as the only work and no question.** A counted active row shows it (`hasActiveRow`). Tests: searching and couldn't-search with nothing listed (red on `38a43a98`).
  - **Fixed — an archived batch asked for a match choice the command refuses.** Match work carries `archived_batch` from the read's snapshot; the reason and headline ask for Resume archived batch. Tests: PG both reads; frontend row and headline (red without the fix).
- The new fields are read level 2 (`archived_batch`, not `archived`, which the Processing snapshot already has).
- **Stopping rule:** this is round 9 of a PR loop; the review-loop rule caps PR loops near three rounds and asks Mitch before continuing. Round 10 waits on his decision.
- Mitch (2026-12-11): keep running rounds, up to five more.

### PR-G2b review round 10 (Codex gpt-6.2-sol, `745e9985`, 2026-12-11)

- **Two blocking, the one-cause class.**
  - **Fixed — the headline said idle, and the popover could drop the batch, after a clear verdict queued Research and Images before any claim.** Those jobs are counted but not listed. `workSummary` takes the open batch's whole counts and names the counted stage (`countedStageWork`); the popover lists the open batch when its counts hold work (`hasCountedWork`). Tests: `workSummary` and the chip and popover (red on `745e9985`).
  - **Fixed — an archived failed search pointed at Check again.** The row and headline ask for Resume archived batch first. Tests: row and headline (red on `745e9985`).

### PR-G2b pre-review impact check (round 11)

- **`workSummary` callers:** searched `workSummary(`: the chip and the popover's idle flag; both pass the open batch's counts, as their bars use.
- **`hasMatchWork` callers:** the chip's `openMatch` (Match work alone keeps its rows) and `hasCountedWork`; the popover now lists by `hasCountedWork`.
- No server code changed this round.

### PR-G2b review round 11 (Codex gpt-6.2-sol, `5778a788`, 2026-12-11)

- **Three blocking, the one-cause class.**
  - **Fixed — after a clear verdict the chip dropped its bars, or showed an import's, beside "Research queued".** The chip picks the open batch by `hasCountedWork`, the same decision as the headline and popover. Tests: three stage bars with nothing listed and beside a finished import (red on `5778a788`).
  - **Fixed — a paused batch's counted-only work read "queued".** `countedStageWork` takes the most pressing row as `processingSegments` resolves it, with the counts' pause. Test: chip headline says paused (red on `5778a788`).
  - **Fixed — an archived rebound lot read "Searching InvenTree" with no search requested.** `matchWork` counts it unsettled, not searching, in an archived batch; the row and headline ask for Resume archived batch. Tests: `match-work` unit, row reason (red without the fix).

### PR-G2b pre-review impact check (round 12)

- **`countedStageWork` callers:** `workSummary` and `hasCountedWork` (chip, popover). Rows-based, so a Match cause, a pause and agent work resolve as the rows do.
- **`matchWork` searching count:** read by the stage cause (`match_searching`), the headline's "Match searching" and the bar's sheen; an archived drift lot now reaches none of them and stays in `unsettled` and the successors' holds.

### PR-G2b review round 12 (Codex gpt-6.2-sol, `2335a0ad`, 2026-12-11)

- **Three blocking, the one-cause class.**
  - **Fixed — listed jobs still decided the headline ahead of the rows** (a pause after a claim read "Research queued"; an answer the newer counts showed still read "waiting"). With counts, the headline is worded from the resolved rows (`countedSummary`); listed jobs decide it only for an uncounted batch. This changed one existing test's expectation (`HeaderStatus`: the counts' failed Images job now leads, as the bars show it). Tests: both sequences (red on `2335a0ad`).
  - **Fixed — a rebound lot with no search requested counted as searching in an unarchived batch** (the sweep waits for a current identity and an unpaused Examine). `matchWork` counts searching only for a requested search, in every batch. Test: `match-work` unit (red on `2335a0ad`).
  - **Fixed — an archived Research-owned rebound lot read the hold's reason.** New cause `match_archived` (lots still to be matched in an archived batch) on the owning row, ahead of the pause and holds. Test: Research row asks for Resume, Images keeps the hold (red on `2335a0ad`).

### PR-G2b pre-review impact check (round 13)

- **`workSummary`:** the counted path reads `processingSegments` with the counts' pause and the sessions, the same call the popover and chip make; the uncounted path is unchanged.
- **`StageCause` readers:** searched `StageCause`/`stageCause` and the `match_` prefix: `matchReason`, `matchDecides` (links to Match), `stageStatus` (agent causes), `countedSummary`. `match_archived` is a Match cause, so it links to Match and shows no agent line.

### PR-G2b review round 13 (Codex gpt-6.2-sol, `a57ea0f8`, 2026-12-11)

- **Four blocking, the one-cause class again.** Two rounds running found cases of it, so this round tests the rule directly: inside a counted batch, the headline's state is the most pressing state among the resolved rows and listed imports, and it is idle only when none is active. A seeded property test (400 seeds of random counts, pause, Match work, archive and imports) checks it.
  - **Fixed — a failed import read idle once the batch had counts.** Listed imports join the counted headline.
  - **Fixed — an older read's session said an agent was working after the counts showed it done.** Sessions name agents only for a working row; the chip spins from the rows.
  - **Fixed — a pause with a retained question led with the wait.** Waits come from row causes; one behind a pause or running turn follows as detail.
  - **Fixed — a finished stage whose lot was rebound read Done.** `match_unsettled` comes before `done`.
  - Tests: one regression each plus the property test, all red on `a57ea0f8`. The spinner fix has no test of its own: it reads the same segments the bars draw.

### PR-G2b pre-review impact check (round 14)

- **`stageCause` order:** `match_unsettled` before `done` affects every reader of row state (bars, popover pill, headline). Examine's lots still to be matched now read queued rather than done; held successors are unchanged.
- **Chip spinner:** Processing and Match-only chips spin from segments; import chips still from the import's steps.

### PR-G2b review round 14 (Codex gpt-6.2-sol, `323005c6`, 2026-12-11)

- **Four blocking, open; the loop is not converging** (blocking per round from 9: 3, 2, 3, 3, 4, 4). Every case is two inputs refreshed at different times (the header read, the attention read, retained counts) feeding one display part.
  - The chip spins from retained counts after the headline says Updating (spinner not gated on `fresh`).
  - The popover heading's pill falls back to an older listed job when the newer counted rows are all done (`countedBatchState`).
  - A working row lets an older read's `active` label ("Import working") name the headline.
  - With `work_truncated`, a counted batch with no active row claims idle; the counts don't cover imports.
  - Non-blocking: the property test's generator produces states the server can't (more unsettled lots than lots, Match subcounts above unsettled) and never varies sessions, lane, truncation or read order.
- Stopped after the authorised rounds; a design decision is put to Mitch.
- **Decision (Mitch, 2026-12-11): one display function.** Build one function that decides the open batch's whole display from one consistent input, instead of patching each case.

### PR-G2b design change after round 14

- **`openBatchView` (`frontend/src/header/openBatch.ts`).** From the newer of the two reads' counts it returns the rows, heading pill, listed flag, summary and spinner; the chip and popover call it with the same reads. The header read adds only imports, the lane and coverage.
- **Round 14 fixes that fall out of it:** the spinner needs a current read; the counted heading pill is the most pressing active row, with none when no row is active (no fallback to listed jobs); the header's sessions name agents only when the counts are its own (`countsRead`), otherwise the working row's label; a cut work list reads Status incomplete instead of idle.
- **Tests.** A seeded sequence test (`openBatch.test.ts`, 600 seeds) builds the header and attention reads from per-lot outcomes, so counts can't exceed what the server counts (one Examine lead job, at most one job per lot per stage, Match subcounts within unsettled lots, holds only on queued successor jobs). It applies them in either order, with freshness, truncation, the lane, sessions and imports varied, and checks the pill, listed flag, spinner, headline state and idle proof. Each of five mutations (spinner ignoring freshness, agents named from the older read, truncation claiming idle, imports left out, pill ignoring the pause) fails it. Regressions: popover pill with newer done counts, import label under attention counts, truncated idle (red on `9556547a`). The earlier property test, which generated states the server can't, is removed.

### PR-G2b pre-review impact check (round 15)

- **Readers of the replaced helpers:** searched `hasCountedWork`, `countedBatchState`, `countedStageWork`, `workSummary(`. Chip and popover use `openBatchView`; `countedBatchState` remains only for other batches, whose counts and jobs come from the same header read; `hasCountedWork`, `countedStageWork` and `hasMatchWork` had no other reader and are removed.
- **Uncounted open batch:** `view.counts` is absent, so the chip and popover use their existing paths.
- **Agents in the headline:** the header's sessions are dropped when the counts are attention's, so a running row reads "Research working" rather than "2 agents working" until the header read is newer.

### PR-G2b review round 15 (Codex gpt-6.2-sol, `de1c52ea`, 2026-12-11)

- **Two blocking: consumers that still read the header beside the view.** The design held; two parts didn't use it yet.
  - **Fixed — an older read's held slot relabelled a newer Match search** ("slot held" on the pill, "Slot held" on the phone chip). A counted open batch's pill and phone word come from its rows only. Test: popover pill (red on `de1c52ea`).
  - **Fixed — the chip's `+N` counted the open batch's finished Processing from the older header.** `otherOpenWork` counts it only when the view's rows are active; the seeded test checks it.
- **Non-blocking, fixed — the generator made impossible states** (waiting questions outside `open_questions`, missing holds). It now builds each read from a per-lot server snapshot counted as `matchWork` counts it (`intake-server/src/processing/match/work.ts`: holds per unfinished successor, identifying holds only Images, every open question counted), and the header lists its snapshot's open jobs. 1000 seeds; six mutations each fail it. Not done: driving the chip and popover components through two reads in sequence; the rules are checked on the view both call.

### PR-G2b pre-review impact check (round 16)

- **Open-batch display parts, searched in `ActivityIndicator` and `ActivityPopover` for header reads (`data.work`, `slotHeld`, `jobs`, `otherOpenJobs`):** headline, glyph, detail, bars, spinner, pill, phone word and `+N` now come from the view; `progress` reads the same counts; Details still lists the header's jobs, labelled as diagnostics; `showMark` and the named job come from the header's listing, which says what is listed, not its state.

### PR-G2b review round 16 (Codex gpt-6.2-sol, `f9db0483`, 2026-12-11)

- **Two blocking, narrower edges of the same rule.**
  - **Fixed — the chip hid `+N` when its open batch drew counted bars with no job listed.** `otherOpenWork` takes the shown group (`ownShown`), and the count and progress render for counted-only bars. Test: chip with another batch's running job (red on `f9db0483`).
  - **Fixed — a cancelled attempt still holding its slot counted in "2 agents working".** The headline counts only current, running sessions. Test: unit (red on `f9db0483`); the seeded test checks it too.
- **Non-blocking, partly fixed — generator realism.** Research owns a lot's Match only once its job is claimed; sessions come from the snapshot's running jobs, with an occasional cancelled earlier attempt still holding its slot; `otherOpenWork` is checked with a named job and with counted-only bars. Not done: modelling claim history and attempt IDs for unclaimed jobs, and driving the components through both read orders.

### PR-G2b pre-review impact check (round 17)

- **`agentsWorking` readers:** only `countedSummary`; the uncounted path's `working()` still counts slot holders, as before this change.
- **`otherOpenWork` callers:** only the chip.

### PR-G2b review round 17 (Codex gpt-6.2-sol, `38d881a2`, 2026-12-11)

- **Three blocking.**
  - **Fixed — an older running Processing job chose the chip's bars and `+N` beside a failed import** once newer counts showed Processing done. With counts, `shownWork` leaves the open batch's listed Processing jobs out of its choice. Test: chip with attention counts done (red on `38d881a2`).
  - **Fixed by removing the cause — the agent count in the counted headline** (a cancelled attempt whose session still runs counted; a group whose anchor lot left didn't). Counting agents exactly needs the server's group currency and attempt state, which the sessions read doesn't carry consistently, so the counted headline names the working row ("Images working") and the row's pill keeps the count from the counts. The seeded test checks a counted headline never gives an agent count. The uncounted path still counts slot holders, as before this change; the header's anchor-only `current` (`intake-server/src/header/active-sessions.ts`) is left as it is, since nothing in the counted display reads it now.

### PR-G2b pre-review impact check (round 18)

- **`countsRead` removed:** its only reader was the agent count. Searched `countsRead`: none left.
- **`shownWork` with counts:** its other branches are unchanged; with counts and active rows the open batch's own Processing is taken first, as before.

### PR-G2b review round 18 (Codex gpt-6.2-sol, `960937f6`, 2026-12-11)

- **One blocking.** Round 17's fixes held.
  - **Fixed — a paused, archived Match batch offered a Resume that sent nothing.** Its Match work keeps it listed and its counts keep the pause, but the header's paused list (which Resume checks at the press) leaves archived batches out. An archived batch now asks for Resume archived batch from its page, with no button; any other paused batch the header doesn't list gets Resume disabled, with the reason. Tests: both (red on `960937f6`).
- **Non-blocking, not done — the round 17 chip regression reaches attention's counts by the header leaving the batch uncounted**, not by a newer attention read superseding a counted header. The seeded test covers either order on the view; a chip-level two-read regression is left for follow-up.

### PR-G2b pre-review impact check (round 19)

- **Resume:** only the popover's paused row renders `ResumeBatch`; the session drawer's pause control is separate and unchanged.

### PR-G2b review round 19 (Codex gpt-6.2-sol, `cd225e15`, 2026-12-11)

- **One blocking: the archived-and-paused reasons weren't truthful.**
  - **Fixed — an archived Match batch's notice left out the agents' Resume** that restoring the batch doesn't lift. It now says to resume the archived batch from its page, then its agents here.
  - **Fixed — an unlisted paused batch's reason said to wait for a read**, which never clears for an archived batch. It now says the read doesn't list the batch as paused and that an archived batch is restored from its page first.
  - **Registered — #579 (Medium):** only Match work says a batch is archived, so the popover can't tell an archived earlier-pipeline batch apart; on `main` its Resume shows enabled and does nothing. The fix needs the archived state on the counts in both reads, a contract change out of proportion to this PR. `TODO(#579)` at the reason.

### PR-G2b review round 20 (Codex gpt-6.2-sol, `7d511669`, 2026-12-11)

- **One blocking.** Round 19's fixes held.
  - **Fixed — away from any batch, the headline read a parked Research job as "Research queued" while the bars showed its Match search.** Outside a batch, `workSummary` resolves the headline's batch from the header's own counts for it (same read) when it has them, naming no failure and claiming no idle, as the uncounted path does there. Test: the parked-search fixture rendered with no batch open (red on `7d511669`).
- **Non-blocking, fixed — the unlisted Resume test now asserts the archive-first sentence too.** Driving the two-read transition through the component is still not done.

### PR-G2b pre-review impact check (round 21)

- **`workSummary` outside a batch:** callers are the chip (no `batchId`) and the popover's idle check (never idle outside a batch). `focusBatch` still picks the batch; only its wording now comes from counts when the header has them. Failures stay unnamed outside a batch: `countedNeeds`'s failed entries are dropped there.

## Changes to the plan

### PR-G2b review round 21 (Codex gpt-6.2-sol, `56c3d2fc`, 2026-12-11)

- **One blocking.** Round 20's fix held.
  - **Fixed — away from any batch, the headline said "Match searching InvenTree" while the bars showed a running import of the same batch.** The counted summary now says what its headline is about (`subject`: the batch's Processing or an import), and outside a batch the chip picks its bars from that subject, drawing a counted batch's Processing bars even with none of its jobs listed. Inside a batch the earlier rule stands: an import doesn't take the chip from the open batch's Processing. Test: chip with an import beside the search (red on `56c3d2fc`).

### PR-G2b pre-review impact check (round 22)

- **`subject` readers:** only `shownWork` and the away-from-batch bars and `+N`; the uncounted path leaves it unset, so `shownWork` behaves as before there.

### PR-G2b review round 22 (Codex gpt-6.2-sol, `962d2c41`, 2026-12-11)

- **Two blocking, narrow away-from-batch cases.** Round 21's fix held.
  - **Fixed — "Import queued" drew another run's recovery bars.** The summary carries the run whose state it gives (`importId`), and the chip draws that run. Test: two runs, the recovery run first by ID (red on `962d2c41`).
  - **Fixed — with an import leading, the batch's paused Processing (counted, not listed) was missing from `+N`.** Away from a batch, that batch's Processing counts from its counted rows whichever work leads. Test: chip (red on `962d2c41`).
- **Decision (Mitch, 2026-12-11):** fix these two, run one final round, then open the PR; anything that round finds is registered as a known issue rather than fixed in the loop.

### PR-G2b review round 23, final (Codex gpt-6.2-sol, `fdacd6e7`, 2026-12-11)

- Round 22's fixes held. As decided, its findings are registered, not fixed in the loop:
  - **#588 (High):** away from a batch, a counted paused batch whose only work is a Match question leaves the chip on "Agent activity" and the popover saying no active work is listed; `focusBatch` picks only from listed jobs and sessions. Related to #553. `TODO(#588)` at `focusBatch`.
  - **#589 (High):** inside a batch whose Processing is inactive, an import headline's `importId` isn't honoured by `shownWork`, so a second run can draw the bars. `TODO(#589)` at `shownWork`.
  - **#590 (Medium):** away from a batch, a slot held by a reaped attempt can relabel the phone chip's Match search as "Slot held". `TODO(#590)` at the compact word.
  - **#591 (Medium, Testing):** the two away-from-batch import chip tests use import rows without the segments the server always sends. `TODO(#591)` at the tests.

### PR-G2b open items

- Known issues registered by this PR: #553, #558, #579, #588, #589, #590, #591.
- Not done: driving the chip and popover components through two reads in sequence; the rules are checked on `openBatchView` by the seeded test.

### Task 15 (PR-G2b)

- **Mitch, 2026-12-10:** Match isn't its own popover row. "I'm actually wondering if it would even make sense to have Match as its own stage. Perhaps this could be incorporated into the existing stages?" A lot's Match belongs to Examine until its Research has run, then to Research. Task 15, the design's "Match in the activity popover", the proposal's prerequisite line and a new `header-workflow-status` delta now say so; the first proposal (a fourth Match row in Inventory's place) is rejected. Canvas board `ActivityPopoverMatch`, design log M1 at v242.
- The scope grows from a frontend change to a read change as well: neither the header read nor the attention read said whether a batch goes through Match or where its Match work sits, so both gain `match_work`, built by one server helper.

### Task 5 (PR-E1)

- **2026-11-25T11:05+11:00, task 5 (PR-E1):** the design said the montage is a `sharp` composite and the 6.9 MB logo set is bundled. The montage takes `sharp` thumbnails onto a canvas, since its labels are drawn with canvas text in the decoder's bundled font (LiberationSans from `pdfjs-dist`), and the bundle is the set's index and logos (222,134 bytes of files); its grid pages are for reading by eye and stay with the skill. The design is updated to match.

- **2026-11-25T09:39+11:00, task 5 (PR-E1):** the contract schemas for recipe `/2` and the new decoder headers were written with their contract tests rather than before them; the decoder's parity tests were written first and failed first.

- **2026-12-09, from `bi-035-route-frontend-through-intake-api` task 4.2:** the "VM credential management" scenario in this change's development-launcher delta now says the UI proxies no `/personal-runner` path with the VM switch on or off. That change removed the proxy, so a later sync of this delta must not restore the proxy sentence. The landed scenario in `openspec/specs/development-launcher/spec.md` got the same edit.

## Unexpected challenges

### Task 5 (PR-E1)

- **2026-11-25T09:39+11:00, task 5:** straightened crops can't match crop.py pixel for pixel. Pillow's rotation uses a cubic with a = −1 and libvips, which renders every view, Catmull-Rom (a = −0.5); resampling the script's geometry with a = −1 leaves no value more than four levels off, and with a = −0.5 it reproduces the decoder's residual. Matching exactly would need a second resampler, which the task's single geometry path rules out. Crops, quarter turns and white balance with intact gains match exactly. Superseded for straightening by the ground-truth entry below.
- **2026-11-25T09:39+11:00, task 5:** crop.py's own white balance turns saturated parts on the bench fixture (a gold band, a green part) by 7–9.5°, so on those crops the guard holds the gains back and parity can't apply. The parity fixtures use crops whose gains the guard leaves intact, and a third crop checks the guard on the script's gains.

## Decisions made during implementation

### Task 15 (PR-G2b)

- **Rows (Mitch chose "As proposed"):** a match question shows Waiting for you only on the owning row; Research and Images show held lots as Queued.
- **Searching (Mitch chose "Working, animated"):** a row the app is searching for says Working with the sheen; a search that couldn't run says Waiting for you with Check again. This departs from "Only working stages animate", amended in the delta.
- **Examine's share (Mitch chose "Done only once matched"):** a lot counts as past Examine only once its Match has settled. No counts of lots matched or of existing and new Parts.
- **Minimise rework (Mitch):** this change must not build what the follow-up change "Match with Examine" removes. So one helper decides a lot's owning stage and one decides "settled", counts are by owning stage rather than decision kind, and no Something else or provisional UI is built here.
- **Follow-up change (Mitch):** "Match with Examine" is its own change after PR-G2c, with Something else routing in it rather than as a task before PR-G2c ("your reasoning for a separate change makes sense"). Its look for the suggested option was approved on the canvas on 2026-12-10.

### Task 5 (PR-E1)

- **2026-11-25T09:39+11:00, task 5:** the light bounds. White balance: grey-world gains bounded to ±15% (crop.py allows 0.8–1.25), held back in eighths towards 1 until no saturated pixel turns more than 5°, and refused when even an eighth would. "Saturated" is HSV saturation of at least ½ with channels at least 48 levels apart: near-neutral pixels are what white balance should turn, and below that spread one level of rounding moves hue by several degrees. Contrast is a luminance autocontrast clipping 0–5% at each end (`contrast_clip_permille` 0–50), gamma 0.5–2.0 (`gamma_thousandths` 500–2000), and sharpening crop.py's unsharp mask (radius 2, 80%, threshold 3) on luminance; each scales a pixel's three channels together, held back where one would clip, so only rounding turns a hue; outside the saturated pixels the guard protects, rounding can turn or erase the hue of a dim pixel. Rejected: per-channel versions as in crop.py, which shift hue.
- **2026-11-25T09:39+11:00, task 5:** a recipe `/2` derivation (`media-decode/1` with the recipe) that doesn't fit its page, or whose white balance the guard refuses, returns `malformed` rather than a new decode state, which would change the retained media states. `preview_images` reports that refusal per crop, so a refused recipe needn't reach a proposal; a page or geometry mismatch fails the whole preview as `malformed`.
- **2026-11-25T11:05+11:00, task 5:** after review, the light step as a whole turns no pixel that was saturated before it more than 5° from its source. Independent rounding could turn a dark saturated pixel such as RGB 48, 5, 0 to another hue or to grey, so luminance adjustments keep a protected pixel's output spread at 12 levels or more and rebuild its middle channel from the rounded ends, which bounds their hue error at 2.5°; when they follow white balance, its guard gets the remaining 2.5°. `render_view` takes a recipe `/2` without marks, lit at full resolution and then sized, as the task's outcome says. Each `preview_images` page names the evidence version, digest and page it came from; a recipe naming another, two slots giving one version different originals, or two slots claiming one evidence page with different pixels, is `malformed`. `match_logo` shrinks a query to 1024 px on its long edge before thresholding, so an elongated crop can't square up beyond the decoder's memory.
- **2026-11-25T09:39+11:00, task 5:** `match_logo` straightens with the shared view geometry (quarter turns and at most 15°), not straighten.py's arbitrary rotation or four-corner flattening, which would be a second geometry path. A blank region returns no candidates, where match.py fails.
- **2026-11-25T15:10+11:00, task 5:** straightened crops are judged against ground truth, with Mitch's agreement. `generate.py` draws the bench scene again with exact geometry at 8× supersampling, blurs it 0.8 px in floating point (an integer blur darkens flat colours by about 2 levels at that sigma), prints the photo's own seed-22 σ 4 noise on the subject as one-pixel cells, and averages it down: once upright as a source, and once turned directly onto each straightened crop's output grid (−7° and −86.5°). A crop of that source must come within a mean of 1 level and 6% of values more than 4 levels off, and at least as close as crop.py's crop of the same source; against crop.py itself it only has to stay within a mean of 3 levels and 20%, a check for gross geometry errors that a more accurate method can't fail. The truth has a bias: grain printed as one-pixel cells favours area-averaging resamplers, and no rotation can reproduce real sensor noise, which isn't attached to the subject.
- **2026-11-25T15:10+11:00, task 5:** straightening resamples with bicubic everywhere, Mitch's choice: the view geometry, recipe `/2` derivations and retained `documentary-rotated-region/1` derivations, so retained derivations derive as before. Against the truth, means at 7° and −3.5° were: bicubic 0.64 and 0.74, `lbb` 0.58 and 0.67, `nohalo` 0.53 and 0.64, crop.py 1.12 and 1.44. A 51 MP straightened, lit derivation in the decoder container took 8.4 s with bicubic, 18.8 s with `nohalo` and 17.1–18.6 s with `lbb`. The gain of about 0.1 level from `nohalo` or `lbb` doesn't justify more than twice the time against the decoder's 25 s in-container kill (`timeout --signal=KILL 25s`, inside the runner's 30 s wall clock). An ordinary crop's rotation samples at about 1:1 (shrinking to a view is a separate filtered resize), so no reduction case is handled; a crop only a pixel or so across on one axis can be enlarged on that axis when the corner guard's window rounds up to whole output pixels. An earlier figure of 9.3 s for `lbb` was measured with bilinear: sharp has no `interpolators.lbb` key (it is `interpolators.locallyBoundedBicubic`), and an undefined interpolator falls back to libvips' bilinear.
- **2026-11-25T15:10+11:00, task 5:** with Mitch's agreement, the white-balance hue guard keeps its 16-level floor, and the capture-media delta now states the exception: a colour whose brightest channel or channel spread is below 16 levels has no hue protected. Extending the guard to near-black pixels such as RGB 10, 4, 0 would hold white balance back on almost every photo with dark shadow noise.
- **2026-11-25T13:45+11:00, task 5:** the white-balance guard watches saturated pixels down to the same 8-bit floor (HSV saturation ≥ ½, brightest channel and spread both ≥ 16), since the earlier 48-level cutoff let a fully saturated dark band such as RGB 47, 20, 0 turn 6°. When luminance adjustments follow white balance, the final pixels are checked against the source and white balance is held back a further eighth until no saturated pixel turns more than 5°, or refused. This supersedes the 48-level cutoff in the light-bounds entry.
- **2026-11-25T13:10+11:00, task 5:** luminance adjustments have their own protection floor, separate from the white-balance guard's 48-level cutoff (since lowered to the same floor): a pixel is protected when its brightest channel and channel spread are both at least 16 levels, where its hue is meaningful in 8 bits. Below the floor one level of rounding already moves hue by 4° or more, so the pixel isn't protected and darkening may turn or erase its hue; forcing a spread there would brighten near-greys. Rejected: reusing the guard's cutoff, which left RGB 47, 5, 0 unprotected.
- **2026-11-25T13:10+11:00, task 5:** `inspect_region` places each box name at the first of its box's inner corners, or just outside its top or bottom, where all its ink fits the preview and covers no earlier name, then falls back to the box's number (also used for a name that draws no ink, such as spaces), and reports the `drawn_label` each box got. Chips are sized from the glyphs' measured ink bounds, as grid.py's text box is, so stacked accents can't be clipped. Label spacing is measured on the labels an interval would draw, not on the region's undrawn end.
- **2026-11-25T11:40+11:00, task 5:** `inspect_region` departs from grid.py where its labels would be unreadable. A label that would run off the right or bottom edge goes on its line's other side, and lines and labels share one preview pixel kept inside the preview (grid.py can round the last line off the canvas). Labels thin out to every 2nd, 5th, 10th … line until they fit apart, and the x label row moves up in a preview only just taller than it. Axis labels and box names are laid out together, drawn over the lines and outlines; an axis label that won't fit or whose chip would intersect another is left out and not reported. The labelled values are grid.py's, but the port can thin labels where grid.py's chips still fit, since it measures the decoder's font and keeps a wider gap between labels. Gamma 1000, the identity curve, counts as no luminance adjustment, so it leaves white balance its full hue budget.
- **2026-11-25T09:39+11:00, task 5:** the logo set bundled with the decoder is the skill's `index.json` and 483 logo GIFs (222,134 bytes of files), copied into `media-decoder/src/chip-logos/` so the image build's existing `media-decoder/src` copy carries it; the grid pages (4,865,808 bytes) stay with the skill. A test checks the copy against the skill byte for byte. Reference shapes are computed on each request rather than shipped precomputed, so the set can't drift from its shapes; a match took under 3 s in the decoder container, within its time limit.

## Open items

### Task 5 (PR-E1)

- Recipe `/2` is in the decoder's input header only. The retained `MediaRecipe` DTO, its OpenAPI schema and the intake server's parsing of the new output headers (`media/decoder-output.ts`) come with their first consumer in task 10 (PR-E2) or task 6 (PR-F).

### Operator-selected Part photos (Mitch, 2026-12-01)

The Capture edit still records add stock immediately. Before Images starts, read the selected Part by PK and request a Part photo alongside stock photos only when that Part has no image. This supersedes the stock-only assumption in the November 30 decision. Preparation still checks the target independently.

A confirmed parameter fill that preparation can establish is no longer missing blocks the lot until the operator clears the confirmation in Records (Mitch, 2026-12-01).

Mitch chose a summary by lot and reason with all detailed preparation issues available on demand above 100 issues (2026-12-01). The summary and detail pages are retained in the same transaction as the blocked result for exact replay. A failed interactive recheck must keep existing fill confirmations visible and clearable.

A preparation replay applies the caller's run visibility to inline blockers and retained pages, including receipts saved before issue paging existed. The original receipt stays immutable. Records and preparation use the same lot ownership and readiness check for a confirmed Part crop. Choosing an existing Part immediately shows the decision, while its candidate-derived fields wait for the choice's own search to settle.

PR-F round 12 follow-up: a lapsed correction uses the persisted core key digest, which excludes terms supplied by Research match notes. Records and preparation compare the selected versions of usable crops per destination Part. A datasheet fill retains its PDF transfer identity and original operation key so a later stock round verifies the existing attachment, including its Datasheet comment and downloaded bytes, before reusing it. A selected PDF already uploaded as an ordinary attachment cannot satisfy a missing datasheet by replaying the upload.

PR-F round 13 follow-up: different Capture Part subjects can share an inventory Part after the operator dismisses the duplicate warning. For a selected PDF on that Part, preparation and approval choose one upload per destination and version. A later approval verifies the file under its original subject and journal operation. Reversing the upload order leaves the ordinary attachment in place and reports the missing datasheet conflict. Research notes now retain an empty operator identity after the identifiers supporting a correction are removed. A weak note that finds nothing preserves the New Part decision.

PR-F round 14 follow-up: earlier runners require the exact original transfer key as well as the five-field prior reference. Preparation refuses a reuse they cannot verify before approval. Stage-effects runners verify the original operation by its run and operation key. Uploads to a resolved Part use the retained content digest across versions, while the selected version remains in the evidence. A prior upload withheld because a datasheet appeared gives the operator a distinct issue from an uncertain upload. The new blocked-preparation requirement belongs under ADDED for archive.

PR-F round 15 follow-up: each published preparation seals the selected lots' final Match validations and their ordered target-read evidence. Retained reads and first approval verify that evidence, including a deliberate zero-read validation. Older preparations can still show their historical plan. A first approval that needs Match validation requires a new preparation if the old one predates the receipt seal.

PR-F round 16 follow-up: two selected lots can reuse the same earlier PDF in one approval. The plan keeps both selections, and each stock operation verifies the original attachment once. Retrying a successful preparation also checks that the stored preview belongs to the retried command and batch.

PR-F round 17 follow-up: a lot's approved contribution takes precedence when Capture changes its chosen Part. Match holds the lot for the contribution decision before Images can restart. Other lots sharing the edited Part still settle independently.

On 2026-12-01 Mitch confirmed that an active lot group receives hold and departure notices while Match holds every lot. Drawer chat remains unread until a member becomes runnable, even when it predates an acknowledged notice. A parked group stays asleep. Control delivery and drawer chat have independent acknowledgement positions. Start fresh on a failed preclaim entry sends its exact job revision and a null attempt ID, and requeues the lot for sealing at claim.

PR-I1 round 9 follow-up: an unchanged Match recheck preserves a lot's cancellation and its unclaimed queue generation. A group member whose search held up its output receives a continuation when its decision clears, whichever settles first. Saved batch instructions and supervisor recovery deliver each instruction to each active lot's own inbox, including lots held by Match.

PR-I1 round 10 follow-up: an allocation refusal for a new stage preserves the decision and continuations for existing members. An unfinished member parked by Match can be cancelled even after its group's turn finishes. A requeued member inherits unread batch instructions in place and receives fresh copies of previously acknowledged instructions.

PR-I1 round 11 follow-up: replacing a claimed lot's input before its first turn uses its existing job slot even when the batch cannot add a sibling stage. If the synthetic driver receives a validation or capability refusal while publishing for a member, it rereads the lot's scope. A confirmed departure lets the peer continue. A genuine invalid publication or revoked session still fails the turn.

Mitch chose explicit lot IDs for ambiguous grouped media calls. A unique scope can still be inferred. Evidence fetches and image tools bind the operation to its chosen member and recheck that scope before delivering its result. The synthetic driver identifies the lot on each grouped media call.

Mitch confirmed that a peer on the same attempt may cite an already released shared photo without fetching it again, provided the photo is in the citing lot's scope. A fetch in progress remains bound to the member that requested it.

Start fresh and automatic retry carry the lot’s effective Match scope on its queue generation. A delayed group claim under the same Match decision, identity and binding preserves a narrowed Research mode. The regression covers a gaps-only replacement followed by a failed group and an automatic retry.

Mitch confirmed that a running Research or Images lot must have a current sealed identity when it publishes, even when its only cited photo is unchanged. Peers in the same group use their own sealed identities.

The PR-I1 integration with #316 preserves the operator’s selected Part when a fresh read changes its photo requirement. Queued Images work gets the new requirement and a cancelled lot stays cancelled. The Records regression that publishes a weak identifier claims the lot through the normal worker path and reads its member input. The lot-group migrations follow the merged preparation migrations at 0062–0064.

Mitch confirmed that Start fresh on the last active lot is accepted immediately. Its replacement waits unclaimed until the previous worker releases its slot. Other active lots can continue in their existing group.

Mitch confirmed that Start fresh must refuse a replacement when its provider or runner channel is unavailable. The existing lot membership and session remain intact until the configuration is repaired.

Start fresh follows the lot’s current membership even after it was cancelled out of a group. Its peers may continue in the old session. If the group has emptied, the new claim waits for that attempt’s retained slot. Grouped identity notices use each active member’s own input. Attempt history sorts by membership chronology while retaining each recorded attempt number.

Mitch chose one check at group claim for every queue path. Every unfinished lot from a failed worker waits while that worker still holds its slot, including after automatic recovery or a Match requeue. Completed output stays available.

### Fresh-batch scope review, round 1

Assigned the unfenced post-switch wake guard and restart regression to activation. Added the batch-wide pre-lead Start rule and mixed-batch and evidence-free scenarios to the stage-pipeline delta. Checked the two scenarios against the per-lot stable-identity rule and checked direct admission against the existing fence-only wake check.

### Task 19, Start before the first Examine lead

Start already followed the configured profile on a fresh batch, and Capture edits already published confirmed operator identifiers to Match. Starting an eligible operator lot overlooked an unassigned ready photo elsewhere in the batch. Both the recent-photo and past-quiet-period regressions returned 202 before the fix. Start now uses the Examine trigger's ready, present and unobserved original criteria under the batch and media locks. A refusal rolls back the transaction. The check only applies before the first lead in the stage pipeline.

The focused checks cover the first worker turn after refusal, a later lead preserving Match, repeated Start and sweep calls, and both orders of Match settlement and photo arrival. The 16-case CI profile passed locally. The review scope is the fresh-batch Start rule, shared evidence predicate, API role grants and existing Match decisions. A regression in any of these blocks merge.

### Task 19 review, round 1

The first generator ended at lead creation and automatic Match settlement. It could miss a real Examine publication resetting an operator decision. The revised generator interleaves Start, photo arrival, the worker's first turn publishing an identity, a search returning a real fixture Part candidate, and the operator answering new Part. It checks the operator lot's full Match record before and after each Examine event, the publication of a separate Examine identity, the Start result, and uniqueness of jobs. All 16 CI-profile orders passed. The impact check covered the session driver and tool server, fixture cleanup, candidate matching across generated batches, and the ordering of search, answer and publication.

### Task 19 review, round 2

The new sequence now owns the driver turn, tool server, temporary directory and fixture through a single cleanup stack. Early termination aborts and joins the turn before it can release the server or database. The impact pass checked the shared Match fixture registration and its other callers.

The deep workflow lists PostgreSQL harness files individually. Its matrix now includes the Match file so the fresh-batch generator runs its 160-case profile nightly and when the test kit changes. The normal database tier still runs its 16-case CI profile.

### Activation verification setup

Mitch approved disposable launcher-entry-point tests for the drain and switch phases. A separately configured development launch is also authorized if needed for the demo. Verification uses isolated app state, PostgreSQL fixtures and owned fake inventory.

The packaged effects command checks the phase and retained work before calling activation. The dev setup receives the same resolved profile, synthetic route and drain setting as its children. An earlier launcher cannot supply the switch-build marker on reload, so setup refuses before changing the effects configuration. A finished earlier VM session also needs a fence after direct admission so later chat and evidence cannot requeue it.

The standalone manual Apply process fixture now explicitly selects its earlier scripted processing profile. With the new API fallback the fixture otherwise entered stage-session Match during manual preparation. The direct API replacement test clears the profile override and exercises both synthetic routes.

Earlier test-switch fixtures could seal experimental `/7` manifests without a route. Those test batches and their dependent processing rows must be removed from a reused fixture database before running this build. Disposable qualification starts with fresh batches. Existing `/6` inputs remain unbound to a route.

The recovery-only launcher skips effects activation. Its worker must be able to check and release retained capacity before a switch is admitted. A disposable setup regression exercises recovery, refusal with queued work and successful activation. The packaged command also refuses an explicit earlier VM profile with the drain setting off.

### Activation review, round 1

A held local slot stopped ordinary development setup after the effects switch. The fixture reproduced the refusal with no earlier VM work. Dev migration now checks admission after recognizing current state and before binding or switching stock state. The slot survives ordinary setup for the worker to recover.

The packaged command also accepted a different operator from the same database while the target had queued earlier work. Activation now checks the named actor and all attempts for the runner's verified target before changing the deployment. The development path applies the same scope before binding its gate. Held capacity on a different target and actor is outside the switch.

The earlier verifier and stage writer share credentials. Their scheduler pools and the session worker need fourteen pooled connections plus room for SDK listeners and startup probes. Development raises lower role limits for both runners when publishing or loading switched state. The packaged process test keeps the stage writer running as the earlier runner verifies a settled stock effect. The impact pass covers fresh setup, restart, recovery, both command paths, alternate operators, unrelated targets and the concurrent runner configurations.

Activation CI found a Capture-only startup test still expecting the shipping build to reject a retained drain fence. The test now starts the current build on the fenced actor, then uses the earlier-build preload and checks that it refuses with its restricted Capture grants.

### Final open items and archive review, 2026-12-13

Mitch accepted the live evidence on #799, including the additional Codex house-number case. The earlier GE bag did not establish the grade. Claude's two failed Research attempts reported a provider protocol error. The evidence identifies no underlying application defect. The PR retains the assisted and unresolved cases.

The decoder recipe follow-up above shipped with #304. The retained-batch upgrade was dropped in #792. Match questions keep the five-candidate limit, with all-candidate pagination outside this delivery. The open findings recorded under the implementation rounds retain their issue links, including #553, #558, #579 and #588 through #591 for activity. The later fixes in #795, #796 and #797 addressed #735, #722 and #721 respectively.

Mitch confirmed BI-022 syncs first. BI-042 and BI-043 inherit the Apply scope and target protection rules. BI-043 also inherits the Records rule. When bi-040-save-agent-settings-together syncs Agent settings, it must retain web access for both VM profiles. The other active changes keep their pending deltas.

The pre-review impact check compared the modified blocks with the current specs, including the plural questions and backdrop dismissal from BI-019. It checked the Match drawer exception, quantity assumption and VM web switches against the live contracts. The move adds one directory level to the links back to project documents. The index and effects cutover note now link to this archive.
