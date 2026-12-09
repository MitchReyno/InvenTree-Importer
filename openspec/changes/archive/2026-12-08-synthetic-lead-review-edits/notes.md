# Implementation notes

Merged in #334 and archived. PR-A re-plans the synthetic lead after a `stale` `propose_lot` and makes its identities cite only active lot members.

## Changes to the plan

- **2026-12-06T09:40+11:00, task 2 (PR-A):** The design recorded a suggested placement on each observation (`suggestedFor`). Intersecting each lot's unpublished observations with the members of the fresh read already covers a full or partial suggestion, so no checkpoint field was added. The design and tasks were updated to match.

## Unexpected challenges

- **2026-12-06T09:40+11:00, task 2:** The fast tests' scripted batch reads listed lots without members, so once identities cited only members, ten existing tests stopped publishing. The scripted server now reports as members the observations its accepting `propose_lot` replies placed, unless a scripted read lists members of its own.

## Decisions made during implementation

- **2026-12-06T10:30+11:00, review round 1:** Publication now checks, in order:
  - a lot missing from the read, which still fails a lot formed this turn;
  - a retired lot;
  - observations eligible to cite;
  - the set version, required only when something is cited.

  Under `/7`, the lead cites an observation only at the revision it recorded, from the brief's observation entries. It does not attach a newer revision to its old reading. A `/6` `propose_lot` retry leaves out the estimate when the fresh read shows the counted observation operator-edited. The design wrongly said a stale group's notices "come again": a failed session is not woken by its inbox (`WOKEN` in `intake-server/src/agents/instructions.ts`), so a replacement attempt plans the group again. The fast tests' scripted server now tracks members per lot and reports each recorded observation's revision.

- **2026-12-06T11:05+11:00, review round 2:** Checking the count only after a `stale` reply missed a replacement attempt whose opening read already showed the operator's edit; the opening read is now checked too. `/6` publication now also leaves out operator-edited observations, so a pending estimate is not published from a count Review corrected. The test stub passes `exact` pages through as scripted, for multi-page and expired-view cases.

- **2026-12-06T11:40+11:00, review round 3:** Checking the count against the opening read still missed a correction made before a later recording moved `base_revision` past it, so a `/6` lot proposed with a count is now planned from a read just before the call. A `stale` reply to a carried lot's publication was treated as final and dropped the lot; it now keeps the lot pending, as `tool_failed` does. The paging test now orders observations before lots, as the server does.

- **2026-12-06T12:20+11:00, review round 4:** A counted observation missing from the read, because its photo was removed, was treated as unedited; a `/6` count now needs the observation listed and unedited. The checkpoint comments now say that `published` means settled and that a failed turn's notices wait for a replacement attempt. The carried-stale test now moves the lot's set before the replacement attempt and checks the citations it publishes. Two server-side gaps found in this round are open items, outside this change's lead-only scope.

- **2026-12-06T12:55+11:00, review round 5:** The lead sent `propose_lot` observations that its own read showed removed. Each call now sends only observations the latest read lists or that the lead recorded since, and skips the call when none remain. A carried lot whose publication is refused with `media_evidence_removed` is kept pending like a `stale` one, so a replacement attempt cites the surviving members. The design now says which rows `base_revision` protects.

- **2026-12-06T13:35+11:00, review round 6:**
  - **Removal and Undo:** an observation on a removed photo is no longer marked unformed, so it rejoins a lot after Undo without being recorded again.
  - **Edited notes:** each reading keeps the note text it was read from, and is not cited under a sealed note that has changed since.
  - **`/6` identity reuse:** a published identity is reused only for the same set version and the same cited observations.

- **2026-12-06T14:15+11:00, review round 7:**
  - **Note sources:** an identity relies on the sealed note of every photo it cites, instead of the first match or the batch note.
  - **`/6` counts:** a count is taken only from a reading whose note still holds.
  - **Note comparison:** notes are compared trimmed, as `fetch_evidence` trims them.
  - **Compatibility:** the treatment of checkpoints from the previous release is documented and tested.
  - **Remove then Undo:** this can make a stale `/6` identity look reusable. It shares its cause with the `/6` stale-identity open item, because the server never reports the staleness to the writer, so it is recorded there.

- **2026-12-06T15:05+11:00, review round 8:**
  - **`/6` identity reuse:** the reuse key now includes the note sources as well as the cited observations.
  - **`/6` counts:** before a count goes to `propose_lot`, the lead fetches the counted photo's note again and gives no count if the note has changed.
  - **Removal before recording:** a `media_evidence_removed` refusal when fetching a photo or recording an item now leaves it for Undo instead of settling it.
  - **Test provenance:** the multi-note test now asserts exact note IDs and digests in both citation arrays.
  - **Test fixture:** the fixture now keeps a sealed note's ID stable while its text is unchanged, as the server does.

- **2026-12-06T15:50+11:00, review round 9:**
  - **Removed photos:** a removal refusal now keeps all of the photo's observations out of lots for the rest of the turn.
  - **`/6` publication:** it now checks live note text, carrying a mismatch found before `propose_lot`, so the old count is not published as a separate estimate.
  - **Notes and missing lots:** with no sealed note, a lot formed this turn that the batch lacks still fails the turn. The fixture can now seal a photo with no note.

