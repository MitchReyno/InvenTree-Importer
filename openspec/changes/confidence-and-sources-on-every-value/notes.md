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
- **3.2, scenarios no task names** (carried over from the main specs), each with the test that covers it after this change's fixture updates. Agent sessions: "Images can't research" (`stage-outputs-publication`, Research-only kinds). Lot forming: "One photo, three items" and "Region outside the image" (`evidence-observations.integration`), "Bag seen in two photos" (`processing-suggestions.functional`, the `/7` estimate now from the facts record; `examine-lead.integration` for `/6`), "Estimated count only" (`evidence-observations.integration`, attribution; the approval block is in the records contract tests). Stage pipeline: "No Inventory session" (`stage-briefs.integration`, `ProcessingWorkspace.match.test.tsx`), "Identity changes during a running lot's turn" (`image-tools.service.functional`), "Edit no stale write covers, caught at claim" (`stage-outputs-stale-edits`), "Unchanged lot passes the gate" and "Unrelated edit keeps a proposal current" (`stage-outputs-stale-photos`), "Evidence removed" (`selective-rework.integration` for `/6`, `examine-facts.integration` for `/7`). Records: "Confirm a proposed parameter", "Confirming a different MPN" and "Retained earlier proposal" (`records-projection.proposed.contract`, `records-proposed.integration`). Design system: "No internal identifiers inline", "Identifiers in debug mode" (`OperatorReview.test.tsx`, `EvidenceViewer.test.tsx`, `DebugDetails.test.tsx`) and "Raw output opened from a failed session" (`RawOutputPlacement.test.tsx`). No changed fixture or contract leaves one uncovered. The search found three gaps that predate this change: "Legacy batch display" has no test because `remove-retired-processing-paths` removed those views (the overlap under Open items); "Mode changed by a new decision" has no test of a full-mode Research proposal shown stale after an add-stock decision; and "Unchanged lot passes the gate" never claims the other lot's Research. The last two are [#1085](https://github.com/MitchReyno/InvenTree-Importer/issues/1085) (Testing, Low).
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

## Open items

- [#1091](https://github.com/MitchReyno/InvenTree-Importer/issues/1091) (Testing, Low): under `/7` no proposal can rely on an observation in no lot, so the `joined` branch in `currentness.service.ts` is reached only by a `/6` proposal, and no test shows one can. Kept, with a `TODO(#1091)`, because `/6` still runs; the stale-edits test that reached it on `/7` now asserts the refusal.
- [#1085](https://github.com/MitchReyno/InvenTree-Importer/issues/1085) (Testing, Low): "Mode changed by a new decision" and "Unchanged lot passes the gate" have no test of their THEN; found by task 3.2, older than this change.
- [#1068](https://github.com/MitchReyno/InvenTree-Importer/issues/1068) (Testing, Low): the sources summary property takes its kinds from the constant it tests, and its exact pool never reorders object keys. Left in merged code with a `TODO(#1068)`.
- Still to draw before PR-C (task 6.3): the could-not-determine state, the Examine field list, observation readings and session history, in both themes. The board shows the light theme, Review › Records and the parameter table only.
- Before this change syncs (PR-Z): `pnpm openspec:overlap` reports that `remove-retired-processing-paths` also modifies the `processing-stage-pipeline` requirement "Examine stage and parallel successors" (it rewrites the "Legacy batch display" scenario; this change edits the requirement's first paragraph). Whichever change syncs second takes the other's text into its delta first. That change is further along, so this one is expected to rebase its delta once the other has synced.
