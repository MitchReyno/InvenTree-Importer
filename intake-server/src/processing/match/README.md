# Matching a lot

**Purpose** — Maintain the decision between new stock, reuse and further research for a single lot.

**Include** — Search generations, operator answers, outcome binding and validation under the Match lock.

**Exclude** — Read [Processing](../ARCHITECTURE.md) for job ownership and [approval](../../../ARCHITECTURE.md#exact-manual-approval-and-dispatch) for execution gates.

## Request and settle

Commit the next per-lot generation with its identity and keys before doing any network work. A stable Examine identity, operator identifiers, binding drift or Check again can request a search.
The API sweep resumes unsettled requests after restart. It listens for committed events and polls as fallback. See [scheduling](sweep-schedule.ts) and [drift suppression](drift-memory.ts) for retry timing.

Check original contributions locally. Only a [live claim](../../execution/claims.md) counts as approved, so a lot is searched again once its round is over without adding it. With strong keys, compare other batches and read inventory outside the transaction. A failed read makes the search unavailable. See [keys](keys.ts) for normalisation. An MPN alone is weak. A batch code can narrow stock but cannot establish identity.

Only the latest generation settles, under Capture, media and Match locks, together with the question or outcome and queued stages. Preserve equivalent outcome revisions.
A result keeps every manufacturer Part each found or chosen Part lists (`part_identities`), for the notices of a decision for that Part. The lot may be any of them, so an agent's MPN or maker that one lists stands, and only a value they all share replaces another.
Distinguish prior contributions, exact candidates and lost targets. A weak Examine identity can require Research before Images. An operator lot without a strong key requires clarification. See [outcome rules](outcome.ts).

## Preserve the decision

- **Questions and decisions** (`questions.ts`, `answers.service.ts`). App-owned questions in `processing_match_question`, one step on the stepped form, pinned to the search generation they were asked from; an answer is refused while a newer search is pending or after the question was replaced.
  Add stock and fill what's missing relink only the deciding lot to the batch's Part subject for the InvenTree Part (made, with its retained Part observation, when Capture has none); new Part moves a lot off an existing Part onto a draft of its own.
  Decisions set the outcome's modes: new Part runs both in full, add stock skips Research and runs Images for stock photos (and the Part image when the Part has none), fill what's missing runs Research in gaps mode for a missing datasheet or key parameters, and already imported skips both.
  Something else, or keeping a contribution hit held, records no decision and holds the lot until Check again asks again.
  Decide again (`match.service.ts`) asks afresh from the latest settled search.
- **Capture binding** (`processing_match_binding`, migration 0050). What Match's state depends on in Capture: the lot's Part subject, the InvenTree Part it selects and, for an operator-added lot, a digest of its draft's name, MPN and maker, SKU and supplier.
  Each search request and each binding decision records it on the Match row, and every attempt seals it in its `match` input.
  The sweep first requests a search for each lot whose binding has drifted from its Match row, whatever changed Capture, or whose identity has a stale amendment; a settled search requeues stages whose work was sealed under another binding.
  An Examine lot on its own proposed Part, confirmed by `start_part` with identifiers its merged identity already had (`processing_match_own_part`, migration 0054, recorded by the capture hook), is bound as a lot with no Part while the draft keeps those identifiers, so confirming it searches and requeues nothing; other identifiers, another Part or another lot's draft is a different binding.
- **Outcome pinning** (`state.service.ts`, `gate.service.ts`, `held.repository.ts`, migration 0051). Each search request records a digest of its identity core's keys (`searchKeysOf`, match notes' keys left out), and each outcome the identity revision and key digest it was decided for.
  An outcome is in force only while both are the lot's; the claim, Start, replacement, answers and the queue scans otherwise wait for a fresh search, and settlement decides afresh rather than carrying an outcome from another identity.
  Identifier kinds map to keys by one rule (`aliasKey`); a house or distributor number is a SKU searched beside a strong key, never strong alone.
