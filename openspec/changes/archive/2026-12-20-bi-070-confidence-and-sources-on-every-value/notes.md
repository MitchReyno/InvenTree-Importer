# Notes: confidence and sources on every value

## Decisions

### CS-2: the look of the display (2026-12-19)

Three options were drawn on the design canvas (Proposals page, board "Confidence and sources on every value"): A, two separate chips; B, one joined chip; C, a meter and a count. Mitch chose B and added the compact form.

- **The chip.** One chip in two halves. The left half is the confidence: a three-bar meter and the word High, Medium or Low (a gauge was considered and not chosen). The mark is green for High, yellow for Medium and red for Low, as on the board: `#1c8a40`, `#c9a000` and `#d0302a` in light mode, and `#4cc47a`, `#f0c93a` and `#f56a60` in dark mode. The mark's bars differ too, so the level does not rely on colour. The word takes the same hue, just dark enough to meet the 4.5:1 text rule on `bg`, `surface` and `surface-2`. In light mode the board's colours as text fall short, at 3.76:1 for green, 2.10:1 for yellow and 4.33:1 for red on `surface-2`. There the word is `#197b39`, `#836800` and `#cb2f29` (4.55:1, 4.54:1 and 4.50:1 on `surface-2`). In dark mode the board's colours already pass, at 5.09:1 or better, so the word matches the mark. Mitch approved these on 2026-12-19, after a side-by-side comparison. PR-C adds them as tokens, and the contrast check covers the word's tokens. The half keeps the chip's plain background; no level tints it. The right half is the sources: a 12px stacked-pages icon and the number of sources, such as "2 sources", whenever there are sources and no conflict, "No sources" with a `!` glyph in the warning colour, or "2 values conflict" with a `×` glyph in the error colour. The conflict's number counts the different values, the shown one included, as in the compact form. A warning's glyph takes the icon's place. A warning fills only the sources half, so a filled half always means a sources warning.
- **The compact form**, for tables and other tight rows. The confidence half is unchanged. The sources half is the stacked-pages icon and the number ("📄 2"). A warning's glyph takes the icon's place: `! 0` for no sources, and `×` with the number of different values for a conflict, the shown one included. The tooltip gives the words.
- **Operator values** keep the "You" chip and show no confidence.
- **Source kinds** are listed in the popover, not beside the count on the chip. This replaces the earlier wording "kinds shown beside the count" of 2026-12-18.
- **The popover** is the same for both forms: the field and value, the confidence with the agent's one-line reason, then the sources by kind, or the no-sources warning, or the conflict warning followed by each different value once, with every step that gave it and their sources (changed 2026-12-19 with option A below; the board shows it). "Open evidence" and "Edit value" stay.