- **2026-12-06T16:40+11:00, review rounds 10 and 11:** the user asked for up to five more rounds after round 10.
  - **Failed lookups:** the `/6` note check now keeps a failed lookup apart from a changed note, and a failed lookup at publication keeps the lot pending.
  - **Removal during the check:** a removal it reports takes the photo out of the group before `propose_lot`.
  - **Re-checking:** only a confirmed change is remembered, so a passing check runs again before each write.
  - **Unannotated photos:** label-only photos are checked against their label.
  - **Checkpoint comment:** it now describes the full `/6` identity key.
- **2026-12-06T17:35+11:00, review round 11:**
  - **`/6` estimate:** it is sent only after the cited notes are checked again, and a change republishes the lot from the readings that still hold.
  - **`/7` without a sealed note:** a reading from a photo with no sealed note gets the live note check.
  - **Fallback note:** it is the first sealed note whose photo is still there.
  - **`outcome_uncertain`:** this counts as a note that could not be read.
  - **Tests:** the two live-note tests now also assert that no identity is sent and nothing stays pending.
  - **Fixture:** the fallback test pins its photo ids, because the manifest orders photos by id.
- **2026-12-06T18:20+11:00, review round 12:** an `outcome_uncertain` first fetch is now retried like `tool_failed`. A fallback note must still have its sealed text, not just a present photo; candidates are tried in manifest order and checked again before a `/6` estimate. The design's fallback wording now matches the code.
- **2026-12-06T19:10+11:00, review round 13:**
  - **Fallback:** it is checked for each lot as it publishes.
  - **`/7` brief notes:** the brief's note entries leave out readings whose sealed note has been replaced.
  - **`/6` estimate:** the batch is read again before it, so an observation edited after the identity republishes the lot.
  - **Fixture:** `/6` test scripts gained that read; a stub heuristic that served it automatically was tried and dropped, because it misread a turn's opening read. The pre-call read test now pins photo order and uses a distinct revision.
- **2026-12-06T19:55+11:00, review round 14:**
  - **Blank notes:** blank sealed notes are now ignored.
  - **`/7` note checks:** both direct and fallback sources require the brief to list the sealed note with the same id and digest; a missing entry means it was cleared.
  - **Fixture:** the stub now lists each photo's current note as stored and serves it trimmed, as the server does.
- **2026-12-06T20:40+11:00, review round 15:** this was the last round the user allowed. The test for an expired brief view now lists a valid note on the fresh page, so it fails only if the expired view's revisions are kept; a mutation check confirms this. On the user's decision, the two important findings move to a follow-up PR and are listed below.

## Open items

- **`/6` stale identities:** the `/6` `propose` tool replies `ok` to an identity whose lot set moved between the lead's read and the publication. `intake-server/src/processing/stable-identity.ts` marks it stale and starts no successors, but the reply only gives the id, so a writer cannot tell and records it as published. The server should refuse such a `/6` proposal as `stale` before keeping it, as `/7` does. This affects real `/6` agents as well. Because of the same gap, removing a cited photo and then undoing the removal restores the cited observations and set version without clearing the stale marker, so a pending `/6` estimate can be published against a stale identity.
- **Estimates from removed photos:** `proposeLot` writes a new lot's estimate before deciding membership, and still locks observations on a removed photo. A photo removed after the lead's read can therefore supply a count, and so can a note corrected after the lead's last check of it. The server should refuse removed observations at its write boundary, and check the note an estimate was read from.
- **Intermittent hang in `agent-child.test.ts`:** the fast suite twice stalled on this file, which this change does not touch. Run alone, its test "a memory kill is read from the CLI's own exit, after the frames it completed" (from #322) hung once in three runs, past a 120-second test timeout, and the other two runs passed. It needs its own investigation.
- **Undo before the first identity (follow-up PR):** if Review removes a lot's only photo after `propose_lot` but before publication, the lead settles the lot and marks its readings published, although no identity was sent. Undo restores the membership, but the photo is already examined, so the lot is never published. Readings hidden by removal should be tracked apart from suggested or moved ones, and requeued on restore without recording them again.
- **`/7` readings from unsealed notes (follow-up PR):** a reading from a photo delivered after the input was sealed is checked against its live note, but the identity cites only sealed notes. A later edit to that note does not make the identity stale. Such readings should stay pending until their note can be cited, or the delivery contract should let the lead cite that note.
- Operation IDs for agent write tools remain open in `openspec/changes/archive/2026-12-06-harden-validation-follow-ups/notes.md`. They are outside this change's scope.

## Archive

2026-12-08T13:18+1100 — Archived; the change has no delta specs. The three delivery checkboxes are now checked from #334: it was opened against `interactive-app` with no reviewers, its CI passed on the head `85b7c9c8`, and it merged as `4c0ca4e3`. Of the two follow-up PR items, `synthetic-lead-removal-and-notes` fixed Undo before the first identity. For readings from unsealed notes it made such readings settle uncited for the operator; letting a session cite a note delivered after sealing stays open as KI-004. The other open items are KI-001 (`/6` stale identities), KI-002 (estimates from removed photos), KI-003 (operation IDs) and KI-005 (the `agent-child.test.ts` hang).