- **Identity and amendments** (`identity.service.ts`, `identity-work.service.ts`, migration 0051). A lot's identity is Examine's base (or the operator's identifiers) with Research's applied amendments and the full-mode proposals whose match notes add keys, each field keeping its source (`mergeIdentity`, the Match read's `merged`).
  `processing_match.identity_revision` advances when what the identity says changes (`identityContent`, its digest in `identity_content_digest`), never for new evidence or confidence, a repeat search or a match note.
  A search for an identity that says the same keeps the lot's notes. A new identity revision or Capture binding drops the match notes, so its search uses the core keys alone (`requestSearch`). An answer's own link to a Part drops none, and a note merges only under the revision and binding it was published under, so nothing checks a note again.
  Republishing only adds: a `research/1` whose keys the lot already has records nothing and searches nothing, and a key left out stays.
  An operator lot's identifiers come from Match's request for that identity revision with no amendment (`operatorKeysOf`), since Capture has none once the lot is on an existing Part.
  Stages, answers and validation wait while the base or an amendment is stale (`identityPartsCurrent`). A stale amendment then leaves the identity: the sweep, Check again and a standing correction search without it (`withoutStaleAmendments`), and `requestSearch` tells the lot's Research and the Examine lead (`stale-amendments.service.ts`). The lot's sessions are then told what to decide, finished or not. With the base stale too, they are told and Examine's next identity starts without it. A noted `research/1` that goes stale holds nothing: its keys stand until the notes are dropped.
  Research's `propose` records a `research-identity/1`, or a `research/1` whose notes carry a new key, as pending work on the runner connection under the lot's Match lock (`recordIdentityWork`), refusing another while one is pending or when someone else changed the identity since the session last knew it.
  Apply pending work under the agent writer in its own transaction. Discard superseded work. Re-search after a refinement. Suggest a new label for an edited lot instead of overwriting it.
  A conflicting or unresolved amendment opens a question on a new generation and invalidates any pending search. Keep it only while the amendment, identity, keys and Capture binding hold. Never replace confirmed operator identifiers.
  A note before the first identify amendment is ignored. Draft Part values are never written.
- **Modes by `match` item** (`modes.service.ts`, `queue.service.ts`). A session holding the lot, started or not, gets a new outcome's mode as a `revision/2` `match` change carrying the search generation, outcome and identity revision and the mode, instead of a new attempt; it applies when the session acknowledges it (`acknowledgeSessionInbox`) while all three are still the lot's and the binding continues (`processing_attempt_mode`), and is recorded as obsolete otherwise.
  The applied mode is the attempt's from then on (`effectiveMatch`): the gate, queue scans, `propose`'s mode checks, Start fresh and replacement read it.
  A settlement that acknowledged a mode the session hasn't worked in queues it once more. A Research or Images lot session publishes nothing while Match holds its lot.
- **Operator's choice of an existing Part** (`choice.service.ts`). Capture saves the operator's add-stock decision immediately and skips Research.
  The committed request reads that Part by PK before Images starts. Images requests stock photos and, when the Part lacks an image, a Part photo.
  Rebinding the lot supersedes the request. A later search that finds no candidates keeps the choice while Capture still selects the Part.
- **Validation before approval** (`validation.service.ts`). Pass 3 reads the lot's standing under its Match lock (`validationStanding`), reruns the search with the latest settled request's keys (`remoteCandidates`, shared with `matchSearch`, keeping every Part and stock item rather than a question's five) and the import reference lookup (`validationSearch`), and compares the result with the outcome (`validationFindings`); `pinnedValidationRefusal` is approval's check that the pinned state still holds.
  The operator's choice is validated without a search (`operator_choice`): one Part read by PK for whether it exists and has an image, and the import reference lookup.
  It never writes Match state. Preparation owns the journal and records (see the [server architecture](../../../ARCHITECTURE.md#exact-manual-approval-and-dispatch)).
- **Waits** (`gate.service.ts`, `held.repository.ts`). A lot's held stages are recorded on its Match row. The session claim and resume, Start, replacement and the Start-fresh check allow a lot stage only with no pending search, nothing held, Capture's binding the one Match recorded, and an outcome that runs the stage (`match_waiting` otherwise). A claim or resume also needs the work sealed under that outcome and binding; Start fresh takes the lot's outcome now (`restartMatch`), since a session can stop before reading the item that gave it. Full work also waits while the lot's MPN or manufacturer is held (`identityHoldsStages` in `processing/field-questions.service.ts`): its outcome, worked out from the field model and the settings as they are, holds stages. Identify-mode Research doesn't wait, since it is how such a lot is identified. Only a lot an Examine identity gave an undetermined value, or a Low one while Low values hold, has its model read. A read of many lots passes `readStageHolds`, which reads each batch once; anything that starts or resumes work checks afresh.
  Queue scans pass over the same attempts, so a held one takes no slot place. The read (`read.service.ts`, `GET /api/v1/batches/:id/match`) gives the Match step each lot's state, keys, candidates and outcome, and the questions, and Needs you lists open match questions.