Departures from the plan as first written, now folded into [design D9](design.md#d9-the-display-extends-the-source-chip) and the `ui-design-system` delta: an agent's value no longer names its source on the chip, since the sources half gives their number and the popover lists them; and Medium or Low confidence shows on the level mark, not as a `?` glyph. The chip is still a button that opens the popover, and no state relies on colour alone.

### CS-2 continued: the rest of the display (2026-12-20)

Task 6.3's drawings are on the same board, under "Where else values show", in both themes. Mitch approved them on 2026-12-20.

- **Examine's field list.** For each lot, its identity and its facts as two groups. Each agent value has the joined chip; an operator's value has "You".
- **Could not determine.** The words "Could not determine" with Examine's reason under them, and no chip, since the field has no level and no sources. In a table cell it is a dash whose tooltip and popover give the reason; the popover lists what Examine looked at and offers "Open evidence" and "Enter value".
- **A stale record** keeps its values, dimmed, under a "Stale" tag, until Examine publishes again.
- **Observation readings** show only the confidence mark and word: a reading is read from its own crop, so it has no sources half. A reading the operator corrected shows "You".
- **Session history** uses the same pieces: the reading's mark on an observation entry, and compact chips on a proposal's values.

## Implementation

### PR-A: the types, the Examine schemas and the sources summary (task 1)

Task 1.1 checked [proposal.md](proposal.md#current-behavior-and-evidence) against `main` at `099ec6f79` on 2026-12-19: every reader it names is where it says, `ExamineIdentityV1` holds the fields listed, and `SourceAgreement` is still optional on Research's values and readings. The lot's `quantity_basis` is free text of up to 512 characters, the same as the identity's quantity basis, so the facts record keeps that shape.

Departures from the plan:

- **The schemas are in `processing.ts`, not a new module.** They are built from `stageBase`, `stageSources` and `matchNotes`, which live there, and PR-B adds them to `StageProposal` in the same file. A separate module would import `processing.ts` and be imported back by it.
- **An answer is named as an inbox item.** The relied-on sources have no answer kind: an answer reaches a session as an inbox item and is relied on as `inbox_item`. `ValueSourceReference` therefore names an evidence observation, a media version, a note or an inbox item, and the summary's `answer` kind comes from resolving an inbox item whose kind is an answer (PR-B).
- **A facts record must hold at least one field.** An empty record would supersede the lot's earlier one and leave no facts.
- **The schema does not name a disallowed field.** Every contract reports an unsupported field at its parent's path. The server's stage-field check (`agents/tools/stage-outputs.ts`, `VALUE_FIELDS`) names it, and PR-B extends that check to the new kinds, so the scenario "An identity field among the facts" is met there.
- **Match's identifier rules moved to `identifiers.ts`.** `partNumber` and `companiesAgree` were private to `records-proposed.ts`. The sources summary needs them, and PR-B makes `records-proposed.ts` import the summary, so they moved to a module both import, unchanged.
- **The refinement rule, pinned (CS-6).** A part number refines an earlier one when, after normalisation, it begins with it; a later value that drops a suffix is a conflict. A manufacturer follows Match's company rule, which is symmetric. A declared alternative is a conflict unless it is the same value as the one shown.

#### PR-A review

Scope: the task 1 types, the two Examine schemas, the sources summary and the move of the identifier rules. Non-goals: registering the kinds, the server, the display (PR-B and PR-C). The bar: nothing deployed reads this code, so a blocking finding is one PR-B would build on. That is a schema that accepts a record the design refuses or refuses one it accepts, a summary result against CS-1 to CS-6, or any change to a registered contract's generated schema. Wording and test-style findings are batched.

Pre-review adversarial pass on `0d519ac70` (mine):

- **Facts records.** A record with no field, a quantity with no source or no basis, an identity field among the facts, duplicate references, a value beside `determined: false`, and `undefined` written out. All are refused. Mutations removing the at-least-one rule and making quantity sources optional were each caught.
- **Identity.** A candidate with no sources, a bad NSN and a fact inside the identity are refused. The V1 refactor leaves the generated schema byte-identical.
- **Summary.** Reversing the refinement was caught by three tests. Suffix-dropping counts as a conflict.
- **Sibling search** (NFKC, `companyWords` and suffix lists in `contracts`, `intake-server` and `frontend`). It found Match's own copy in `match/keys.ts`, which has drifted. Filed as #1061.

Rounds:

1. GPT-6.2 Sol on `8365602c9`. Two blocking findings, one non-blocking, all fixed:

   - **A fact's alternatives carried no level.** D2 gives Examine's facts the same alternatives as Research's, which carry `valueEvidence` and so a required `confidence` after PR-B. Each alternative now requires `confidence`.
   - **The summary dropped declared alternatives.** D7 keeps the other values for the conflict display, and CS-2's compact chip shows how many differ. The summary now returns `alternatives` beside `differing`, plus `conflicting`, the count of both.
   - **The builders did not rely on the lot's observation set** (D3; non-blocking). Both builders now name it.

   Impact check of the fixes:

   - **Readers.** Only tests read `summariseSources` and the builders.
   - **Siblings.** Searched for `factAlternatives`. It serves the quantity and every other fact, so each now requires the level.
   - **Moved code.** Nothing moved.
   - Mutations making an alternative's level optional, and leaving alternatives out of `conflicting`, were each caught.

2. GPT-6.2 Sol on `4f9a6e8df`. The first two runs made no shell calls, because `codex exec` cannot answer the approval prompt; the third ran with approvals off. One blocking finding, fixed:

   - **`conflicting` left out the value itself.** The spec's compact chip shows `× 2` for a value two steps give differently. `conflicting` now counts every different value in the conflict, this one included, and is 0 when there is none.

   Impact check: only tests read `conflicting`, and `conflict` is unchanged. A mutation dropping the `+ 1` was caught.

3. GPT-6.2 Sol on `a05b751bf`. One blocking finding: a value an earlier step gave and the winner listed as an alternative counted twice (`× 3` for two values). Rounds 2 and 3 both found the count wrong, so the loop stopped and Mitch chose option A on 2026-12-19:

   - **Option A.** The summary groups the other values. It returns one entry per different value in `others`, each with everyone who gave it. Whether two values are the same follows the field's comparison: part number, company or exact. `conflicting` is the number of groups plus one.
   - **Not chosen.** Option B, no number on the compact chip. Option C, counting every value given.
   - **Effect on the display.** The board's conflict popover now lists one row per value (canvas v362), and the CS-2 wording above changed with it.
   - **Tests.** A fast-check property (`contracts/sources-summary`, added to `CI_COUNTS` and the test kit as a dev dependency of `contracts`) draws random mixes of earlier values and alternatives from pools of near-duplicates. It checks four things: each giver is listed at most once, and exactly when its value differs; no group repeats another or the shown value; each giver is in the group of its own value; and the count. Five mutations were each caught: no grouping, the count without the shown value, no refinement, an alternative equal to the shown value kept, and raw string equality.
   - **Non-blocking finding, fixed.** Calls to the builders shared source objects, so changing one record's source changed the next. Each builder now clones its result, and a regression checks it; a mutation removing the clone was caught.

   Impact check:

   - **Readers.** Only tests read `summariseSources`. The new input fields (`value`, `compare`, `earlier`) replace `replaced`, and PR-B's projection is the first real caller.
   - **Siblings.** Searched for `conflict`, `differing` and `alternatives` in `contracts/src` outside the new files. Research's parameter alternatives in `records-projection.ts` are read only by today's display, which PR-B moves onto the summary.
   - **Package changes.** The test kit is a new dev dependency of `contracts`. It does not depend on `contracts`, so there is no cycle.

4. GPT-6.2 Sol on `6e3bc5305` (the first run made no shell calls and was rerun). Clean, with two non-blocking findings, both fixed:

   - The property did not pin the first-matching-group rule or the order of groups and givers. It now checks that each giver skips no earlier group it matches, that groups follow their first giver's input order, that givers keep input order, and that a group's value is its first giver's. Mutations taking the last matching group, reversing givers, reversing groups and letting a group take its last giver's value were each caught.
   - `deep.yml` ran only the contracts `deep` project, so the new harness never ran at `deep`. The job now also runs the contracts unit level into its captured log, which keeps the executed tuples.

   Impact check: the extra step reads the same `deep.log` that the tuple summary already parses. The test kit's own step keeps its separate log, as before. Nothing else names the step.

5. GPT-6.2 Sol on `f30deafbb`. The workflow step is clean. One finding on the property, fixed: an empty group with an undefined value would pass, because its missing first giver matched both the value and the order checks. Each group must now have a giver that is one of the inputs. A mutation adding such a group was caught.

   Impact check: the change is two assertions in a test; no reader.

6. GPT-6.2 Sol on `9cf6e0c04`. The round 5 fix was verified. One finding: the property never checked `count`, since every case had no sources. Rounds 5 and 6 found the same class, an output the property left unchecked, so the property now checks every field of the summary rather than one more case. It draws random sources and checks `count`, `sources` and `kinds` against independently computed values. It also asserts the summary has exactly the fields it checks, so a new field cannot go unchecked. Mutations caught: `count` with the conflicts added, one source dropped, kinds with zero counts, and an extra field.

7. GPT-6.2 Sol on `c61b23843`. Two more test-strength findings, both fixed. First, the expected sources were read from the input after the call, so an implementation changing its input would slip by. The property now snapshots the input, checks it is unchanged, and compares with the snapshot, and the hand-written vector lists its sources literally. Second, a group's value was compared by reference, which would reject a valid copy; it is now compared structurally. A mutation sorting the input in place was caught. A summary returning copied values passes.

   **Bar correction.** From round 5, my briefs made any gap in the property blocking. That is stricter than the project's bar for weak tests, under which a weak test blocks only when the mutation it misses is a real defect in the code now. None of the findings in rounds 5–7 was such a defect. The final round uses the correct bar, and any further test-strength finding becomes one Testing known issue.

8. GPT-6.2 Sol on `cde9ce304`. Clean: the round 7 fixes were confirmed, and no defect was found in the summary or the schemas. Two Low test-strength notes remain: the property takes its kinds from the constant it tests, and the exact pool never reorders object keys. Both are filed as #1068 (Testing, Low, XS), with a `TODO(#1068)` at the property's generator.

### PR-B: registering the kinds and the server (tasks 2–5)

Started 2026-12-19 on `feat/confidence-and-sources-on-every-value-server`, off `main` at `ec8df3e22`.

Task 2 (contracts) is written and its tests pass. Decisions and departures so far:

- **#1061 fixed first.** `contracts/src/identifiers.ts` now holds Match's company rule (the full suffix list, word-prefix agreement) and Match's `keys.ts` imports it. Shared vectors in `contracts/src/testing/vectors/identifiers.ts` run against both.
- **An operator's reply counts as an answer.** A value source naming an inbox item resolves to the summary's `answer` kind whether the item is an answer or a reply: both are the operator's words to the session.
- **The manufacturer has its own summary on the MPN's proposed value.** The scenario "Two stages disagree" needs the manufacturer's conflict, and the manufacturer is shown on the MPN's row, so `RecordProposedValue` gains `manufacturer: { value, confidence?, sources }`.
- **A quantity Examine could not determine is a record origin.** `RecordOrigin` gains `undetermined` (step, proposal, why) for the scenario "Quantity no longer determined"; it applies whether or not the lot had an estimate before.
- **A media version the read cannot see counts as a document.** Only a version known to be an image is a photo.
- **Earlier pipelines' catalogue values need a level too** (design D1, "earlier pipelines' proposals included"), so the `/5` and `/6` contract fixtures gained `confidence`.
- **Open item 1 (the first `anyOf` beside properties).** The generated OpenAPI keeps the `anyOf` at-least-one rule on `ExamineFactsV1` and the `dependentRequired` pairs on `ResearchIdentityV1`; the generated types carry the properties and drop both rules, as for every other keyword they cannot express. The deep test's corpus treated a union as the whole schema, so it never built a facts record with fields: `tests/support/schema-corpus.ts` now samples an object's own properties and merges in the chosen branch when the branches sit beside properties. The deep test now requires an accepted `ExamineFactsV1` with a field not determined and an accepted `ResearchIdentityV1` with `mpn_evidence`, and passes (441 s).

#### Task 3.1: the 33-lot measurement does not fit

Measured 2026-12-19 with the retained-results rule as the server applies it: each proposal's canonical bytes plus `RESULT_PROJECTION_BYTES` (512), against `SESSION_RESULT_BUDGET_BYTES`, half of the 240 KiB snapshot budget (120 KiB, 122,880 bytes). Every value was checked against `StageProposal`.

| Case                                                                                                                                                         | Per identity | Per facts record | 99 proposals (33 lots, each facts record corrected once) |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ---------------- | -------------------------------------------------------- |
| Full-size: two photos and three label observations relied on, two candidates, maker, NSN, a match note; all five facts with sources, a date-code alternative | 2,881 B      | 2,679 B          | 322,575 B (2.6× the budget)                              |
| Lean: one photo, one observation, one candidate; the quantity only                                                                                           | \~1,045 B    | \~1,000 B        | 149,193 B (1.2× the budget)                              |

The 512-byte allowances alone are 50,688 B. 33 lean identities alone take 51,381 B, so the case fits today with one proposal per lot and does not once a facts record and one correction are added. Research's outputs count toward the same batch budget and are not in these figures.

Design D10 said the change stops here for a plan revision. Mitch chose to raise the limits (snapshot 512 KiB, retained results 384 KiB, the input's own 240 KiB constant), D10 was revised, and moving proposal values out of the snapshot is BI-073.

#### Task 3: the publish path, the readers and the frontend

- **3.1a.** The limits are raised as D10 says. The 33-lot measurement is a unit test beside the limits (`intake-server/src/processing/limits.test.ts`), not an integration test as the task said: it applies the exact rule `requireRoom` applies to a publish (the sealed value's bytes plus `RESULT_PROJECTION_BYTES`) to the full-size values of task 3.1, each validated as `StageProposal`. Publishing 99 full-size proposals through the tools would need more than one lead attempt (`MAX_JOB_RESULTS` is per attempt, and the formed batch's lead has already published four), and would measure the same bytes. The tests that fill a batch to its limit were resized: the questions limit and large-results tests in `session-tools.integration.test.ts` and the filler in `answered-questions.integration.test.ts`.
- **One rule for Examine's value references.** `examineReferences` and `referenceRelied` moved from the publish path into `processing/provenance.ts`, so publishing and session history's new observation link (`valueSourceEntries`) resolve references with the same rule. `proposalCitations` is unchanged.
- **The synthetic lead holds a lot open between its two publishes.** A `/7` lot publishes its identity and then its facts record. The `identityPublished` event gained `held`: the identity settles its readings but the lot stays pending until `estimateSent`, so a stop between the two calls republishes neither and still sends the facts.
- **The synthetic Research driver gives a level on every value** (`synthetic-turn.ts`): category and description in full mode, the identify-mode MPN, manufacturer and alias evidence, and the `/6` catalogue category. The migration of the integration tests found it: every synthetic Research turn was refused once values needed a level.
- **Acceptance tests.** `tests/processing/examine-facts.integration.test.ts` covers "A corrected date code", "Quantity no longer determined", "The lot is regrouped", "Facts published after a regroup" (refused as stale after the move), "An identity resting on the facts", "A source the record does not rely on", "Another lot's observation", "The operator corrects the quantity", "A question about the quantity", "Quantity corrected while Research runs", "The identity is republished", Research's `facts` brief entry and the history link to a value's observation. `tests/processing/research-value-sources.integration.test.ts` covers "A web page behind one value" and "Sure of a value whose sources conflict", using the name and description rather than a frequency and tolerance: the rule is the same for every Research value, and parameters need catalogue templates the fixture does not have. "Estimate from the typed output" is in `stage-outputs-publication.integration.test.ts`, and Match's keys from `examine-identity/2` in `match-rules.test.ts` and `match.integration.test.ts`.
- **3.2, scenarios no task names** (carried over from the main specs), each with the test that covers it after this change's fixture updates. Agent sessions: "Images can't research" (`stage-outputs-publication`, Research-only kinds). Lot forming: "One photo, three items" and "Region outside the image" (`evidence-observations.integration`), "Bag seen in two photos" (`processing-suggestions.functional`, the `/7` estimate now from the facts record; `examine-lead.integration` for `/6`), "Estimated count only" (`evidence-observations.integration`, attribution; the approval block is in the records contract tests). Stage pipeline: "No Inventory session" (`stage-briefs.integration`, `ProcessingWorkspace.match.test.tsx`), "Identity changes during a running lot's turn" (`image-tools.service.functional`), "Edit no stale write covers, caught at claim" (`stage-outputs-stale-edits`), "Unchanged lot passes the gate" and "Unrelated edit keeps a proposal current" (`stage-outputs-stale-photos`), "Evidence removed" (`selective-rework.integration` for `/6`, `examine-facts.integration` for `/7`). Records: "Confirm a proposed parameter", "Confirming a different MPN" and "Retained earlier proposal" (`records-projection.proposed.contract`, `records-proposed.integration`). Design system: "No internal identifiers inline", "Identifiers in debug mode" (`OperatorReview.test.tsx`, `EvidenceViewer.test.tsx`, `DebugDetails.test.tsx`) and "Raw output opened from a failed session" (`RawOutputPlacement.test.tsx`). No changed fixture or contract leaves one uncovered. The search found three gaps that predate this change: "Legacy batch display" has no test because `bi-069-remove-retired-processing-paths` removed those views (the overlap under Open items); "Mode changed by a new decision" has no test of a full-mode Research proposal shown stale after an add-stock decision; and "Unchanged lot passes the gate" never claims the other lot's Research. The last two are [#1085](https://github.com/MitchReyno/InvenTree-Importer/issues/1085) (Testing, Low).
- **3.3, the reader search repeated** (2026-12-19, after the edits, with the same terms across `contracts/src`, `intake-server/src`, `frontend/src`, `e2e`, `tooling` and `docs`): it found no reader the inventory does not list. The files it adds are Match's own `candidates` (`match/*.ts`, `MatchQuestionDetails.tsx`, `match-view.ts`, the catalogue and capture pickers), the stored estimate columns (`capture/grants.ts`, `capture/schema.ts`) and `ClaimBlock`'s `'identity'`, none of which reads a changed shape. Every exhaustive reader of brief entry kinds (`brief.service.ts`, `brief-removal.service.ts`, `brief-view.ts`, the session-history fixture) handles `facts`.

#### Task 4: the packs, the old kinds and the cutover

- **4.1.** `git grep` for `processing_stage_instructions` and `processing_stage_guide` across `intake-server/migrations` finds only `0039` and `0044`, so `0079_confidence_and_sources_packs.sql` is the first to replace a pack or guide row.
- **4.2.** The migration is generated from `0044`'s own text with each edit applied once, so every line it doesn't change carries over byte for byte. It replaces the Examine and Research packs and three guide sections (Examine `transcription` and `quantities`, Research `modes`); the Images pack and the other sections keep their rows. The pinned guide digests were computed with `read_guide`'s own canonical form; the unchanged Images guide reproduces its pin, which checks the method. `LEAD_INSTRUCTIONS` and `CATALOGUE_GUIDANCE` ask for a confidence instead of `agreement`; the `propose` and `propose_lot` tool descriptions were updated in task 3.
- **4.3.** No source outside the refusal tests names `examine-identity/1` or an `agreement` field; `retired-output-names.policy.test.ts` checks `intake-server/src`, `contracts/src` and `frontend/src`, and a planted `agreement:` makes it fail. Two architecture lines still said agreement and now say confidence.
- **4.4, the cutover.** Batches written before this change hold `/7` attempts sealed under the old pack and guide digests (refused at claim) and Examine proposals of `examine-identity/1` or values with `agreement` (refused by the readers' schemas). Remove the batches and their related rows with `pnpm dev:wipe-batches`; configuration stays. Nothing is backfilled.

#### Task 5: the sequence test

- **5.1.** `tests/processing/facts-identity-sequence.integration.test.ts`, harness `intake/facts-identity` (4 runs in `ci`, 40 in `deep`). Each run forms a fresh `/7` batch and takes ten steps from: the lead's read, a facts publish (counted or undetermined), an identity publish, an identity relying on the lot's facts, an observation edit, a regroup, the operator's quantity, removing and restoring the photo, a successor claim, and a queued Research turn. A publish uses the lead's last read, so every operator event that lands after a read and before a publish lands between two tool calls of one turn. After every step it checks the four invariants of design "Verification strategy": at most one current facts record per lot; a facts publish leaves every identity's currentness, each lot's Match search generation and the successors' members as they were; Review's estimate is the current facts record's, or none (with `undetermined` for a record that could not tell), unless the operator set the count; no proposal relies on a facts record. A counter fails the run if no facts publish was accepted, so a search cannot pass vacuously. It is the `processing-rework` flow's server test, beside `image-tools.service.functional.test.ts` for the process side, which proves a changed identity reworks a running member.
- **5.2.** Each invariant failed once under its fault, restored from a copy: supersession off (two current facts records); the facts query without its kind filter (a facts publish staled the lot's identity); the estimate never written (Review lost the estimate); the identity-on-facts refusal off (accepted, caught at `deep` once the event's weight rose from 1 to 2). The `deep` search on the real code passed: 40 runs in 210 s, covering every event kind, 13 publishes refused as stale and 16 identities on facts refused.
- **5.3.** The search found no server defect. It found one harness fault, a turn run on a Research attempt that wasn't queued (`session_not_queued`); the event now runs only a queued attempt, as the worker does.
- **Test obligations.** This change wrote `selectOtherLotFacts` into `attempt-currentness.repository.ts`, which owed an integration test; `attempt-currentness.repository.integration.test.ts` now covers the query, and the gap list lost that entry and `processing-rework`'s.
- **Departure from the flow table.** The design names `examine-lead.integration` and `stage-briefs.functional` as extended for `processing-examine` and `processing-stages`. PR-B only moved their pins to `examine-identity/2`: their lots carry no count, so their leads publish no facts. The facts side is shown instead by `examine-facts.integration`, `processing-suggestions.functional` (a worker's lead publishes facts whose estimate reaches the lot) and the sequence test's second invariant (a facts publish moves no successor). The `review-lots-records` evidence in `record-edits.integration` and `App.capture-review.feature` belongs with the display, in PR-C.

#### PR-B review

- **Scope** (written before round 1): the contracts registration and required level, the records projection's level, sources summary, `undetermined` origin and facts estimate, the shared company comparison (#1061); the publish checks, supersession and the estimate; currentness, Research's `facts` entry, history links, Match keys and the records reader; the raised limits; migration `0079` and the pins; the synthetic lead and turn; the frontend readers; the sequence test and its registration.

- **Non-goals:** the chip, popover and Examine field list (PR-C); the live VM run (task 8); keeping rows written before the change readable (database rule); BI-073.

- **Bar:** blocking is a defect a real operator or agent session reaches in normal use on the `/7` pipeline or the records read (a wrong value or estimate in Review, a publish wrongly accepted or refused, a facts publish that moves identity, Match or successors, a lost or duplicated current facts record, a pack asking for what the schemas refuse, a contract the frontend and server disagree on), or a doc that would mislead an implementer. Rare races, speed, wording and older defects are non-blocking and become known issues.

- **Pre-review pass** (on `bb60deb1f`, by the author): two facts publishes for one lot at once (serialised by the capture lock); a counted then an undetermined record (withdrawn with why); an operator quantity edit and a quantity answer (stale facts, identity kept); a regroup moving an observation out (stale, lead told); identity on facts, facts on a proposal or another lot's observation (refused); a new identity after facts (facts stay current, reach Research); an unlisted web page in a Research value (refused); a high-confidence value with a disagreeing alternative (conflict derived); a session sealed before the migration (refused at claim); operator events between the lead's read and its publish (the sequence test). Nothing found beyond the `lot-groups` comparison (#463) and the harness fault fixed in task 5.

- **Round 1** (GPT-6.2 Sol on `bb60deb1f`; 1 blocking, 2 non-blocking):
  1. Blocking, fixed: `research-identity/1`'s aliases and cross-references took `catalogueSources`, so a value found on a listed web page could not cite it (D4, CS-5). The search `catalogueSources` in `contracts/src/processing.ts` found two more Research value fields of the same rule, `research/1`'s `datasheet.sources` and `conflicts[].sources`; all four now take `researchValueSources`. `MatchNote.sources` stays on `catalogueSources`: a note is a judgement, not a value, and Examine shares it. The server's listed-page check (`valuePages`) already walks every field but the output's own sources and reliance, so it covers the four. Contract test, plus a PostgreSQL test refusing an alias citing an unlisted page at its path and accepting it listed.
  2. Non-blocking, fixed: the operator's observation edit accepted `EvidenceReadings`, so an API caller could store a level on an operator reading (D1). The edit now takes `OperatorEvidenceReadings`, which has no `confidence`. The frontend's two edit paths (`ReadingEdit`, `RegionStage`) send none; the one test that sent the agent helper's readings through the operator edit (`evidence-observations.integration.test.ts`) now sends a reading without one.
  3. Non-blocking, fixed: a facts record could cite another lot's observation set beside its own, so a regroup of that lot staled it. `refuseExamineReliance` now refuses it at its path. The same gap on `examine-identity/2` predates this change: filed as #1093 (Low, XS) with a `TODO(#1093)` at the identity branch.

- **Impact check of the round 1 fixes:** readers of the four widened fields are `provenance.ts` (`stageOutputSources`, `researchValueSources`, whose `ProposalCitation` already holds web pages), Match's key builders (read values and kinds, not sources) and `review/stage-plan.service.ts` (reads `datasheet.url` and `version`); `pnpm typecheck` passes across the packages. Readers of the operator edit are `capture.service`'s validation and `evidence-observations.service`, which store what passes; no frontend path copies stored readings into an edit (search `readings: .*\.readings` in `frontend/src`: only the fixture server's echo). The facts refusal runs before any write, in the same place as its siblings; the sequence test, `examine-facts` and the unit suite pass with it.

- **Round 2** (GPT-6.2 Sol on `981e9a4d3`; 1 blocking, 1 non-blocking):
  1. Blocking, fixed: a confirmed Research description or MPN lost the conflict its alternatives gave, since `originsFromOne` built their origins' summaries without them (D2, D7). Both now pass their alternatives, the MPN compared as a part number as its proposed value is. The search for other origins built with `when` or `recordSources` found category, tags, manufacturer, supplier and SKU (their values carry no alternatives), the parameter (already passed them), the stock facts (`factEvidence`, already passed them) and the NSN tag (no alternatives). Contract test; each half fails without its fix.
  2. Non-blocking, fixed: one page cited twice with a different title or read time counted as two sources, since the schema's uniqueness compares whole objects. `recordSources`, which every summary goes through, now keeps each source once by what it is (a page by its URL, a version by its ID).

- **Missed by the round 1 impact check:** `records-proposed.integration.test.ts` spread a stored reading, level included, into an operator edit, so round 1's fix rejected it. The round 1 search looked for a literal `confidence` near an edit, not a spread. The search `\.\.\.[a-zA-Z.!?]*readings\b` and `readings: <x>.readings` across `intake-server`, `frontend/src` and `e2e`, plus each test helper that builds readings, found only that test (fixed) and the fixture server's echo.

- **Round 3** (GPT-6.2 Sol on `379c433cb`; 1 blocking): a confirmed Research MPN still lost the earlier stage's value (Examine's MPN, merged by Match) from its conflict, since the origin was built apart from the proposed value. Rounds 2 and 3 found the same class, so the loop stopped converging on it. The rule they share: a confirmed value's step origin shows the level and summary its proposed value showed. Instead of a third case-by-case fix the design now makes the class impossible: `partProposedValues` returns the candidates the spec already holds (`confirmed`), and `confirmedOrigins` in `records-projection.ts` gives each such field (description, category, parameter, MPN, and the MPN's manufacturer) that candidate's step, proposal and evidence, keeping a parameter's listed alternatives from the same proposal. D7 states the rule. The contract test checks it directly: the same values projected proposed and confirmed give equal level and summary, and it fails with `confirmedOrigins` off. A confirmed MPN equal to Match's merged Examine value now shows Examine as its origin instead of the operator, as the attribution rule says (a field shows the step whose proposal it still matches).

- **Impact check of the round 3 fix:** `partProposedValues` has no caller outside `records-projection.ts` (both calls checked; the agent-made-lot call ignores `confirmed`). The confirmed list is built on the same equality the proposed list already skipped on (`current(spec) === value`), and an MPN counts only when the spec's company is the candidate's, so the maker's evidence belongs to the company the spec holds. `/6` and operator-set values are unaffected: no `/7` candidate, so the old origin stands. Checks: contracts 490; `pnpm typecheck`; intake unit+policy 1,498; frontend 3,414; PostgreSQL records-proposed, record-edits, records-existing, research-value-sources and functional record-effects pass.

- **Round 4** (GPT-6.2 Sol on `e2f805ca3`; 3 blocking, all cases of the round 3 rule): (1) the Part name, which `confirmedOrigins` left out and the projection set to the operator; it now takes its candidate's origin. (2) Confirmed stock tags kept only a proposal, though each proposed tag showed a level and sources, and the NOS tag (facts) and NSN tag (identity) now come from two records. One field has one origin, so the tags field carries every read tag's sources together at the lowest of their levels (tags never conflict) and names the first tag's record; D7 states it. Splitting the field per tag would change Review's display, which is PR-C's. (3) A category was matched to its candidate by label, so another category with the same name was credited to Research and its proposal hidden; another PK now reads as another value, as the MPN's company already did. The rule test now covers name and category and a same-named category, and the stock test checks the tags' joint level and sources; each fails without its fix.

- **Impact check of the round 4 fixes:** the name's origin is new for a Part whose name a current Research output proposed; `/6` and operator names stay the operator's. The category's `current` also decides whether the proposal shows as a suggestion, so a same-named other category now shows Research's as a suggestion instead of hiding it, which is right. The search for other label comparisons in `candidatesOf` found the parameter (by template PK and value) and the MPN (company by PK); neither needed changing. The tags origin reads the same `read` tags as before; its `own` and every-tag-read conditions are unchanged.

- **Round 5** (GPT-6.2 Sol on `350b0438c`; 1 blocking, 1 non-blocking): (1, blocking) the same rule in the fallback path: `originsFromOne` matched a confirmed MPN to Research's by the number alone, so the same MPN under another company took Research's level and sources. It now also needs the company, as the candidate does; the search over `originsFromOne`'s matchers found the SKU with the same gap (fixed alike) and category, manufacturer, supplier and parameter already matched by reference. (2) The joined tags could pass the 32 sources a record holds; `recordSources` keeps the first 32. Both have tests that fail without the fix.

- **Round 6** (GPT-6.2 Sol on `269db2802`; 1 blocking, the same class): an MPN Match merged under a maker it could not resolve to a company was still counted as the spec's by its number alone, so the confirmed MPN and the spec's company took Examine's level and sources. A candidate may now say whether the spec holds it as given (`confirms`); the MPN's needs a resolved company with the spec's PK, else it is neither shown nor credited. The other candidates already match by identity (name and description by text, parameter by template PK and value, category by PK). Test fails without the check.

- **Round 7** (GPT-6.2 Sol on `d1cec3dae`; 1 blocking, 1 non-blocking): (1, blocking, the same class) the joined tags origin rebuilt its summary from sources alone, so a confirmed NOS tag lost the conflict its signals' alternatives gave, even alone. One tag now keeps its own summary exactly; several keep every tag's other values and their conflict. Test with an NOS alternative, alone and beside the NSN; fails without the fix. (2) A Research parameter offered to an existing Part as a fill carries no level or sources. That is a gap in what this change builds for display, not a defect in merged code, so it moves to task 7 (PR-C), which adds the summary to `RecordFill` and shows it.

- **Round 8** (GPT-6.2 Sol on `8934a078a`; 1 blocking, the same class): the company's evidence was credited only when the MPN also matched, so a Research manufacturer held with a different MPN fell back to `originsFromOne` and lost the cross-stage conflict. The maker is now its own confirmed entry (`confirmedMaker`), credited by company PK whatever the MPN.

- **The D7 rule tested directly.** Rounds 3 to 8 each found one more case of the same rule, so review was not converging on it. Two seeded generator tests (`contracts/confirmed-origins`, 200 runs in `ci`) now check it over random outputs and specs. The `part` variant draws Research name, category (two sharing a name), description, manufacturer and MPN with alternatives, Examine's MPN and maker (resolved or not), Match's merge, and the confirmed spec. For each Part field that credits a stage, it asserts the level and sources summary equal what that field's proposed value shows once the spec no longer holds it. The `stock` variant does the same for batch, packaging, condition and tags over random facts with alternatives, NOS and NSN. Each asserts every field was credited in some run. The `part` variant fails with round 5's and round 8's fixes removed, the `stock` variant with round 7's; both pass at `deep` (2,000 runs). The one counterexample found while writing them was a fault in the test (tags compared with tags the field did not hold). Their "every field credited" check flaked at `quick` (about 20 runs, about one failure in 15), so it now runs only at `ci` and deeper, where ten runs of each passed.

- **Round 9** (GPT-6.2 Sol on `1aac4ddf7`): nothing blocking, so the loop has converged. Three non-blocking findings:
  - The `part` generator never draws parameters, Research amendments or several proposals per Part.
  - The `stock` variant compares only the level and conflict flag of several tags.

    Both are filed as #1100 (Testing, Medium, M), with `TODO(#1100)` at each generator.
  - A stale facts record's regroup notice named `identity` and said to publish the identity. Fixed: `selectProposalLineages` now returns whether the proposal is a facts record; the notice names `quantity` and says to publish its facts. The Examine pack (migration 0079, new in this change) and the lead's instructions now say to publish facts again after a regroup when they cited the set. A new PostgreSQL test moves another lot's observation into the facts' lot and checks the notice; it fails with the old fields.

- **Impact check (round 9 fix).** `selectProposalLineages` has one reader, `lotRegroupedNotices`. A search for the regroup wording (`publish its identity again`, `after you regroup a lot`) found the pack migration and `LEAD_INSTRUCTIONS`, both updated, and no test pinning either. Older migration 0044 keeps its text, since it is applied. The notice already sent for a cited observation leaving the lot (`evidence_removed`) named `quantity` before this fix.

- **Round 10** (GPT-6.2 Sol on `c8abef844`, the round 9 fix): nothing blocking. One Low finding: the comment above `lotRegroupedNotices` and the Regrouping section of `intake-server/src/processing/ARCHITECTURE.md` still spoke only of identities. Both are fixed, with words only and no code change, so the loop ends here.

- **Merge of `main` and the docs budget.** `main` gained a docs check (#1089) that fails a guide over its word budget that grows. Five architecture guides this change grew were trimmed back to `main`'s size (`029febaac`): own additions tightened, repeats of what another guide owns dropped, one stale sentence dropped.

- **Round 11** (GPT-6.2 Sol on `029febaac`, the doc trims and the merge): 1 blocking: the trims dropped the rule that a facts record relies on no proposal and no identity on it (`refuseExamineReliance`). Restored in the processing guide's facts bullet, within its budget. The merge changed none of this change's code.

- **Round 12** (GPT-6.2 Sol on `0b2ab1d79`): 1 blocking, the same class as round 11: the trims also dropped that publishing a facts record tells no session and that Research's brief carries the current one. Round 12 checked every other trimmed sentence against the code and found it sound.

- **Not converging, so the approach changed.** Rounds 11 and 12 each found one more rule lost by squeezing the processing guide, which owns the facts record's lifecycle, back under a budget it already exceeded. Rather than restore one sentence per round, the guide's facts bullet is restored in full, and `tooling/docs/policy.json` gives that one guide a reviewed size exception (5,000 words, with its reason and review trigger), as `DOCUMENTATION.md` provides. The docs tool's tests copied the real policy into synthetic trees, so any real exception failed them. They now take the real budgets without the repository's exceptions (`policy.test.cjs`, `docs-check.test.mjs`, `impact-analysis.test.cjs`).

- **Round 13** (GPT-6.2 Sol on `0e3fce8cf`): 1 blocking: the restored bullet said a regroup leaves the identity current; a regroup stales both. Reworded so only a quantity edit or answer leaves the identity current. The exception and the test fixture changes checked out.

- **Round 14** (GPT-6.2 Sol on `771d6ed08`): 1 blocking: the facts bullet left out that a facts record must cite its own lot's current observation set (`requireOwnObservationSet`), which is why a regroup reaches it. Added. This round and the three before it found only wording in that one guide, which counts as doc drift by the agreed bar, so the fix ships without another round.

- **Found before ready: a stale pack digest.** Round 9's fix changed the Examine pack text in migration `0079` but not the pinned digest in `processing/stage-policy.service.ts`, so every `/4` Examine session would have been refused at claim. Its impact check searched for the wording but not for the pack's digest pin. Rounds 9 and 10 missed it too. The check for task 4.4 found it: the stage-profile and stage-briefs files failed. The pin is updated, and those files pass (30 tests), as do examine-lead, examine-facts, stage-outputs-publication and step-instructions (31 tests).

- **Round 15** (GPT-6.2 Sol on `00ff163ec`): nothing found. It recomputed every pack, guide and profile digest against its pin and searched the fixtures for stale literals. The review loop ends here.

- **CI on `e89fc70ea` found what the local runs had not reached.** Six PostgreSQL test files built `/5` and `/6` catalogue values, readings and `research-identity/1` amendments without the `confidence` and evidence this change makes required; each fixture now carries them. The deep fast-check run of the synthetic lead found that a stale notice naming a `/7` facts record changed nothing: the lead mapped only identities to lots, so after Undo it restated the identity and never sent the facts again. `estimateSent` now keeps the facts record's proposal ID, and a stale notice naming it withdraws the estimate and requeues the lot; the shrunk tape is kept as a regression. The frontend unit-dom gate failure was a slow runner ([#1081](https://github.com/MitchReyno/InvenTree-Importer/issues/1081)). `docs/PLANNED_FUNCTIONALITY.md` is back to main's frozen copy, with BI-073 moved to `bi-073-read-proposals-per-lot`'s `planning.json`.

- **Round 16** (GPT-6.2 Sol on `8787df36e`, the CI fixes and the BI-073 move): nothing found. After it, `afec4c64e` only pointed `design.md`'s BI-073 link at `bi-073-read-proposals-per-lot/planning.json`, since `docs:check` refused the old anchor in the retired register. The intake Unit job's first attempt on that head failed on a slow runner only ([#1101](https://github.com/MitchReyno/InvenTree-Importer/issues/1101)) and passed on rerun.

- **Merged with #1098, which shortened the guides.** The architecture guides this change edited now keep less detail. Their Records, typed-output and Match passages moved to `intake-server/records.md`, `intake-server/src/agents/stages.md` and `processing/match/README.md`, and this change's wording moved with them: confidence in place of agreement, the `/2` and facts kinds, the estimate from the facts record, `foreignFieldRefusal`, and own-lot reliance. The processing guide is back under its budget at 3,320 words, so its size exception and the tooling-test changes that supported it are removed, and the sentences trimmed only for size are back to `main`'s wording.

- **Round 17** (GPT-6.2 Sol on `fce36c442`, the merge's ported docs): 3 blocking, all in `stages.md`. The ported line dropped the rule that a Research value may cite only a page its proposal lists (`refuseUnlistedValuePages`). It said both Examine kinds rely only on their own lot, when an identity still may rely on another lot's (#1093). And it said `propose` takes three kinds, not four. All three are fixed. Impact check: a search for "both Examine kinds", "other three" and "top-level sources" across the guides finds no other site.

- **Round 18** (GPT-6.2 Sol on `b6db04b42`): round 17's fixes hold. Reading the whole typed-output section found three more claims the code doesn't support. One is this change's: it said every agent value carries a confidence, but a Research datasheet link carries only its sources. That is now scoped. The other two come from #1098's text on `main` (republished identities, question de-duplication) and are filed as [#1103](https://github.com/MitchReyno/InvenTree-Importer/issues/1103), outside this change's scope.

- **Round 19** (GPT-6.2 Sol on `9f84897ba`): 1 blocking, the same class as round 18's. The confidence claim still covered markings, match-note keys and Research's conflict lists, which have no level. Two rounds in a row found one more exception each, so the claim now names the values that carry confidence and the ones that keep only sources, both taken from `contracts/src/processing.ts`. D1 states the same list.

- **Round 20** (GPT-6.2 Sol on `1b244421b`): 1 blocking, the same class a third time. Research's stock notes have no confidence either. The claim is now the round's exhaustive table, checked field by field against `contracts/src/processing.ts`. Free text and lists (markings, match notes, notes, conflict lists, the datasheet link, `visible_count`, image recipes) are named as having no level.

- **Round 21** (GPT-6.2 Sol on `71135cb1f`): 1 blocking, the same class a fourth time (a catalogue choice's alternative has no confidence), and lot notes were missing from D1. **Not converging, so the approach changed.** Rounds 18–21 each found one more field that a hand-written list of confidence-bearing fields got wrong. The guide and D1 no longer restate the list. They point at the contracts as its only source (`Confidence` and `valueEvidence` in `contracts/src/processing.ts` for stage outputs, and `contracts/src/evidence-observations.ts` for an agent's readings), and give the fields without one as examples, not a list.

- **Round 22** (GPT-6.2 Sol on `057c31f47`): the contract-reference approach holds. Every confidence field in `processing.ts` gets its level from `Confidence` or `valueEvidence`, and every named exception has none. Its one finding: D1 and these notes named only `processing.ts`, but readings take their level from `evidence-observations.ts`. Both now name it. This is a wording fix to a reviewed approach, so it ships without another round under the doc-drift bar.

### PR-C: the display (tasks 6.3 and 7)

Started 2026-12-20 on `feat/confidence-and-sources-on-every-value-interface`, off `main` at `ea54e3f2b`. Task 6.3 is recorded under CS-2 above.

Decisions and departures:

- **One joined chip replaces the source chip for an agent's value that has a level and a sources summary** (`ValueChip`, `AgentValueChip`). A retained value without them, an estimate and the operator's own value keep the attribution chip.
- **A key-parameter fill carries Research's level and sources** (`RecordFill.proposed`, from `citingEvidence` as the proposed values do), carried from PR-B's round 7.
- **An answer source is plain text.** An inbox item is an answer or a reply, and no page shows one alone, so it doesn't link to a question.
- **Examine's field list shows Examine's values.** The drawing's "You" row is Review's: an operator's value lives in Capture, not in Examine's records. A field the record leaves out has no row, rather than the drawing's "None given". The field list offers no "Enter value"; Review does.
- **The field list shows each lot's newest identity and facts record.** Older records are superseded; the session history keeps them. A stale one stays, dimmed, under its tag and the reason it went stale; a provisional one is tagged while a question about it is open. A record with nothing to show keeps its summary line instead. The reasons' words moved from the job card to `processing/examine-fields.ts`, which both use.
- **Readings show the mark and word, with the source and why in the tooltip** (`ReadingMark`). A correction saves readings without a level, so a corrected reading keeps the "You" chip.
- **Session history lists a facts or identity record's values with compact chips.** The history's links name each source; they don't say photo or document, which the compact chip doesn't show.

Deferred, filed as known issues:

- [#1105](https://github.com/MitchReyno/InvenTree-Importer/issues/1105) (Bug, Low): Review's popover for a facts value gives a generic reason, as the record origin drops the fact's `why`. Carrying it changes the record contract and the candidate merge in `records-stock.ts`, out of proportion for the display PR. `TODO(#1105)` at `factEvidence`.
- [#1106](https://github.com/MitchReyno/InvenTree-Importer/issues/1106) (Bug, Low): session history shows a corrected reading as Examine's, as its observation has no origin. Older than this change. `TODO(#1106)` in `ObservationReading`.
- [#1108](https://github.com/MitchReyno/InvenTree-Importer/issues/1108) (Bug, Medium): session history lists no values of a Research record. Older than this change. `TODO(#1108)` in `ProposalDetails`.
- [#1109](https://github.com/MitchReyno/InvenTree-Importer/issues/1109) (Bug, Low): session history names every observation source "an observation". `TODO(#1109)` at `entrySource`.
- [#1110](https://github.com/MitchReyno/InvenTree-Importer/issues/1110) (Bug, Low): two versions of one file read alike in a value's popover. `TODO(#1110)` in `SourceEntry`.
- [#1111](https://github.com/MitchReyno/InvenTree-Importer/issues/1111) (Bug, Low): a removed photo's source reads as a document. `TODO(#1111)` at `versionKind`.
- [#1112](https://github.com/MitchReyno/InvenTree-Importer/issues/1112) (Bug, Medium): a reading with only text shows "No markings read". `TODO(#1112)` in `LotObservations` and `ExamineView`.

Demo fixes (`3feb66b3f`): the records proof's batch lacked the tray reading its Examine records cite, so the popover said "No longer in the batch"; the processing proof gained `?examined`; the job card labels a facts record "Facts:".

Review round 1 (GPT-6.2 Sol on `3feb66b3f`): 5 blocking, all fixed.

1. The processing proof's and the test fixtures' Examine records relied on both identity and quantity, which the server refuses (`refuseExamineReliance`). Facts now rely on quantity, identity on identity.
2. The five-lot limit hid the field lists of later lots. "Show N more lots" lists the rest.
3. A source resolved an observation by id alone, so a corrected or moved reading showed as what a stale record relied on, with its new crop. A cited revision that differs from the reading's now shows "Changed since; now reads …" without the crop (`KnownSources` carries the revision).
4. The By lot lens showed readings without their level. Both lenses share one reading-mark helper.
5. Session history's conflict list named the values without their sources. Each value now lists its own.

Impact check of the fixes: the only site resolving a cited observation is `SourceList` (search: `known.observations`, `evidence_observation_id ===`). Every `KnownSources` fixture gained a revision; the processing proof's readings lacked one and the batch was never validated, so its batch is now validated as `CaptureSnapshot` in every variant. `allLots` is view state, reset on remount. Each new test fails with its fix removed.

Review round 2 (GPT-6.2 Sol on `4adbb68e5`): 4 blocking, all fixed.

1. A lot that lost its last observation dropped out of Examine with its now-stale records. A lot stays listed while it has an Examine record, until it is retired (a move doesn't retire it).
2. A candidate showed only its part number, and one giving only its maker was dropped. A candidate now shows every name it gives (maker, part number, type, description).
3. A reading the operator moved showed "You", as moves set `operator_edited`. A correction saves readings without a level, so a reading keeps Examine's level unless the operator made it (`operatorReading`).
4. The Examine fixtures still broke server rules: no own-lot observation set, a note the batch lacks, empty top-level sources. Fixtures failed server rules in rounds 1 and 2, so the rule is now tested directly: `test/examine-server-rules.ts` mirrors the server's checks for an Examine record (each citing its server function), and every Examine fixture (the shared test records, both proof pages) is checked against its batch. Each check fails with the observation set removed.

Impact check of the fixes: `formed` feeds the lot count, the list and "Show N more lots"; an emptied lot adds to all three, as it is still a lot of the batch. `operatorReading` replaces the "You" test at both `ReadingMark` callers that passed it (`ExamineView`, `LotObservations`); `ObservationReading` passes `false`. The candidate's compare is now exact, as the joined name is no part number; candidates have no alternatives, so nothing compares them. Adding the tray lot's observation ids to the records proof changes no record test.

Review round 3 (GPT-6.2 Sol on `b6bad4af2`): 2 blocking, 2 non-blocking.

1. Fixed: removing the evidence a lot's records came from left no observations, and Examine rendered nothing, hiding the now-stale records. Examine now renders while any lot has records, without the empty photo list. The older "renders nothing" test's lot listed observation ids it didn't hold, which the server never sends (it lists only active members); its fixture now omits them.
2. Filed, not fixed: session history lists no values of a Research record. The gap is older than this change, and task 7 changes how values already shown look, so listing new ones is a follow-up: [#1108](https://github.com/MitchReyno/InvenTree-Importer/issues/1108) (Bug, Medium), `TODO(#1108)` in `ProposalDetails`.
3. Filed: in session history each observation source reads "an observation", with no reading or link: [#1109](https://github.com/MitchReyno/InvenTree-Importer/issues/1109) (Bug, Low), `TODO(#1109)` at `entrySource`.
4. Fixed: the rules helper now checks a relied observation set is its lot's current version (`requireCurrentReliance`'s `movedLot`).

\#1106's direction now follows round 2's rule: show "You" for a reading the operator made, not for any edited one.

Impact check of the fixes: the early return now follows `formed`; nothing between them is a hook. The regions card hides with no photos; the lens control and counts still render. `ExamineBatch` gained `lots`; both proof batches and `examinedBatch` carry them.

Review round 4 (GPT-6.2 Sol on `d45b87e35`): 1 blocking, fixed. A proposed MPN's manufacturer, which the record carries with its own level and sources summary, wasn't shown, so the `review-records` scenario "Two stages disagree" had no display. `ProposedValues` now shows it under the MPN with its own chip and conflict. Impact check: `ProposedValues` is the only renderer of proposed values (search: `proposed_values`, `RecordProposedValueDto`); a maker without a level shows its name alone.

Review round 5 (GPT-6.2 Sol on `59d60621d`): 1 blocking, 1 non-blocking, both fixed.

1. The manufacturer's chip took the MPN's stage, so a manufacturer Research corrected under Examine's MPN was credited to Examine. `RecordProposedValue.manufacturer` now carries its own `step` (the projection had it as `maker.step`), and the chip uses it. The generated API client is regenerated.
2. The rules helper didn't model the refusal of an identity resting on the lot's facts (`refuseExamineReliance`). It does now, given the proposals' kinds, with its own tests.

Impact check: `manufacturer.step` is required; its one producer is the MPN candidate in `records-proposed.ts`, and its readers are `ProposedValues` and the contract tests. The intake server serves it unchanged through the records route, whose response schema is the regenerated one.

Review round 6 (GPT-6.2 Sol on `d09900119`): 1 blocking, 2 non-blocking.

1. Fixed: a newer markings-only identity hid the lot's stable identity, as the field list took the newest identity record. It now takes the newest that says what the lot is, by the server's rule (`carriesIdentity`, or relying on `identity`).
2. Filed: two versions of one file read alike in a popover: [#1110](https://github.com/MitchReyno/InvenTree-Importer/issues/1110) (Bug, Low), `TODO(#1110)` in `SourceEntry`.
3. Fixed: the rules helper's proposal kinds were optional and no proof check passed them. They are required, and every call site fills them from its fixture's proposals.

Impact check: `examineRecords` also decides which lots Examine lists (`examined` in `ExamineView`) and which summary lines it hides; a lot whose only identity is markings-only is listed only for its facts, and its summary line still shows.

Review round 7 (GPT-6.2 Sol on `b0743668a`; the first six tries read nothing until the prompt was cut to one instruction): 1 blocking as reported, 1 non-blocking.

1. Filed, judged non-blocking: a removed photo's source reads "Document", as the media read leaves out removed files and `versionKind` counts an unseen version as a document. The source, its count and its link are right; only the kind's word is wrong, on a stale record, and changing it needs a new kind in the record contract that PR-A set. [#1111](https://github.com/MitchReyno/InvenTree-Importer/issues/1111) (Bug, Low), `TODO(#1111)` at `versionKind`.
2. Fixed: the rules helper now checks notes an identity's match notes cite, as `proposalCitations` does.

Review round 8 (GPT-6.2 Sol on `df752327d`; the fresh run read nothing and one `codex exec resume` got it to review): 1 blocking, 1 non-blocking, both fixed.

1. Fixed: the parameter matrix marked a conflict whenever Research gave alternatives, even one equal to the shown value, which the sources summary drops. The matrix now marks a conflict only for an alternative the summary lists among its different values. A first cut that followed the summary's `conflict` crashed the conflict row when the conflict came from an earlier stage with no alternatives; `ParameterMatrix.test.tsx` caught it. Pre-review impact: `cell.conflict` is read only by `ParameterMatrix` (marker and conflict row); the sibling search for `alternatives?.length` found `FieldSourceChip`'s "Other sources say", used only for values without a summary, and the projection, which only copies alternatives.
2. Fixed: the rules helper checks a cited note's text digest, as `deliveredSourceCheck` does.

Review round 9 (GPT-6.2 Sol on `d3f54ec8f`; the fresh run read nothing, one resume telling it the read-only sandbox still runs commands got it to review): 2 blocking, 1 non-blocking, all fixed.

1. Fixed: the matrix's conflict row still listed every alternative, the one equal to the shown value included. Rounds 8 and 9 both found the matrix deciding a conflict apart from the sources summary, so the rule is now one helper, `differingAlternatives`: with a summary, an alternative counts only if the summary lists its value among the different ones, and both the mark and the row's list use it.
2. Fixed: in Review's lot observations a corrected reading showed no chip, as it has no level or source kind; the approved drawing gives it "You". An edited or operator reading now always shows its mark: "You" when corrected, its level when only moved.
3. Fixed: the rules helper checks that markings name active observations of the lot, as `requireOwnMarkings` does.

Impact check: `differingAlternatives` is read by the mark and `conflictOf`; `cell.conflict.alternatives` feeds `ParameterMatrix`'s disagreement list and its "Use" buttons, which now offer only different values. The reading gate change touches only `LotObservations`; `ExamineView` had no gate and already showed "You"; `ObservationReading` (history) is #1106.

Review round 10 (GPT-6.2 Sol on `393bbc398`): 1 blocking, fixed. The read-only runs read nothing on a fresh run and three resumes; asked why, the session said it took "`sandbox_mode` is `read-only`: The sandbox only permits reading files" to mean no shell. A run in `workspace-write` mode, in a throwaway detached worktree of the commit, reviewed on its first try and changed no file.

1. Fixed: accepting Examine's suggestion on an operator-made observation keeps its `operator` origin but takes Examine's readings and level (`decideSuggestion` in `intake-server/src/capture/evidence-observations.service.ts`), so the reading showed "You" and hid the level. `operatorReading` now holds a reading the operator's only when it has no level and the operator made or changed it; a reading with a level is Examine's. The old test that gave an operator reading a level contradicted the spec ("a reading the operator entered or corrected SHALL carry no level") and now covers the accepted case instead.

Impact check: `operatorReading` is read by `ExamineView`'s `readingMark` and by `LotObservations` (gate and `ReadingMark`); `ObservationReading` passes `false`. With a level, `ReadingMark` shows the mark; without one, the chip, whose `readingSource` still says "You" for an operator or edited reading.

Review round 11 (GPT-6.2 Sol on `3abb013f2`, in `workspace-write` mode in a scratch worktree; the fresh run read nothing, one resume reviewed and changed no file): 0 blocking, 1 non-blocking.

1. Filed: a reading with only text shows "No markings read" beside its level, in Review's lot observations and Processing › Examine. Older than this change. [#1112](https://github.com/MitchReyno/InvenTree-Importer/issues/1112) (Bug, Medium, S), `TODO(#1112)` at both reading lines.

The review loop stops here: round 11 found nothing blocking.

### PR-D: the live VM check (task 8)

Run on 2026-12-20 on `bench-agent-m1-local` under Mitch's go-ahead, from this worktree's `pnpm dev` against mock inventory (the local InvenTree belongs to the main checkout). Three photos from `.local_imports`: a legible Motorola SN74LS688N, a glass diode with illegible print and a strip of green-band diodes with no legible markings. Each batch held the same three photos; only the models changed.

| Batch   | Examine                    | Research                   | Outcome                                                                                                                      |
| ------- | -------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1 and 2 | Codex `gpt-6-luna`         | Codex `gpt-6-luna`         | Three lots formed; no identity or facts published, so nothing reached Match or Research                                      |
| 3       | Claude `claude-sonnet-5-5` | Codex `gpt-6-luna`         | Six Examine records; Research finished all three lots and published nothing                                                  |
| 4       | Claude `claude-sonnet-5-5` | Claude `claude-sonnet-5-5` | Six Examine records; an unresolved Research identity for each diode lot, and the IC's `research/1` once Match was answered   |
| 5       | Codex `gpt-6.2-sol`        | Codex `gpt-6.2-sol`        | Seven Examine records (one identity republished, the earlier one stale); each lot's Research identity, then waiting on Match |

What batches 4 and 5 show:

- Every published value has a level, and every value that needs sources names at least one. Examine's SN74LS688N candidate is high, its Motorola maker medium (inferred from the logo), its date code XAA9509 low ("format unclear, possibly week 9509"). The single diode's quantity is low on Claude ("real stock count unknown"); Sol gave it high.
- "Could not determine" is used where it applies: in batch 4, condition and old-stock signals for every lot and the date code of both diode lots, each with its reason ("No legible print", "Close-up only"). Research left both diode lots `unresolved` with what it tried. Claude searched nothing, as no marking was searchable ("a close-up of one body is needed"); Sol searched the green-band lot's partial "1N" fragment, cited the Taitron datasheet it opened, and said it didn't establish a match to the lot.
- Sol's Research resolved the IC as Motorola SN74LS688N: MPN high, maker medium, each citing the photo and a 1996 Motorola selection guide.
- Research on the IC (Claude, after Match was answered "It's a new Part") cited TI's product page and datasheet: type, package and temperature high, description medium, a proposed new category low, and a note that no Motorola document was opened.
- Batch 3's Examine, also on Claude, gave the diode's packaging as "could not determine" but left condition and old-stock signals out on every lot, and the date code out on both diode lots. The design makes each facts field optional (`design.md`, the `examine-facts/1` decision), so an absent field reads as not examined rather than undetermined.
- No session history names a refusal. The history doesn't list refused tool calls, so this can't rule one out.

Findings:

1. Filed: Codex `gpt-6-luna`, the Codex default in Settings, finished Examine in batches 1 and 2 without publishing any record, so neither reached Research; in batch 3 it finished Research on all three lots and published nothing. Claude and `gpt-6.2-sol` on the same photos published the Examine records and went on to publish Research records. The cause can't be read: a Codex subscription turn's raw output keeps totals only. [#1113](https://github.com/MitchReyno/InvenTree-Importer/issues/1113) (Bug, High). Whether the pack or the model is at fault is open; the issue proposes one Luna turn with kept output first.
2. Filed: `SourceKind` has no kind for a manufacturer's page or datasheet, so Research filed values from ti.com as `distributor_page`, and gave the Part name `label` while citing only the datasheet. A contract change, not pack wording alone. [#1114](https://github.com/MitchReyno/InvenTree-Importer/issues/1114) (Bug, High), `TODO(#1114)` at `SourceKind`.
3. Seen, already filed: Review labels each real agent candidate "Fixture-only" ([#1054](https://github.com/MitchReyno/InvenTree-Importer/issues/1054)); added to the open items.

No pack fix is made here: neither finding is a wording fix the evidence supports, so no migration and no batches are removed.

Review round 1 (GPT-6.2 Sol on `c113db6a0`, in `workspace-write` mode in a scratch worktree; read on its first run): 4 blocking, 1 non-blocking, all fixed.

1. Fixed: the notes and PR said Research searched nothing; Sol searched the green-band lot and cited a Taitron datasheet. Now said per model.
2. Fixed: the PR's values table showed Sol's resolved MPN and maker as empty; the table now reads their evidence fields.
3. Fixed: the Luna finding said both stages failed in two batches; it now gives each batch's stage, and no longer says the other models published everything.
4. Fixed: #1054, seen in the check, was missing from the open items; added.
5. Fixed: the date code's quoted reason came from batch 3; it now quotes batch 4.

Review round 2 (GPT-6.2 Sol on `14d8f62d5`; read on its first run): 1 blocking, 2 non-blocking, all fixed.

1. Fixed: batch 4's row said each lot had a Research identity; only the two diode lots did, and the IC had `research/1`.
2. Fixed: #1113 and #1114 were filed Medium and Low; both are reached in normal use with visible effects, which `docs/KNOWN_ISSUES.md` rates High.

Review round 3 (GPT-6.2 Sol on `b38317523`; read on its first run): 1 blocking, 1 non-blocking, both fixed.

1. Fixed: the PR's count of 16 "could not determine" covered batches 4 and 5 only and left out batch 3, which used it once and left fields out; the count now says so, and the notes record batch 3's omissions as allowed by the design.
2. Fixed: the Taitron sentence said the datasheet doesn't match the lot; Sol said only that it didn't establish a match.

Review round 4 (GPT-6.2 Sol on `aa372dc45`; read on its first run): 1 blocking, 1 non-blocking, both fixed after the round.

1. Fixed: the notes said batches 3 and 4 differed only in which fields they gave; their values differ too (the green-band quantity 43 at medium, then 44 at low). The clause is gone.
2. Fixed: the single diode's quoted reason came from batch 3; it now quotes batch 4.

The review loop stops here. Four rounds in a row found only claims that went further than the saved evidence, each fixed as found; under the doc-drift rule they don't block, so these last two are fixed without another round.

### PR-Z: sync and archive (task 9)

Every task box outside task 9 was already checked. `pnpm openspec:overlap --change bi-070-confidence-and-sources-on-every-value` reported no sync conflicts. It warned that other active changes touch the same capabilities, and only one requirement is shared: `bi-029-capture-agent-raw-output` also modifies "Provenance on demand" in `ui-design-system`, with the text `main` already had. This change's wording ("Medium confidence", "2 values conflict", "No sources") is synced, so that change takes it into its delta before it syncs. No other requirement is changed by two changes, so sync order changes no requirement text.

The delta specs were merged into `processing-agent-sessions`, `processing-lot-forming`, `processing-stage-pipeline`, `processing-workspace`, `review-records` and `ui-design-system`: 10 requirements added and 9 replaced. `openspec validate --specs` passes all 39 specs; `--strict` fails the same 25 on their long-requirement warnings as on `main` before the sync.

The final open items are the list below; none blocks the change's outcome. #1113 and #1114 were found by the live check, #1054 was seen there and is older.

The sync order awaits Mitch's confirmation, as `archive.md` asks for any overlap warning; the PR does not merge without it. The historical register `docs/PLANNED_FUNCTIONALITY.md` is frozen (`docs/openspec.md`), so BI-070's delivery is recorded in `planning.json` only.

Review round 1 (GPT-6.2 Sol on `1e8827ba3`): 3 blocking. Fixed: the frozen register had been edited (restored byte for byte); the archive move left six relative links in `design.md` and `proposal.md` one level short (every relative link in the archive now resolves). Open: the sync-order confirmation above.

Mitch confirmed the sync order on 2026-12-20: this change syncs before `bi-029-capture-agent-raw-output` and the other active changes that touch these capabilities.

Review round 2 (GPT-6.2 Sol on `9649cf577`): 0 blocking, 1 non-blocking (the PR body's known-issues wording), fixed. The loop stops here.

## Open items

- [#1105](https://github.com/MitchReyno/InvenTree-Importer/issues/1105) (Bug, Low): Review's popover for a facts value lacks Examine's reason; `TODO(#1105)` at `factEvidence`.

- [#1106](https://github.com/MitchReyno/InvenTree-Importer/issues/1106) (Bug, Low): session history shows a corrected reading as Examine's; `TODO(#1106)` in `ObservationReading`.

- [#1108](https://github.com/MitchReyno/InvenTree-Importer/issues/1108) (Bug, Medium): session history lists no values of a Research record; `TODO(#1108)` in `ProposalDetails`.

- [#1109](https://github.com/MitchReyno/InvenTree-Importer/issues/1109) (Bug, Low): session history names every observation source "an observation"; `TODO(#1109)` at `entrySource`.

- [#1110](https://github.com/MitchReyno/InvenTree-Importer/issues/1110) (Bug, Low): two versions of one file read alike in a value's popover; `TODO(#1110)` in `SourceEntry`.

- [#1111](https://github.com/MitchReyno/InvenTree-Importer/issues/1111) (Bug, Low): a removed photo's source reads as a document; `TODO(#1111)` at `versionKind`.

- [#1112](https://github.com/MitchReyno/InvenTree-Importer/issues/1112) (Bug, Medium): a reading with only text shows "No markings read"; `TODO(#1112)` in `LotObservations` and `ExamineView`.

- [#1113](https://github.com/MitchReyno/InvenTree-Importer/issues/1113) (Bug, High): Codex `gpt-6-luna` finishes Examine and Research without publishing; found by the live check.

- [#1114](https://github.com/MitchReyno/InvenTree-Importer/issues/1114) (Bug, High): no source kind for a manufacturer's page or datasheet; `TODO(#1114)` at `SourceKind`.

- [#1054](https://github.com/MitchReyno/InvenTree-Importer/issues/1054) (Bug): Review labels every Processing candidate "Fixture-only", a real agent's included; older than this change, seen in the live check; `TODO(#1054)` in `LotEvidence`.

- [#1103](https://github.com/MitchReyno/InvenTree-Importer/issues/1103) (Bug, Low): `stages.md` overstates republished identities and question de-duplication; text from #1098, found by round 18.

- [#1100](https://github.com/MitchReyno/InvenTree-Importer/issues/1100) (Testing, Medium): the confirmed-origin generators draw no parameters, Research amendments or several proposals per Part, and compare only the level and conflict flag of several tags; `TODO(#1100)` at each generator.

- [#1093](https://github.com/MitchReyno/InvenTree-Importer/issues/1093) (Bug, Low): a lot's `examine-identity/2` may also rely on another lot's observation set, so a regroup of that lot reworks it. Older than this change, which refuses the same on facts; `TODO(#1093)` at the identity branch of `refuseExamineReliance`.

- [#1091](https://github.com/MitchReyno/InvenTree-Importer/issues/1091) (Testing, Low): under `/7` no proposal can rely on an observation in no lot, so the `joined` branch in `currentness.service.ts` is reached only by a `/6` proposal, and no test shows one can. Kept, with a `TODO(#1091)`, because `/6` still runs; the stale-edits test that reached it on `/7` now asserts the refusal.

- [#1085](https://github.com/MitchReyno/InvenTree-Importer/issues/1085) (Testing, Low): "Mode changed by a new decision" and "Unchanged lot passes the gate" have no test of their THEN; found by task 3.2, older than this change.

- [#1068](https://github.com/MitchReyno/InvenTree-Importer/issues/1068) (Testing, Low): the sources summary property takes its kinds from the constant it tests, and its exact pool never reorders object keys. Left in merged code with a `TODO(#1068)`.

- Resolved in PR-Z: `bi-069-remove-retired-processing-paths` synced first, on 2026-12-19, and this change's "Examine stage and parallel successors" kept its rewritten "Legacy batch display" scenario; the sync changed only the requirement's paragraphs.
