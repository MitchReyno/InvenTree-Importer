# Session stage contracts

**Purpose** — Trace stage inputs and validate typed session results.

**Include** — Rules for sealed briefs, output references, image tools, grouped jobs and instruction delivery.

**Exclude** — Read [runtime authority](ARCHITECTURE.md) for supervisor recovery and [Processing](../processing/ARCHITECTURE.md) for input and job ownership.

## Stage briefs (`bench-intake-input/7`)

A session starts from a brief sealed into its input, so a successor sees what earlier stages and the operator established instead of redoing it.
The scripted profile (`synthetic-session/1`), `shared-vm-agent/4` and `native-agent/3` seal `/7` inputs. Scripted sessions run only on the host: a worker given a VM pairing with that profile refuses to start.

- **Starting a stage:** Start queues Research and Images only, and only what Match allows, in the modes its outcome sets and pinned to the identity Match searched (see the [Processing architecture](../processing/ARCHITECTURE.md#match-bench-intake-input7)).
- **Input** (`processing/session-input.ts`, `processing/sessions/session-attempts.service.ts`): the subject, its linked Part, the batch defaults, notes, observations and media, `tool_profile_version` `native-session-stage-tools/1`, the digest of the stage's instruction pack and the sealed brief.
  The packs are in the immutable `processing_stage_instructions` (migration `0039`); `synthetic-session/1` has minimal fixture packs.
  The claim checks the sealed tool profile and the stored pack against the sealed digest, and the system prompt is the profile's instructions followed by the pack.
- **Brief** (`processing/brief/brief.service.ts`): the batch with its instructions and web policy; the human facts, each marked `source: human` (the operator's guidance for this step from the input's sealed step instructions, first, then notes, answers with their steps, observation corrections with the reading before and after, author and time (an Examine session revising its own observation is kept the same way, marked `source: agent`), and lots the operator made or edited); the questions already asked about the subject, its Part or the batch whose fields overlap the stage's; the evidence the session may fetch with the regions earlier stages read; the Match state of the lot, or of every lot for Examine, and for both Examine and Research the stale amendments their identities lost, earlier identities' too (`dropped_amendment`, context only); and the stage's sections: Examine every observation with full readings, every lot and every Part, Research its pinned identity proposals as published, the lot's observations and the batch's catalogue vocabulary (`processing/vocabulary.ts`: its category, parameter template, category mapping and company observations in the current target context, each with the reference to cite), Images the lot's observations and other lots' items on the same pages to keep out of frame.
  Correcting an observation keeps the replaced reading in `capture_evidence_observation_correction`; an observation edited before that table shows its current reading with the earlier one not known.
  Why a lot is flagged to look at again is kept in `capture_lot_reexamine` and listed on its Examine lot entry.
- **Pages** (`processing/brief/brief-pages.service.ts`): a brief is packed into pages of about 32 KiB, an entry larger than that on a page of its own.
  The input keeps as many as fit the 240 KiB retained-input cap in its manifest and the rest in the immutable `processing_input_page`, each sealed by digest; at most 64 pages, beyond which sealing is refused as `processing_input_capacity`.
  The opening renders the brief within 48 KiB and names the tool and page token holding the rest.
- **Match state** (`processing/match-outcome.ts`): a Research or Images input also seals `match`, the Match outcome its lot was queued under (a clear verdict or a decision, by outcome revision) and the stage's mode (`identify`, `full` or `gaps` with the fields it fills for Research; `full` or `stock` for Images).
  Match queues the stages with the outcome it recorded; tests can still seal a mode through `queueJob`'s `match` option for a lot Match has never seen.
  The claim, a resume, Start and replacement check that Match still allows the stage under that outcome (`processing/match/gate.service.ts`), and otherwise the session waits, queued and without a slot.
  A session that has run gets a later outcome's mode as a `match` change in a `revision/2` item; acknowledging it while it is still current makes it the attempt's mode (`processing/match/modes.service.ts`), and the input's `identity_revision` is what the session's amendments build on (see the [Processing architecture](../processing/ARCHITECTURE.md#match-bench-intake-input7)).
- **Read tools** (`tools/brief-read.service.ts`): `read_lot` (Research and Images, their own lot only) and, for a lead, `read_batch` return one page at a time.
  With the sealed revision they page the brief the session started from; with neither `revision` nor `page_token` (`{ lot_id }` for `read_lot`, `{}` for `read_batch`) they return the current view, kept whole in `processing_brief_view` (the four most recently read per attempt, 2 MiB each) so a token continues the same view after an edit.
  A current view is read in one repeatable-read transaction and kept afterwards in its own, serialized per attempt. Each page says when the current brief differs, and `revision` is the brief's own, which a lead passes as `base_revision`; a token for a view no longer kept is refused as `brief_revision_unavailable`.

## Typed stage outputs (`bench-intake-input/7`)

A session publishes its stage's typed output, offered as `propose` with the `SessionStageProposeArgs` schema.

- **Kinds** (`contracts/src/processing.ts`): Examine publishes `examine-identity/2` (markings per observation, ranked candidates, maker, a visible NSN and match notes; relies on `identity`) and `examine-facts/1` (quantity, packaging, date code, condition and NOS signals; relies on `quantity`) per lot; Research `research-identity/1` (its identity amendment) and `research/1` (Part values with their sources); Images `images/1` (crop recipes on recipe `/2`, which has no marks).
  A field carries a confidence (high, medium or low) where `contracts/src/processing.ts` gives it `Confidence` or `valueEvidence`; the contract, not this guide, is the list. Other fields, such as markings, notes, match notes, conflict lists and a catalogue choice's alternative, have none. Every kind keeps `subject_id`, `summary`, `sources` and `relies_on`, which currentness, stable identities and removal read.
  Images publishes with its own tool, so `propose` takes the other four.
- **Checks** (`tools/stage-outputs.ts`): a kind the stage doesn't publish, or a field its mode (the one it last acknowledged, else sealed) doesn't allow (`research/1` in identify mode; in gaps mode, a Part value outside the fields Match named), is refused as `validation_failed` naming each field. Another kind's fields are refused by path first (`foreignFieldRefusal`).
  Check [citations](../processing/provenance.ts) through every value. A Research value can cite delivered evidence or a web page listed in its proposal’s top-level sources (`refuseUnlistedValuePages`).
  A Research value's `source_kind` must be one its own sources can be (`tools/source-kinds.ts`): a page or datasheet kind needs a web page or a file, and a label, packing slip or handwriting something other than a web page. Whose page it is stays the agent's word, which decides nothing.
  An Examine value can cite only what its proposal relies on. Treat web pages as agent reports, never verified or delivered evidence.
  Require an absolute HTTP or HTTPS URL with a host, no credentials and at most 2,048 characters ([URL contract](../../../contracts/src/processing.ts)). Enforce the sealed envelope limit even when each field fits. [Tool handlers](tools/handlers.service.ts) check delivery for every other source.
- **The estimate:** `propose_lot` refuses `estimated_quantity` and `quantity_basis`; a lead's `examine-facts/1` quantity becomes the agent-made, unedited lot's estimate as a capture revision attributed to the session (`recordLotEstimate`), which Review shows as an estimate to accept or replace.
  It is not written for a facts record already stale.
  Facts giving a quantity value are refused as `stale` when the lot's evidence differs from the latest current brief the session read, cited or not (`requireEstimateEvidenceRead`): its members at their revisions, the photos and observations read that no lot has yet, and the notes, answers and instructions that could be about any of them. What is known to be another lot's is left out.
  That brief is the attempt's latest kept view (`processing_brief_view`), or its sealed brief when it has read no other. Paging the sealed brief again after a current view does not change that; each such page names the newer revision. Both sides are projected as the brief is, so reading the brief again always clears the refusal.
- **Current reliance:** a proposal relying on a proposal already stale, or on an observation or lot observation set other than its current revision, is refused as `stale`; Examine's markings must name active observations of the lot, and a facts record may rely only on its own lot's observation set (`refuseExamineReliance`). Neither Examine's identity nor Research's amendment may rely on `quantity`. An identity may still rely on another lot's ([#1093](https://github.com/MitchReyno/InvenTree-Importer/issues/1093)).
- **Relied values** (`tools/relied-values.ts`): `research/1` names each of its lot's values it used in `relies_on.values`, by the reference in its brief's `values` entry. One that changed since is refused as `stale`. A brief whose evidence was removed has no such entry, so the output leaves its values out. Relying on `quantity` without naming a value, citing the facts record, another lot's value and values on any other kind are refused as correctable. See [what a changed value does](../processing/ARCHITECTURE.md#selective-rework).
- **A republished identity** (`processing/stable-identity.service.ts`): when Examine republishes a lot's identity after its Research or Images has run, what that session published, and the lot's earlier identities, are stale (`source_superseded`), its lineage gets a `revision/2` saying so, and Match queues the stage again from the new identity once its search settles.
  While an operator's correction stands, the lot is still what they said, so work resting on nothing of Examine's goes on, as when the lot is checked again.
- **Release before citation** (`tools/photo-release.service.ts`): a citation of a photo, and a figure of its page, needs a `photo_release` outbox item (migration `0046`) naming one of the current attempt's `photo_view`s.
  The component that hands the image to the provider records it after the handover: the synthetic driver once it has inspected a result carrying the image, the coordinator once the guest acknowledges it, and the tool server itself for a host session (`tools/host-releases.ts`).
  On the host that moment is the HTTP response's `finish`: every byte was handed to the kernel for the CLI's loopback connection, the same standard as the guest's acknowledgement after writing. A client gone before `finish` gets no release.
  The session's next request waits at most `RELEASE_HOLD_MS` for the releases then under way. Only the stored release decides a citation.
  A fetch returns its view's `view_seq` for that. A release survives a worker restart; a withheld reply, or a view of an earlier attempt, can't be cited until the photo is fetched again.
  The history leaves releases out.
- **Questions asked once** (`tools/question-dedupe.service.ts`): a publishing ask returns the newest open or answered question of the batch about the same subject with an overlapping field, with its answer, and stores nothing, unless it names evidence (`new_evidence`) or a conflict that question didn't.
  An ask naming the open question it `replaces`, which must be open on the asking attempt, is stored without the check. A preview skips the check.
  What an ask named is kept in `processing_question_basis`, beside its sealed question, for the next ask to compare.
  With `blocks_approval`, the lot isn't approved while the question is open. A repeat with it marks the open question it matched.
- **Flags** (`tools/flag-tool.service.ts`, every session): a suggestion or a problem about a lot the session works on. `read_lot` and the lead's `read_batch` list the lineage's open ones in `open_flags`, on the first page, so a later session can withdraw them. Each pack's "Telling the operator" says when to flag, ask or withdraw. See [what a session can hold approval on](../processing/ARCHITECTURE.md#what-a-session-can-hold-approval-on).
- **Revisions** (`processing/currentness.service.ts`): every revision a session gets is `bench-intake-revision/2`: its fields and reason, each change with its value before and after (a field, a reading, an observation joining or leaving a lot, removed evidence, a proposal published or gone stale, a Match outcome; a revision too long for the inbox's bound names what changed without the values, `values_in_brief`, with the answer it came from, which later briefs still hold; one with more changes than an item holds arrives in ordered `part`s), who made it (the operator, a session or Match) and the brief revision it shows at.
  An operator's reading correction stales the proposals relying on the observation and what was built on them, and tells the batch's lead, which it wakes, the lot's sessions, the sessions pinned to them and those proposals' sessions, each in one revision. A corrected count or same-item mark leaves Examine's identity and Research's amendments current, stales the other proposals relying on the observation (a `research/1` with a match note included), and tells only the lead and the sessions whose work it staled.
- **Notices that settle** (`wakingInboxItem`, `tools/inbox.repository.ts`): items keyed `override:` or `value:` wake an idle session only once the newest is a minute old or the oldest five minutes old (`tools/notice-periods.ts`), so a run of edits wakes it once. Items keyed `context:` never wake one: the lead's item about a dropped amendment waits for its next turn. Only decisions to wake read this. Counts and deliveries take every item, so a running turn gets them at once.

## Image tools (`bench-intake-input/7`)

The image tools run the media decoder's operations on a page preview of a photo the session may fetch, and return one image for the agent to look at.
They grant no citation and record nothing. Each stage gets its own, as "Stage tool sets" lists them: Examine `inspect_region` and `match_logo`; Research `match_logo`; Images `inspect_region`, `preview_images` and `propose_images` (`tools/server.ts` registers them, the handlers check again).

- **Operations** (`tools/image-tools.service.ts`): `inspect_region` is the decoder's `media-grid/1`, `match_logo` its `media-logo-match/1` and `preview_images` its `media-preview/1`, run in the pinned decoder image (`INTAKE_MEDIA_DECODER_IMAGE`), never launched by the worker itself: through the deployment's dispatcher when `INTAKE_MEDIA_DISPATCH_SOCKET` is set, or, when `pnpm dev` selects it (`INTAKE_MEDIA_LOCAL_DECODER_OWNER=shared`), with a slot from the host's shared local decoder owner, which the local media worker's decodes also use (`configuredImageOperations`).
  A worker without the image, or with neither, refuses them as `tool_unavailable`; a dispatcher busy for 20 s (`IMAGE_TOOL_BUSY_WAIT_MS`) is `capacity_reached`, try again.
- **Checks:** the authority and the request are checked in one transaction, and the decoder runs after it. A page must be of a version the session may be given (pinned or sent as a notice), present, and decoded; regions and boxes lie within the page preview.
  A recipe `/2` must name an original of the session's lot with that original's digest and the page preview's size, and fit its page once straightened (`viewLayout(recipe, 'full')`); a preview takes at most four pages.
- **Images:** the decoder's PNG is bounded as `fetch_evidence` bounds an image, counted in the run's image budget (`SESSION_IMAGE_BUDGET_BYTES`) for inline delivery, and described in the result's `images` with its digest and scale.
  File delivery does not count those bytes. A spent inline budget is `capacity_reached` with no image.
- **`propose_images`:** an Images session publishes `images/1` through the same checks as `propose` (lot, delivered and released citations, current reliance, removed sources), and only recipes on its lot's originals.
  Each crop is kept in `processing_proposal_image` (migration `0048`) and queued as an unmarked view render of its recipe `/2` in `processing_figure_render`, which the media worker renders with `render_view` and the light step, as derivation does.
  The Images step reads them (`processing/images-review.service.ts`).
- **VM relay** (`shared-vm/evidence/evidence-request.ts`, `evidence/stage-evidence.ts`): their replies get the evidence frame limit (12 MiB, or none with `INTAKE_VM_EVIDENCE_IMAGE=original`; see `frames.ts`) and are staged for the guest as files or inline (`stageToolImage`), each image matching its `images` entry; a reply with a `source` or a release id is refused, so nothing is released.
  Under `/4` the coordinator carries them end to end; deployment's `host-runner-media.compose.yaml` gives it the dispatcher's socket.
- **Synthetic driver:** an Images session fetches its lot's first photo, previews it as one whole-page stock image and proposes it.

## The stage profile `shared-vm-agent/4`

`shared-vm-agent/4` seals `/7` and runs in the VM.

- **Instructions** (migration `0044`): the profile row holds the base instructions shared by every stage (authority, never invent, precedence of human facts, questions and the ask picture guidance, working rules).
  Each stage's pack in `processing_stage_instructions` follows it in the system prompt. `processing/sessions/session-policy.ts` and `processing/stage-policy.service.ts` hold their digests, which the input seals and the claim checks.
- **Opening:** the packs carry the lead's instructions, the ask guidance and the catalogue guidance, so an opening leaves those out, and the generic line naming `propose` as the publishing tool, keeping the brief, status-line, inbox and description-style lines, and the per-session web lines.
- **Guides** (`processing_stage_guide`, immutable): named sections per profile and stage, in order. `read_guide` (`tools/stage-reads.service.ts`, every session) lists a stage's sections with no argument and returns one by name.
  It checks each section's stored digest and the whole guide against the digest its profile records (`stageGuides` in `processing/stage-policy.service.ts`), so a section added later fails the call instead of being served; a section of another stage's guide is a correctable refusal.
  `synthetic-session/1` has one fixture section per stage.
- **Vocabulary:** `read_vocabulary` (Research only) returns the batch's catalogue vocabulary as it stands, optionally of one kind (`kind`) and with labels containing `search` regardless of case, 50 entries to a page with a `next_page_token` that continues only the same kind and search, and is refused as `stale` once the matching records change.
  Categories, parameter templates and companies are also searched in InvenTree, and the templates linked to a category are listed from it. The session worker has no target reader, so it writes a request to `agent_catalogue_lookup` and waits up to 15 seconds, with no transaction open, for the web process to answer it (`agents/catalogue-lookup/`).
  The first page of a search with one of those kinds returns InvenTree's matches in `inventree`, at most 25, each with its reference when the batch holds it as InvenTree has it now. When InvenTree answers, a record changed since has no reference, and the batch's own list leaves out what InvenTree didn't list. `kind` and `pk`, sent alone, read one from InvenTree and save it if the batch lacks it or it has changed, unless it is a category that holds only subcategories or a template no Part can use. When InvenTree can't be searched the answer says so and the session carries on.
  InvenTree needs every word of a search, so a company is also searched for without trade and legal endings such as "Corporation". Matches for the whole search come first, then others whose name agrees with it, then the rest. A company that isn't set up as a manufacturer is marked. A `total` above the number of results means the list is partial. The app never picks between them.
  `kind: category_parameter` with `category`, sent alone, lists up to 100 links, each with its template's name, units and, when a Part can use it, the references the batch holds. A link to a category above is marked `inherited` and gives only its template's reference, since a parameter's mapping must be to the Part's own category. A link and its template are read and saved together. A category with more links, or one InvenTree can't list, counts as not searched.
  An attempt may make 60 lookups of all kinds together, and Research stops adding records at 80 of the batch's 100 observations, and templates and links at 60, so that a later lot has room for its category and maker. A category read as holding only subcategories is not vocabulary, since a Part can't go in it.
  Publishing a new category stores what the attempt's own searches established about its name (`processing_proposal.category_check`), which Review and the session's history show when it is unchecked or taken.
- **On the VM:** `/4` runs on the paired VM: the predicate `vmAgentProfile` in `processing/sessions/session-policy.ts` admits it to the bridge, coordinator, guest and tool worker, the web gates and protected origins.
  A photo fetch is released once the guest acknowledges it (the coordinator holds the next tool request for at most `RELEASE_HOLD_MS`); the send re-checks Match holds under a share lock on the lots' Match rows; and the guest reports every item the provider accepted, so a lot group acknowledges each lot through its accepted prefix.
- **Image tools:** the deployment's dispatcher (`host-runner-media.compose.yaml`) or, locally, the host's shared decoder owner, so one slot limit covers the tools and photo decodes.

## The host stage profile `native-agent/3`

`native-agent/3` runs the same stages, tools and groups with the host CLI (`hostAgentProfile` in `processing/sessions/session-policy.ts`).

- **No web:** the session has no web search, page tools or downloads. `propose` refuses a `web_page` source anywhere, and a datasheet URL, as `web_source_unavailable`; a datasheet is a PDF of the batch. The issues of a malformed `propose` offer neither, and answer a malformed datasheet URL with leaving it out (`validated`'s `unavailable`). A URL written as words in a note is not checked.
- **The opening** goes to the CLI through the runner's `sendGate`, once the CLI is admitted, so a change in Review meanwhile puts the turn back unsent.
- **Texts** (migrations `0086`, `0090`, `0096` and `0103`): its own base instructions, packs and guide rows, which are `/4`'s without the web, download and guest workspace lines. `tests/fixtures/host-stage-texts.ts` lists every difference, and a parity test applies it.
  A migration that changes `/4`'s texts adds the matching host rows.

## Lot groups (`bench-intake-input/7`)

During an active turn a group may acknowledge a hold or departure notice while earlier drawer chat stays unread. Both delivery paths record controls through `processing_group_control_cursor`. A parked group still needs a runnable member to wake.

A Research or Images session serves a lot group. Its session runs on the group's lineage; each lot's inbox items stay on the lot's own job lineage, so the per-job cursor is the per-lot cursor and a released lot's pending items move with it (Mitch's decision, 2026-11-30), except chat that names a session, which [stays with that session](tools/README.md).
The group's lineage carries only group items: `lot_left`, `match_hold` and chat sent to the session. Batch instructions reach the conversation once per lot.

- **Capability** (`tools/capability.service.ts`). A group's principal lists its active lots with their sealed inputs; a lot-scoped call (`read_lot`, `propose`, `ask`, `propose_images`, and evidence and image tools by the versions they name) acts as that lot (`principalForLot`), so every per-lot check reads the lot's own input, and a lot the group doesn't hold now is refused.
- **Turns** (`session/group/group-turn.service.ts`). The claim checks each lot: a retired one leaves cancelled, one whose pinned identity went stale before the first turn leaves released, one Match holds waits; the session runs while any lot is runnable and holds one slot.
  Delivery and `read_inbox` give the group's items first, then each runnable lot's in sequence, each naming its lot; `read_inbox` acknowledges by the `read_token` its previous read returned, as the group's own tool description says, and a turn's live steering acknowledges each lineage only through the prefix the provider accepted.
  Wake-up counts the group's items and its runnable lots' (`groupPendingInbox`); an item for a lot routes to the session holding it (`queueSessionResume`).

## The Agents read

`GET /api/v1/agent-sessions` (`session/sessions.service.ts`) lists one row per session, which is a Processing job: its newest session attempt, with its earlier attempts folded under it (newest first, at most 20, each with its end and failure) and their count.
Rows page 50 at a time, ordered by that attempt's queue time, with an opaque cursor. One repeatable-read, read-only transaction gives the page, the counts and the summaries.

- **Filters** apply in SQL before paging, to the row attempt's state: Needs attention is failed, interrupted (which includes a session that can't resume), waiting for sign-in or waiting for an answer; Working is running; Waiting is waiting for an answer; Queued is queued or waiting for capacity; Done today is an ended attempt whose latest transition, which is into its current state, falls within the browser's day bounds (`day_start`, `day_end`), never `finished_at`.
  Every filter except All leaves archived batches out.
- **Counts** give every chip's count across the scope by the same rules; Done today only with day bounds. **Totals** ignore the filter, the page and archiving: attempts holding a slot (a cancelled attempt still holding one counts only here), and queued and waiting sessions.
- **Batches** summarise every batch in scope, newest activity first and at most 1,000, with its session count, how many match the filter and its first start, the earliest transition into running of any attempt with a session record (`accounted`).
  An optional `batch_id` narrows rows, counts, totals and summaries to one batch, which Processing's session list reads under All.
- **Lot groups.** Each lot job's newest session is its current attempt while that is a session, or else the newest session it took part in; that is the session its page opens (`served`), by the same rule as the session history.
  The slot total counts every attempt that holds a slot, and the batch's first start reads every attempt. Each newest session is one row, keyed among the lots whose newest it is: first by one still active in it that Match doesn't hold, then by one still active, then by its anchor, then by the first to join. So each job keys at most one row and the row's job opens that session.
  A session that is no lot's newest folds under the row of its anchor lot's newest session, as a one-lot retry does, naming that anchor lot (`job_id`), whose session page opens the row's session and lists it.
  A folded session still holding a slot says so (`occupies_slot`) and is carried beyond the 20 a row folds. A group can't hold a slot unseen: a lot isn't claimed again while an earlier session of it holds one, so the group stays its waiting lots' newest session.
  Rows page by queue time and attempt, so a row whose job changes between reads keeps its place; a row that reappears above an issued cursor shows on the next first-page read.
  A group is one row and holds one slot in the totals. The row's `lots` list the group's memberships (`session/session-lots.service.ts`), the anchor lot first and then in the order they joined, lots that joined together by job: each lot's own job state, its membership (active, or how it left) and whether Match holds it, with its label under `include_display`.
  The history metadata gives each group attempt the same `lots`. Each session job in the batch's Processing read carries `earlier_sessions`, the sessions before its current attempt that its page lists, counted by the same rule (`processing/read.service.ts`), so a step card's fold matches its page; a group numbers its attempts on its anchor lot, so `attempt_number` can't.
- **Start fresh eligibility** comes from `processing/start-fresh-eligibility.service.ts` on each row, on the history metadata and on each session job of the batch's Processing read.

## Pausing a batch's sessions

`pause.service.ts` keeps a paused batch as a row in `agent_batch_pause` (migration `0029`), set and cleared by `PUT /api/v1/batches/:id/agents/pause` and, for every live batch of the account at once, `PUT /api/v1/agents/pause`.
Both lock the batch row exclusively, which orders them against a turn's claim: the claim holds that row shared, then finds the pause and leaves the session queued.
While paused, a queued session claims no slot and holds no place in the slot queue, and the wake sweep neither resumes a waiting or finished session with unread inbox items nor wakes a queued one.
A turn already running finishes its turn. Nothing is cancelled: queued sessions, answers and chat stay as they are, a worker restart reads the same row, and after Resume the next wake delivers what waited.
The session list marks each session of a paused batch and lists the account's paused batches.

## Batch instructions reach the sessions

`instructions.service.ts` serves `POST /api/v1/batches/:id/agents/instructions`, which Processing calls after an instruction is saved, so a failed delivery never undoes the save and can be retried; the instructions route also tries it once after each save, best effort, so Capture's autosaved instructions reach the agents too.
It appends each of the batch's current instructions (the whole batch's and each evidence group's latest version) to the inbox of every job's current session that is not over, as an `instruction` item keyed by the instruction's id, so delivering again adds nothing.
A session created later gets the same items in the transaction that creates its job (`instructNewSession`, called when a job is started or restarted, when the Examine trigger creates the lead job and when a session is replaced), so instructions saved before Examine starts, or before a successor session, still reach it.
A restarted or replaced attempt keeps the lineage's read cursor but starts a new conversation, so its copies are keyed by the attempt as well and arrive unread.
The item is a system relay with no actor, because the runner and writer roles that start sessions cannot write `actor_id`; migration `0030` adds the kind and a trigger that refuses any instruction item whose id, text and group do not match a saved instruction of the job's batch.
The session supervisor also relays any live session's missing latest instructions on every pass (`deliverMissingInstructions`), so an instruction saved while delivery failed still arrives; it share-locks the batches in id order before reading their latest instructions, so a save in progress is waited for and Pause all, which locks in the same order, cannot deadlock with it.
A running session reads it as it works and a queued one when it starts; a waiting, finished or interrupted one has an unread item, so the wake sweep resumes it to apply it.

A session gets only the batch's and live groups' instructions, as its brief lists them: the relay skips a retired (ungrouped) group's instructions, and ungrouping withdraws any such item not yet given to a session (an item returned by `read_inbox` or handed to the provider is recorded in `agent_session_inbox_release`, as chat that names a session is, and stays).
A withdrawn item stays in the inbox, recorded in `agent_session_inbox_withdrawal` (migration `0039`), and every reader of pending items skips it, so it is never delivered and wakes nothing.

## Correctable tool results and citation references

Tool contract failures retain validation_failed and include bounded copied Ajv issues with schema-owned JSON Pointer paths, stable rules and reasons that name only schema-owned fields, types and values.
A call checks its arguments with `conforms` inside its transaction and lists the issues only when it answers the refusal, after the transaction has ended, because a contract's first listing compiles another validator. Issues answer only for the output kind and source kind the call itself names ([contracts](../../../contracts/README.md)); submitted values and unknown field names are excluded.
Existing contracts validate callers retain their error behavior. Validation refusals publish no result and permit a corrected call under the same authority checks.

Successful fetch_evidence byte delivery includes the complete media-version source reference accepted by proposal validation.
Its digest identifies the retained original version; the delivered image has its own digest in `delivered`, which the guest checks before staging it.
Metadata-only responses, exhausted budgets and failed/revoked reads carry no source or delivery grant. A session keeps its released views across a restart (see typed stage outputs).
Knowing a digest does not grant access.
