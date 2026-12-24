# Notes: decide fields from confidence

## Decisions

### DF-1 to DF-7 (2026-12-20)

Mitch answered the brief's open decisions, and four more the plan raised, on 2026-12-20:

- **DF-1. Low values** are provisional by default; a setting makes them holding.
- **DF-2. Importance** is a setting for each field. MPN and manufacturer are always important. Quantity holds approval only, never later agent stages. In Mitch's words: "quantity should hold review only and not further agent stages. The only other thing is key identity field should be always important, such as mpn and manufacturer". Quantity is important by default; packaging, date code, condition and NOS signals are not.
- **DF-3. Question material rides on the fact**, as the brief's discussion preferred.
- **DF-4. BI-050 stays separate.** It should build its provisional Match answers on this change's provisional state and Confirm when its plan is next updated.
- **DF-5. A doubtful identity does not hold Match's search.** Match searches with the markings and candidates; Research, Images and approval wait; the operator's answer becomes Match's keys. This departs from the brief's agreed table, which listed Match among the stages an identity holds, and the board's "Holds Match" label becomes "Holds Research and Images".
- **DF-6. Every agent value shows an outcome; only Examine asks and holds.** Research and Images values are accepted or provisional; a Low one is provisional.
- **DF-10. Identify-mode Research runs** for a lot whose MPN Examine could not determine; full-mode Research, Images and approval stay held. Raised by the adversarial pass; Mitch chose it on 2026-12-20.
- **DF-7. Provisional values** appear as a blocking approval check in Review, not in Needs you. This settles the brief's open question on Needs you. Narrowed by DF-11.
- **DF-12 (2026-12-21).** On a lot whose Part has no spec, an identity answer opens Review's Part start (`start_part`), prefilled with the choice, and the operator gives the category if Research has not ("Open Part start (Recommended)").
- **DF-11 (2026-12-21).** Only provisional values in fields that ask block approval. Other provisional values, such as Research Part values the operator cannot decline, show unconfirmed and are planned only once confirmed, as today ("Don't block (Recommended)").

The brief's question of where a provisional value's reason is read is settled by assumption in the proposal: in the chip's popover.

## Planning

### What the plan found in the code (2026-12-20)

- Review already treats every `/7` value as proposed until confirmed, and Confirm sends the operator's own capture edit. "Accepted" therefore changes what Review fills and what preparation plans, not only the display (design D9).
- Preparation reads capture's rows through `materializeWithMedia`, not the records projection, so it needs the rule too.
- `processing_question.message_id` is unique, so one publish could not open a question for each doubtful field without a migration. Moot since round 3: field questions are not stored (design D5).
- `ExamineRecord.provisional` in the frontend already means "a question about it is open"; the plan renames its label to "Question open" (design D10).

### Adversarial pass before review round 1 (2026-12-20)

Tried against the plan: a later stage settling a field Examine asked about, agent asks sharing a message under the new index, an undetermined quantity that is not important, an undetermined MPN with identify-mode Research, a setting saved mid-turn, a preparation made before a setting change, an answer racing a newer record, and answers to a finished lead. Found and folded in:

- an Examine question outliving a field Research settled: superseded by that publish (design D5, new scenario);
- a unique (`message_id`, `field`) treating null fields as distinct: the index uses `coalesce(field, '')`;
- a `/7` lot approvable with no quantity: `quantity_required` stays for a lot with no accepted or operator quantity;
- identify-mode Research held by an undetermined MPN: asked as DF-10, and Mitch chose to let it run;
- every field answer resuming the finished lead: recorded as a risk.

The mid-turn setting, the stale preparation and the race were already covered (design D3, D9 and "Races").

### Review round 1 (GPT-6.2 Sol on `793058a58`)

7 blocking and 1 non-blocking, all fixed:

1. A field question could break the step contract: one option, none, or more than six, and fact alternatives have no reason. The step now follows from the number of values (design D5, "A field question's step").
2. Confirming a value in Review left its question open for a later answer to overwrite. An operator's value, and the operator's Match decision for MPN and manufacturer, now supersede it in the same transaction ("The operator settles a field without answering").
3. The identity's MPN and manufacturer were taken from the first candidate, unlike Review's merged identity. They now use the same selection (`examineValue`, design D2).
4. The sequence-test invariant forbade all Research during a hold, against DF-10. It is now mode-aware.
5. One transaction does not pin one settings value under read committed. Each operation reads the settings once; preparation and approval read them with the row lock (design D3), with a regression in task 5.
6. PR-B and PR-C left questions without holds in between. They are one bundle now (PR-B), and the later bundles are renumbered.
7. "Identify then continue" contradicted the new hold. It is modified so full mode waits while an identity field holds; the Match decision settles the fields, so "Unresolved identification" cannot leave a lot stuck.

Non-blocking: the brief's open decisions now say they are settled and point here.

Impact check of the fixes: readers of the field question's state (the opener, the answer service, Review's Confirm, Capture edits, Match answers, Needs you, the gate) are all named in design D5 and the state table; the Match-decision rule is a new sibling of the operator-edit rule and both are in one requirement; the merged-identity helper is now the one reader of identity values; the settings read moved to the start of preparation and approval, before any rule call.

### Review round 2 (GPT-6.2 Sol on `1b5aa2bc6`)

6 blocking, all fixed:

1. A Low value under the default setting was required both to fill (provisional) and not to fill (asked). The outcome now has two parts, how the value is used and whether it is asked (design D1).
2. The undetermined-manufacturer check ignored `maker.name`, which the selection prefers.
3. Options kept only display labels, so structured values could not be answered exactly, and candidate reasons exceeded the option detail. The question's spec now stores each option's typed value; details are cut to 160 characters.
4. A High value that cannot be imported as given (an over-long date code, a condition that does not map) would have been accepted. It is now provisional, with the reason.
5. The invariant required an open question for a field Research had settled. It is now stated against the field model.
6. A Low NSN had no defined path. Only Examine's seven identity and fact fields ask; the NSN is accepted or provisional.

**The loop was not converging.** Findings 2, 3 and 5 repeat round 1's classes (field selection, question construction, invariants against the question lifecycle). The shared cause was each reader selecting and validating fields itself. Rule adopted: one field model, `examineFields`, is the only place that says what a field's value, alternatives, material and importability are and whether it asks; the publish check, the opener, the rule, the projections, preparation and the sequence test all read it (design D1). Mitch is told in the session's report.

Impact check of the fixes: every reader named in D1 now takes the model; the opener's option values are a new stored field (state table); the import mappings move from Review's Confirm path into the model, and Confirm keeps calling them; the review-records requirement no longer ties filling to asking; the sequence-test invariants are restated over the model.

### Review round 3 (GPT-6.2 Sol on `4e91c5710`)

7 blocking, all fixed:

1. Generated questions could not pass retained-message validation, which ties a question to a `question` message.
2. An accepted Research amendment could change a draft Part shared with other lots without the operator's decision. Such a value now cannot be imported as given, so it stays provisional (design D2, new scenario).
3. A provisional Research amendment left Examine's question open with an obsolete candidate.
4. Review gives Research's catalogue choice precedence over the merged identity, and the model did not. The model now uses `mpnCandidate`, so the value shown, held on and planned is one value (new requirement "The field model chooses each value once").
5. A stored MPN question would have set the record-wide provisional mark on the identity and its successors.
6. Start fresh treats an old attempt's questions as superseded, which kept questions could not survive.
7. PR-B changed approval semantics while the old "confirm to use" copy stayed until PR-C. PR-B now ships a minimal accurate display (task 5.4).

**The second non-converging round.** Findings 1, 3, 5 and 6 came from one design choice: storing each field question as an agent-question row, which ties it to a session message, an attempt and the record-wide provisional mark. Mitch chose on 2026-12-21 to derive field questions instead ("Derive them (Recommended)"). `fieldQuestion` works them out from the field model on every read; an answer carries the `basis` it was shown with, is refused as changed when the basis differs, and is stored only as the operator's capture edit. The lead is not sent field answers; `bi-072-notify-sessions-of-overrides` owns telling it (added to the design's risks).

Impact check of the fixes: readers of question rows are unchanged, because no new rows exist. The answer route reuses Review's Confirm edits and the capture lock. The dedupe now reads the model as well as question rows. Needs you lists field questions from the projection. The approval issue was renamed `field_unanswered`; every mention was searched (`grep -rn field_question_open`, none left). The sequence invariants were restated over `fieldQuestion` and `basis`. The migration no longer touches the question tables.

### Review round 4 (GPT-6.2 Sol on `c67fc9535`)

5 blocking and 2 non-blocking, all fixed:

1. Field-question figures had no delivery path, since question figures join stored question rows. `publish` now queues the renders, and a new route serves a figure by proposal, field and index (design D5).
2. An accepted Research MPN that Match had not searched with could reach the plan without the search. It is now provisional until confirmed (design D2, new requirement "Values the app cannot use as given").
3. Review's `set_mpn` needs both an MPN and a company, so it could not answer an MPN alone. Identity answers now go on the lot as operator keys, and `confirmedIdentifiers` takes an MPN without a manufacturer for `/7` lots (design D6).
4. A value that matched several rows of the outcome table had no defined outcome. The table is now ordered rules, the first that applies winning, with combined vectors.
5. Review's "Needs answer" count and filter read only question rows. They now read asked fields as well (design D5).

- Non-blocking: the notify brief's two bullets contradicted each other, and are merged. The proposal no longer mentions a question migration.

Findings 1 and 5 are more readers of stored questions, the class round 3's decision removed. Their fixes follow the same rule: every reader of open questions also reads asked fields. Search used: `grep -rln processing_question intake-server/src` outside tests, then the callers of each open-count function. Matches:

- the figure route (`figure-renders.repository.ts`): fixed, with a new route;
- the header count (`header/processing.service.ts` via `jobOpenCounts`): fixed, it counts asked fields;
- Processing's per-lot count (`selectAttemptOpenCounts`): fixed, it counts asked fields;
- `lotsNeedingAnswer` and `openQuestionsByLot`: fixed, they count asked fields;
- the dedupe: fixed, it reads the model;
- the job and member counters (`supersede.service.ts`, `lot-groups.service.ts`): unchanged, agent-only on purpose;
- `session-attempts.repository.ts` (the session's retained-bytes budget), `attempts.repository.ts` (the provisional mark), `attempt-lots.repository.ts` (a member's open question), grants and schema: unchanged, because field questions never reach sessions or attempts.

Impact check of the fixes: the ordered rule changes no outcome except the combinations that were undefined. The catalogue scenario was rewritten so the searched MPN is the same, because otherwise the new rule would make it provisional. The operator-key change touches `correctionStands` and `correctedIdentity`, which already advance the revision on a new key.

### Review round 5 (GPT-6.2 Sol on `0614ff31a`)

4 blocking, all fixed:

1. Capture has no lot-level operator MPN or manufacturer, so independent identity answers had nothing to store into.
2. Match does not search a bare MPN, so an answer giving only the MPN could not search.
3. `identityCorrection` compares against the merged MPN rather than the keys Match actually searched, so it misses an MPN Research found after an NSN-only search. Coverage now uses `confirmedSearched` over the latest settled request's keys.
4. The worked example said a held value fills its field. Corrected: it does not.

**The third non-converging round.** Findings 1 and 2 repeat round 4's identity-answer class. Mitch chose on 2026-12-21 to answer MPN and manufacturer together through Review's existing identity confirmation ("Existing Review edit (Recommended)"). The identity question shows Examine's material and opens that confirmation prefilled. An operator who knows neither field answers Match's unresolved question, as today. No new identity edit kind is added (design D6).

Impact check of the fixes: the field-answer route now serves quantity and stock fields only; `set_mpn` and its `base` check are unchanged; `confirmedIdentifiers` is no longer touched; `confirmedSearched` is reused as is; and the sequence test's "answering a field question" event now covers an identity answer through `set_mpn`.

### Review round 6 (GPT-6.2 Sol on `760ebe185`)

2 blocking, both fixed:

1. Confirming an identity with a drafted manufacturer records no correction, because `confirmedIdentifiers` needs a manufacturer PK, so Match never searched. This is today's behaviour too. BI-071 relies on it, so it is fixed here rather than filed: for `/7` lots an MPN key with a drafted manufacturer name counts, and `strongKey` already treats it as strong.
2. Review's `base` check does not catch a newer Examine identity. An identity answer now carries the question's `basis`, checked as the other answers' are.

These are the last two integration points of the round-5 decision. Impact check: `confirmedIdentifiers` has five call sites in `correction.service.ts` (`confirmsMergedIdentity`, `correctionStands`, `correctedIdentity`, `recordIdentityCorrections`, `followCorrections`; found with `grep -n 'confirmedIdentifiers(' intake-server/src`). Each now sees drafted keys for `/7` lots, which is the intended effect, and a drafted key is followed and lapses as a PK key is. Pre-`/7` lots keep today's rule. Review's own confirmations, the ones not opened from a question, send no `basis` and behave as today.

### Review round 7 (GPT-6.2 Sol on `f2e3a1bd4`)

3 blocking, all fixed:

1. An identity nobody can identify could hold a lot for ever. Take a lot found by its NSN with no readable maker: Match settles clear, so no Match question opens, and no answer could release the hold. Mitch chose on 2026-12-21 that an undetermined MPN or manufacturer stops being held once Match settles ("Release when Match settles (Recommended)"). The lot imports nothing for that field, and its question line stays.
2. Confirming an identity that Match has already searched does not search again. Specs and design now say the earlier search stands.
3. The identity answer's `basis` covered only one field, but the confirmation writes both. It now covers both, and a test checks the case where the other field is amended.

Impact check: the hold change touches D1 rule 2, the hold note, DF-10's entry, and the stage-pipeline requirements "Asked and holding values", "A doubtful identity holds…" and "Identify then continue". The scenarios that assumed an undetermined MPN holds after Match settles ("An unreadable MPN" and "The manufacturer is still unknown") are rewritten to a Low value held by the setting. The approval issue `field_unanswered` follows the hold, so it no longer fires for these fields after Match settles. `grep -n "could not determine"` over the specs found no other scenario that depends on the old hold.

### Review round 8 (GPT-6.2 Sol on `809dd70bf`)

2 blocking and 1 non-blocking, all fixed:

1. A Low MPN held by the setting, with a manufacturer nobody can read, could still stay held for ever after a clear search, because `set_mpn` needs a manufacturer. The importer cannot import an MPN without its manufacturer, so once Match settles with the manufacturer blank, the MPN is neither held nor provisional. It stays asked (design D2, new scenario).
2. The rewritten identify-mode scenario held on an MPN that the amendment makes Research's, and Research values never hold. The scenario now holds on Examine's Low manufacturer, which the amendment leaves unchanged.

- Non-blocking: task 4.2 now states when undetermined fields are released.

This is the round-7 class (an identity hold with no way out) in its last combination. Impact check: every combination of the two identity fields was enumerated against the release rules:

- both doubtful: confirm;
- MPN doubtful, maker blank: released at settle;
- MPN blank, maker doubtful: released at settle, and the maker can be confirmed only with an MPN, so it is released at settle too, by the same rule;
- both blank: released at settle.

The third case shows the rule must cover a manufacturer without an MPN as well. The design states it in both directions.

### Review round 9 (GPT-6.2 Sol on `dd79d0bbd`)

1 blocking, fixed:

1. The round-8 release rule sat beside the outcome table instead of in it. So a Low MPN with a blank manufacturer was held by rule 3 and released by D2 at once. The release also said both fields stay asked, which contradicted the asked rule for Research values. The release is now D1 rule 2, ahead of every rule except the operator's own value. It adds a "shown only" use: displayed, but not imported, held or provisional. Whether a field is asked is left to the asked rule. Contract vectors cover High, Medium and Low values from Examine and Research.

Impact check: every reader of "used" was checked for the new "shown only" value, by searching the design for "fills" and "blocks":

- Review's fill (D9): fills nothing, displayed;
- preparation: not planned;
- approval: does not block;
- the gate: does not hold.

The specs' outcome requirements now name the release as taking precedence.

### Review round 10 (GPT-6.2 Sol on `9e9419d1e`)

2 blocking and 1 non-blocking, all fixed:

1. A NOS question had no answer for "not NOS". Every signal list maps to one NOS tag. The question is now a choice of "New old stock" and "Not new old stock": the first adds the tag through Review's Confirm, and the second sets the lot's own tags without NOS. Either way the lot then has its own tags, which counts as the operator's value (design D5 and D6).
2. The main requirement "Identity amendments update the lot" still required confirmation for an unshared draft Part. It is now modified to fill by outcome, and the shared-Part safeguard stays in its own requirement.

- Non-blocking: "only held blocks" was corrected. Held holds stages, and held and provisional both block approval.

Impact check: the NOS change touches the step table, the answer route and the asked test. Today's `examineTags` mapping is unchanged. An operator's own tag selection made for another reason also counts as settling NOS. That is deliberate: the operator has chosen the tags while the proposal was shown. Task 4's acceptance list now names the three identity requirements added or modified since round 7.

### Review round 11 (GPT-6.2 Sol on `8c4a838fd`)

2 blocking, both fixed:

1. The step requirement made a NOS question with one value a typed answer. It now says a NOS question is always the two-answer choice, and the option IDs name the two fixed answers.
2. "Not new old stock" could close the question while a NOS tag inherited from the batch's default tags stayed on the stock record. A NOS tag in the lot's effective tags through the defaults now counts as the operator's value, so such a lot is never asked. Overriding a default for one lot stays today's tag behaviour.

Impact check: `effectiveLotStock` is read, not changed. The asked test for NOS now reads effective tags. The default-tags case is an operator value, so rule 1 covers it.

### Review round 12 (GPT-6.2 Sol on `3bbf5ca46`)

1 blocking, fixed. The lot-forming requirement said an estimate is "used" only when accepted, which read as contradicting D1, where a provisional quantity fills Review's field. The requirement now separates the two: filling Review's quantity goes by outcome, and planning it for import needs it accepted. The round-11 NOS fixes were confirmed sound.

Impact check: the requirement's three scenarios already match. Medium is provisional, filled and confirmed before approval; High with sources is accepted and planned. No other requirement uses "used" for the quantity (`grep -rn "used as the lot" openspec/changes/bi-071-decide-fields-from-confidence`).

### Review round 13 (GPT-6.2 Sol on `0e28a75c9`)

1 blocking, fixed. Images outputs carry no confidence level, but the design counted them among the valued stages. They now get no outcome and keep today's confirmation before preparation (design D2, new scenario "An image stays for the operator").

Impact check: no reader of `valueOutcome` reads Images outputs, and the approval-preparation image requirements are unchanged. Searched the change for "Images values" and "another stage"; the one spec sentence that matched was corrected.

### Review round 14 (GPT-6.2 Sol on `37e0f00f5`)

1 blocking, fixed. A Research value for an existing Part beyond what a fill applies (`existingPartUnsupported`) would have been provisional. Review cannot confirm or replace it, so approval would block on it for ever. D1 rule 2 ("shown only") now covers every value no operator action can bring into the import. Rule 5's "cannot be imported as given" keeps the values the operator can confirm or replace.

Impact check: rule 2 has the same readers as after round 9:

- fill: nothing;
- plan: not planned;
- approval: does not block;
- gate: does not hold.

`existingPartUnsupported` is read, not changed.

### Review round 15 (GPT-6.2 Sol on `a26522657`)

The round-15 review first ran on the round-13 SHA (`37e0f00f5`) because the round-14 commit had not landed. It was rerun on `a26522657`.

1 blocking, fixed. The render sweep keeps a render only while a question figure or an Images proposal image references it, so a field question's figure would be swept after a day. Examine's `publish` now records each field-question figure in `processing_proposal_figure`, and the sweep's reference check and requeue count it (design D5, state table, migration).

Impact check: `VIEW_REFERENCED` is shared by the sweep and by `lockRequeueCandidates`, so both gain the table in one place. The new table is written only by `publish`, read by the figure route and the sweep, and removed with its proposal.

### Review round 16 (GPT-6.2 Sol on `f9fa709b0`)

1 blocking, fixed. Derived questions were not charged in `publish`'s room check or the batch's retained-result total. A batch could therefore accept publications that later made its Processing snapshot too large to read. Each field with question material is now charged a fixed projection allowance, and each figure row `FIGURE_PROJECTION_BYTES`, whether or not the setting makes the field asked (design D5).

Impact check: `selectBatchResultBytes` is read by `requireRoom` for every kind of result, so all publish paths see the new charge. Charging regardless of the setting keeps a later setting change from overflowing a batch.

### Review round 17 (GPT-6.2 Sol on `cf02cc0e8`)

1 blocking, fixed. The round-16 allowance left out the prompt that the derived question repeats. The allowance is now the largest serialized derived question, prompt included, as escaped UTF-8 JSON. It is defined beside `fieldQuestion` and checked by a test that serializes a question at every limit.

### Review round 18 (GPT-6.2 Sol on `fb6713a11`)

1 blocking, fixed. Treating any lot-level tag selection as a NOS answer meant confirming an unrelated tag, such as the NSN, settled a held NOS question. Tags cannot record "not NOS". Mitch chose on 2026-12-21 that NOS is a suggestion, not a field that asks ("Suggest, don't ask (Recommended)"). Signals at High with sources add the tag. Any others are shown only, with an Add action, and are never asked, held or blocking. NOS leaves the important-fields setting (new requirement "NOS is a suggestion").

Impact check: removed NOS from the asking fields in the design, the specs, the settings and the proposal; removed the NOS step row, the D6 answer and the two-answer requirement with its scenarios; added the rule-2 case and the suggestion's tasks. Search used: `grep -rn NOS` over the change, every match outside `notes.md` reviewed.

### Review round 19 (GPT-6.2 Sol on `ed7717d68`)

2 blocking, both fixed by one change. Adding NOS automatically at High let a High NOS with no sources through, and nothing defined how the operator removes an added NOS. NOS is now a suggestion at every level, never added automatically, the way agent tags are suggestions today. The operator's tags therefore stay the operator's.

### Review round 20 (GPT-6.2 Sol on `67f3d1d84`)

2 blocking, both fixed:

1. Search coverage applied only to Research MPNs. Examine selects the MPN and manufacturer independently, while Match searches each candidate's own pair, so two High Examine values could form a pair Match never searched. Coverage now applies to the selected pair from any stage (design D2, new scenario).
2. The NOS removal sequence had no scenario. Added: Add, remove, read again, prepare.

### Review round 21 (GPT-6.2 Sol on `e85155615`)

3 blocking, all fixed:

1. Gap fills for an existing Part conflicted: D9 accepts them automatically, but the main spec needs the operator's confirmation. They keep confirmation and are shown only until confirmed (new requirement "Existing Part gap fills still need confirmation").
2. The round-20 commit left out the task vectors for the two-candidate pair and for NOS removal, because a script stopped before the tasks edit. Both are added to tasks 1.2 and 5.1.

From now on each fix script is checked with `grep` before committing, since a partial run had committed half a fix.

### Review round 22 (GPT-6.2 Sol on `498b4cbb8`)

2 blocking, both fixed:

1. A High NSN, which becomes the `nsn:` stock tag, could be accepted and then come back after the operator removed it. This is the same class as round 19's NOS finding. The shared cause is that tags cannot record an operator's removal. The rule now covers every agent stock tag: NOS and NSN are suggestions at every level (requirement renamed "Agent tags are suggestions", new scenario).
2. The field-question budget had no requirement. Added "Field questions count toward the batch's results".

Impact check: `examineTags` gives exactly two agent tags, NOS and NSN, and both are now covered (`grep -n "tags.push" contracts/src/records-stock.ts`). Research gives no stock tags.

### Review round 23 (GPT-6.2 Sol on `08984bd49`)

1 blocking, fixed. The design listed observation readings among the values with outcomes, but the field model does not take them. Readings are evidence, not imported values: they now get no outcome, keep showing their level as today, and never block approval (design D2, new scenario).

### Review round 24 (GPT-6.2 Sol on `6fee953bb`)

2 blocking, both fixed:

1. "Any Research value SHALL be provisional" read as covering every Research value. It now says any Low Research value.
2. The field model took Examine's records and Research's identity amendments, but not Research's catalogue output: the description, parameters, datasheet and links. The model now takes that output, each value selected as Review selects it today. It is renamed `lotFields`, since it is no longer only Examine's. This is the field-model coverage class of rounds 2 and 23: the shared rule is that every value with a level enters through the one model.

Impact check: the rename was applied across `design.md` and `tasks.md` (`grep -rn examineFields` now matches only these notes). Research values reach the model through the same `applicable` checks Review uses, so values for an existing Part beyond a fill stay out, as rule 2 already says.

### Review round 25 (GPT-6.2 Sol on `db73401a1`)

2 blocking, both fixed by one rule. The model listed Research's values by name, and the list left out the Part name and wrongly included the datasheet, which has no level. The model now takes every Research value with a confidence level, so the rule is "has a level", not a list. Outputs without a level (Images outputs, Research's datasheet, notes and conflicts, and observation readings) get no outcome and keep today's handling (new requirement "Outputs without a level keep today's handling"). The over-long requirement left by round 24 is split by the same move.

### Review round 26 (GPT-6.2 Sol on `1d464d6c8`)

2 blocking, both fixed:

1. Research's type has a level but no Part field takes it. A Low type could have blocked approval with no action to settle it. Rule: a value with a level but no import target (no `candidatesOf` candidate, or not applicable to the chosen record) is shown only. It is displayed with its level and is never planned, asked, held or blocking (design D2, rule 2, new scenario).
2. The review-records gap-fill scenario still gave the datasheet a level; it now says sourced.

Rounds 23 to 26 found the same class: an agent output the field model did not place. The rule now covers every output in two tests. Does it have a level? Does it have an import target? No level means today's handling. A level and an import target mean an outcome. A level and no import target mean shown only. Any further case is a check of those two tests, not a new rule.

### Review round 27 (GPT-6.2 Sol on `1aff2904c`)

1 blocking, fixed. "Accepted and provisional values" read as covering every Low Research value, which contradicted the shown-only rule. Its first sentence now applies only to values not settled by the operator, held or shown only, matching D1's rule order.

### Review round 28 (GPT-6.2 Sol on `4818555a9`)

1 blocking, fixed. A High value that cannot be imported as given, such as a 120-character date code, still read as accepted. The requirement now lists every provisional case first, in D1's rule 5, and accepts only a High value that meets none of them. This states D1's precedence in full rather than one case at a time.

### Review round 29 (GPT-6.2 Sol on `f69592021`)

1 blocking, fixed. This build does not apply stock details: `STOCK_DETAILS_APPLIED` is false, and `bi-043-import-parity-with-cli` task 5 owns applying them. So an accepted date code would show as accepted and not be imported. Preparation now plans agent stock details only where the build applies stock details, exactly as it plans the operator's, and Review keeps today's "not applied yet" notice (design D9, new scenario). Outcomes, questions and holds are unchanged, so no delivery order between the changes is needed.

Impact check: readers of `STOCK_DETAILS_APPLIED` are `projectRecords` (`stockDetails`) and `BatchSettingsPanel`. Both already treat agent and operator details alike once agent values fill fields. The quantity is not a stock detail and is planned in both builds.

### Review round 30 (GPT-6.2 Sol on `0b708dd37`)

1 blocking, fixed. Tying agent details to the build constant would leave them out silently once `bi-043-import-parity-with-cli` task 5 makes the check per deployment and blocks where a deployment cannot apply them. Accepted agent details now share the operator's preparation path and checks, whatever those are, so they block exactly when the operator's would. Whichever change lands second adds the tests for the other's state.

Open item for `bi-043-import-parity-with-cli`: its task 5 should include agent-accepted stock details in its capability tests if BI-071 PR-B lands first.

### Review round 31 (GPT-6.2 Sol on `a09bd040b`)

1 blocking, fixed. A lot's review binds to fact bytes that hold capture's lot, not agent values. A newer output could therefore change an accepted date code without voiding the review. The lot's and Part's facts now carry the agent values they use, with their proposal IDs, added only when present (design D9, new requirement). Also added: an explicit scenario for a deployment that cannot apply stock details.

Impact check: the readers of subject bytes are `currentReviews`, dismissals (`lotDismissalFacts`, the Part's `factDigest`) and the warning dispositions. All of them now change when a used agent value changes. That is intended, because a dismissal was given against the old value. `/6` lots and lots with no used agent values keep their bytes.

### Review round 32 (GPT-6.2 Sol on `b00ead7bc`)

1 blocking, fixed. Quantity answers required a whole number, but the `Quantity` scalar allows decimals (2.5 metres of cable). Answers now use the same validation as Review's quantity edit (design D6, new scenario, task 3.3).

### Review round 33 (GPT-6.2 Sol on `68bb1c8c8`)

1 blocking, fixed. The main dedupe also covers answered questions, but a derived question leaves no row once answered. A later stage could therefore ask again about a field the operator had settled. The dedupe now also refuses while the operator's value stands (rule 1), unless the ask brings new evidence or a conflict (design D5, new scenario, task 3.3).

### Review round 34 (GPT-6.2 Sol on `8754f87ca`)

1 blocking, fixed. Once a derived question is answered, there is no stored evidence baseline. Comparing a later ask against the current model would wrongly refuse new evidence that arrived after the answer. Once the operator has given a value, an ask now passes only when it names a conflict. The operator's value is the baseline: agreeing evidence changes nothing the operator must decide. No answer state is stored (design D5, scenarios, task 3.3).

### Review round 35 (GPT-6.2 Sol on `2e0630f04`)

1 blocking, fixed. The new dedupe rule did not say it keeps today's exceptions. Previews, and asks naming the open question they replace, are still not checked (design D5, requirement, scenario, task 3.3).

### Review round 36 (GPT-6.2 Sol on `eee741996`)

1 blocking, fixed. Round 31 changed what a review's stored dependency bytes hold, but the state table had no row for them. Added a row for `manual_review.dependency_bytes` and its digest.

### Review round 37 (GPT-6.2 Sol on `a525357f8`)

1 blocking, fixed. Binding reviews to proposal IDs meant a republish with the same date code voided the review, against task 5.1. Reviews now bind to each used value's field, value and used state, not its provenance. A republish that keeps the values keeps the review (D9, state table, requirement, new scenario, task 5.1).

### Review round 38 (GPT-6.2 Sol on `cbcc38986`)

1 blocking, fixed. Research's aliases and cross-references have levels but were not in the model's inputs. This is the coverage class of rounds 23 to 26, so the fix tests the rule directly. The model's input is now every level-bearing value in the lot's current outputs. A contract test walks every registered output schema for `confidence` properties and fails if `lotFields` does not place one. Aliases and cross-references are shown only (new scenario, task 1.2).

### Review round 39 (GPT-6.2 Sol on `21724279e`)

1 blocking, fixed. A question could offer "Keep" or an alternative that the field's capture edit refuses, such as an unmappable condition or an overlong date code. Questions now offer only values that can be imported as given. Others are named in the prompt, and a typed answer the capture edit refuses is refused as invalid (design D5, requirement, scenario, task 3.3). Non-blocking, fixed: cross-references do not feed Match's search, only aliases do. A stale "list of NOS signals" in D5's option note is also removed.

### Review round 40 (GPT-6.2 Sol on `609accbdb`)

2 blocking, both fixed:

1. The condition scenario's assumption named the remaining alternative, which reads as the app's choice. An unofferable value is now never the assumption. The scenario gives a typed answer with no assumption and names both readings.
2. Filtering by D1's importability dropped identity candidates before Match settled, because importability includes search coverage. Offers now use the narrower "the field's operator edit accepts it" test, and the identity confirmation brings the search (D5, requirement, scenario, task 3.3).

### Review round 41 (GPT-6.2 Sol on `2599284ca`)

2 blocking, both fixed:

1. Naming unofferable readings in the prompt could pass the prompt's 500-character limit. They now go in a bounded `read_as` list: at most eight entries of 80 characters, counted in `FIELD_QUESTION_PROJECTION_BYTES`.
2. A typed step must have an assumption. With nothing offered, it is "Left blank until answered".

### Review round 42 (GPT-6.2 Sol on `ce6a7bd58`)

1 blocking, fixed. The assumption followed only whether the value was offered, so a held value could read "Uses 50 until answered". The assumption now follows the outcome: "Uses" only when the value is used and offered, "Held" when it is held, "Left blank" otherwise (design D5, requirement, task 3.3). Non-blocking, fixed: task 3.3 still said refused values are named in the prompt.

### Review round 43 (GPT-6.2 Sol on `73cf8c263`)

1 blocking, fixed. Round 41's "Left blank when nothing is offered" fallback contradicted round 42's rule that the assumption follows the outcome. The fallback is removed: the assumption always follows the outcome. Added a scenario and test for a held, undetermined quantity with no alternatives.

### Review round 44 (GPT-6.2 Sol on `55fc857c4`)

1 blocking, fixed. Rounds 42 to 44 found the same class: the assumption mixed the value's outcome with how the step presents it. The rule now depends only on the value. It names the agent's value when that value is used and the field's operator edit accepts it, whatever the step's shape. It says held when the value is held, and left blank otherwise. Task 3.3 tests each combination: a single value as a number step under both Low settings, an undetermined held quantity, and an unmappable provisional condition.

### Review round 45 (GPT-6.2 Sol on `ce846d6d6`)

1 blocking, fixed. For stock fields, rule 1 did not cover the operator values Review already treats as decided: cleared, unknown, or inherited from a set batch default. Rule 1 now uses `decided` from `records-stock.ts` (design D1, two scenarios, tasks 1.2 and 5.1).

### Review round 46 (GPT-6.2 Sol on `18fa9f069`)

1 blocking, fixed. Applied to tags, round 45's `decided` rule would hide the NOS and NSN suggestions after the operator removed a tag. The rule now covers only the scalar stock fields: packaging, date code and condition. Agent tags stay suggestions whatever the operator's tag selection (D1, task 1.2).

### Review round 47 (GPT-6.2 Sol on `328b5751b`)

1 blocking, fixed. The "High claim with nothing behind it" scenario used a quantity without sources, which publishing refuses. It now uses a date code, which may omit sources. From round 48, Mitch asked for reviews by an Opus subagent instead of Codex.

### Review round 48 (Opus subagent on `de8d20f2a`)

1 blocking, fixed by Mitch's decision DF-11. A provisional Research Part value, such as a Medium parameter, blocked approval, but the operator could not decline it: a spec value cannot be empty. Only fields that ask now block. Other provisional values show unconfirmed and are planned once confirmed (D8, requirement, scenario, task 5.1). This is the class of round 14: every blocker needs an operator action that clears it without importing the value.

3 non-blocking, 2 fixed:

- The setting-change scenario no longer names which refusal approval gives.
- "An unreadable MPN" now gives the manufacturer.

The third, that rule 1 does not cover Part fields, is moot under DF-11: Part fields use Review's existing `current(spec)` test.

### Review round 49 (Opus subagent on `014750308`)

1 blocking, fixed. DF-11 did not reach three design statements: the sequence-test invariant (design D9 verification), the outcome summary (D1) and preparation's reason (D9). Each now says that only provisional values in fields that ask block. Impact search: `grep -rni "provisional[^.]*block|block[^.]*provisional|confirmed before approval|confirmed at approval|unconfirmed values[^.]*block"` over the change. Matches and actions:

- design.md lines 48, 173 and 223: fixed.
- proposal.md lines 10, 50 and 89: fixed. Line 88 was also fixed.
- README.md line 113: qualified.
- README.md line 70: kept, since the brief's decision list stays as recorded.
- The approval-preparation requirements: already correct.
- tasks.md lines 160 and 168: correct.

5 non-blocking, all fixed:

1. D8 now names Examine's MPN and manufacturer. A new scenario shows that a provisional Research MPN does not block. DF-11 covers identity values chosen from Research, because those fields do not ask.
2. The proposal and brief wording now follows DF-11.
3. The popover says "Not imported unless confirmed" for provisional values in fields that do not ask (D10).
4. A lot whose Part has not been started keeps today's `part_choice_required` and Confirm all (D9).
5. A duplicate line in these notes is removed.

### Review round 50 (Opus subagent on `5c248cab8`)

1 blocking, fixed. The review-records requirement said accepted values fill an agent-made Part's spec without confirmation. D9 keeps today's Confirm all for a Part with no spec, and that rule had no requirement. New requirement "An agent-made Part starts with Confirm all", with a scenario and a 5.1 vector. "An accepted parameter" and "A doubtful Research parameter" now start from an already started Part, with the value from a later Research output.

Open item: accepted values skip confirmation only for Parts already started, or for a later Research output. The first Confirm all still confirms every proposed value. Starting a Part from accepted values alone would need provisional names and categories handled. Left for a later change, if Mitch wants it.

5 non-blocking, all fixed:

- "A Research MPN does not block" moved under "Other provisional values wait for confirmation", with a spec that has no MPN, and added to 5.1.
- The popover copy has a scenario and a task 8.1 test.
- D9's reason is reworded.
- D1's decision list is updated.
- D2's "They" is now "Other Research values".

### Review round 51 (Opus subagent on `6912da9cb`)

1 blocking, fixed by Mitch's decision DF-12. An identity answer went through `set_mpn`, which needs a Part, but a fresh agent-made lot has none until Confirm all. With Low set to hold, Research never ran, so the lot was stuck. Answer now opens Review's Part start on a Part-less lot, prefilled with the choice (D6, new requirement and scenario, task 3.3). This is the identity-answer class of rounds 3 to 5: an answer needs a write target the lot really has.

3 non-blocking, all fixed:

1. Confirm all leaves held values out, and the values it writes count as the operator's (review-records requirement, 5.1 vectors).
2. Scenarios now say whether their Part is started.
3. The sequence test gains Confirm all and Part-start events, and an invariant for Parts with no spec (task 6.1).

Impact search: `grep -n "set_mpn\|identity edit\|identity confirmation"` over the change. D6 and its requirement are updated. Other matches describe started Parts and stand.

### Review round 52 (Opus subagent on `ca67d5796`)

2 blocking, both fixed:

1. DF-12 promised "Review's existing Part start", but no form starts a Part for a lot with no Part. `PartDecision` renders only for a lot with a Part, and `start_part` is sent only by Confirm all. D6 now names a new Part-start form, with a category picker, as task 3.4 work (final display in 8.2). The requirement and its scenarios say the same.
2. No change could carry a `basis`. `CaptureEdit` now gains an optional `field_basis`, checked in `capture.service.ts` under the capture lock (tasks 1.3 and 3.4, tests in 3.3). A new scenario covers a stale start.

This is the identity-answer class of rounds 3 to 6 and 51. The rule: each answer path names a write that exists today, or says it is new and gives it a task. Impact search: `grep -n "existing\|today's" design.md` over D6. Each claim of existing behaviour was checked against `records.ts`, `capture.ts` and `RecordDetail.tsx`.

4 non-blocking, all fixed:

- D9's Confirm all wording now matches the requirement.
- The Review-confirmation requirement is scoped to lots with a Part.
- A lot linked to a Part with no spec uses `PartDecision` with `field_basis`.
- A manufacturer is drafted as a separate edit before the start.

### Review round 53 (Opus subagent on `40f6756eb`)

1 blocking, fixed. A lot linked to a Part with no spec (`add_part`) was routed to today's `PartDecision`, which cannot take an MPN or manufacturer. The scoped Review-confirmation requirement also wrongly covered it. That lot now uses the new Part-start form, which sends a `part` create with the manufacturer and `field_basis`. The requirements are rescoped by whether the Part has a spec, with a new scenario and tests in 3.3, 3.4 and 6.1. This is the same identity-answer class, under the round 52 rule.

4 non-blocking, all fixed:

1. Two scenarios now say the Part has a spec.
2. The basis holds manufacturer names, not catalogue resolution, so a draft does not change it.
3. The `field_basis` check covers both fields, refuses when either is no longer asked, has a `field_question_changed` refusal body, and loads Processing lazily.
4. The proposal's impact section and task 3's scope name the new contract, check and form.

### Review round 54 (Opus subagent on `48e2d34f8`)

1 blocking, fixed. The `field_basis` check recomputed `fieldQuestion` for both fields. But a field that is not asked has no question, so with only the MPN asked, the check either refused every answer or missed a manufacturer change. `field_basis` now carries one identity basis, both fields' values and source proposal IDs from `lotFields` plus each asked step's digest, recomputed from a fresh `lotFields` (D6, task 1.3, 3.3 vectors). This is the identity-answer class. The rule: an answer path must name a check the code can work out for every field it writes.

2 non-blocking:

1. Fixed: `recordOwnParts` runs only after `start_part`.
2. Deferred limit, Low: a Part with no spec linked to several lots. The `part` create sets the identity for every linked lot, but `field_basis` checks only the answering lot. Reaching this needs an operator Part shared across lots with different Examine identities. Owner: a follow-up issue filed at delivery if PR-B does not fix it.

### Review round 55 (Opus subagent on `07b27e27a`)

1 blocking, fixed. The client could not build the identity basis the server checks. The projections carry no manufacturer proposal ID and clip values, and the plan defined the basis two ways. A question's `basis` is now an opaque digest from one `contracts` function, `fieldBasis`. For identity questions it covers both fields. The projection carries it, the edit echoes it, and the capture check recomputes it (D5, D6, spec, tasks 1.3 and 3.3). This is the identity-answer class. Added to its rule: the token is one the client echoes, never builds.

2 non-blocking, fixed: the deferred limit is now in the design's risks with PR-B task 3.7, and `field_basis` has a single definition.

### Review round 56 (Opus subagent on `fd9f5cafe`)

No blocking findings, so the loop has converged. 4 non-blocking, all fixed as wording and doc changes after the clean round:

1. The stale-answer requirement now says the answer echoes the question's `basis`.
2. The shared-Part limit now also covers `set_mpn` on a started Part.
3. `fieldBasis` uses a small synchronous SHA-256 kept in `contracts` (64 hex characters, no package), written in task 1.3.
4. D5's "They" now names its subject.

### Follow-up check (Opus subagent on `80ccf5499`)

No blocking findings. 4 wording notes, batch-fixed under the doc-drift rule without a further round:

- why the SHA-256 is hand-written;
- known-answer vectors in RED task 1.2;
- the question requirement says it carries an opaque `basis`, and the stale-answer requirement also refuses when the field is no longer asked;
- "runs in the browser" is scoped to fixtures and tests.

## Implementation

### PR-A: the rule and the contract additions

- **2026-12-21T16:22+11:00, task 1.3. Brief entries are typed by kind.** With question figures on each fact, `ProcessingInputV7`'s inlined schema (1.55 MB on `main`, within 5% of the limit) overflowed V8's stack when its original-schema validator ran: issue lists on rejection, the deep test and the fallback if the schema rewrite fails. Examine's outputs reach it only through the brief's `identity` and `facts` entries, which were typed as every retained proposal kind. Mitch chose on 2026-12-21 to type them by what they hold: identity entries `examine-identity/2` or `research-identity/1`, facts `examine-facts/1`. Nothing agents read changes, proposals stay as published, and the inlined input is 0.62 MB with figures on every field. Rejected: stripping the material from brief proposals (breaks "as published"), listing issues from the shared validator when the original overflows (leaves the input at the edge), and dropping figures (narrows D4).
- **2026-12-21T16:22+11:00, task 1.3. `field_basis` joins `CaptureEdit` with its check.** The `FieldBasis` shape is in `contracts` now, but `CaptureEdit` gains it in task 3.4, beside the `capture.service.ts` check. Adding it in PR-A would let the server accept a basis it does not check. Tasks 1.3 and 3.4 say so.
- **2026-12-21T16:22+11:00, task 1.3. Shared helpers move into `contracts`.** `confirmedSearched` moves from Match's `correction.service.ts` into `contracts/src/identifiers.ts`, calling `partNumber` where it called `mpnKey`, its alias in `keys.ts`, so the field model and Match share one coverage rule. Review's Confirm mappings for the date code, packaging and condition become `stockFactConfirm`, and Examine's MPN and manufacturer pick becomes `examinePick`. Review keeps calling both, so the model and Review select and map one way.
- **2026-12-21T16:22+11:00, task 1.3. Rule 5's "unsearched" covers only an MPN pair.** D2 defines coverage over the selected MPN with its manufacturer. A manufacturer with no MPN before Match settles has no pair to search, so it is not "unsearched"; once Match settles it is shown only (rule 2).
- **2026-12-21T16:22+11:00, task 1.2. Vectors written after the first draft.** `lotFields` and `valueOutcome` were drafted before their vectors. Thirteen mutations were reintroduced to prove the vectors detect them. Two survived (a Medium value held under the hold setting, and an unsettled guard that turned out to be redundant): a vector was added for the first and the guard removed. The SHA-256 length's high word survives as an equivalent mutant below 512 MiB.

### PR-A pre-review impact check and adversarial pass

- **Readers.** Brief identity and facts entries are read by the brief service, the frontend's `BriefIdentities` and the session history fixtures. Pins come from `pinsOf`: Examine's identity and Research's amendments, which `identityProposals` already validates as `ExamineIdentityV2` and `ResearchIdentityV1`. The facts entry comes from `currentLotFacts`, whose query filters on `examine-facts/1`. Notes (`research/1`) are never pinned. One frontend fixture put a `bench-intake-proposal/6` into an identity entry, a state the server cannot produce; it now holds an `examine-identity/2`.
- **Siblings.** `grep -rn 'RetainedSessionProposal\b'` over `contracts/src`, `intake-server/src` and `frontend/src` finds `SessionEnvelope`'s proposal payload and the session history proposal entry (`sessions.ts`), `retainedSessionProposal` (`retained.service.ts`) and Images review (`images-review.service.ts`). Each carries whatever kind a session published, so each keeps the full union. Only the brief entries hold a fixed set.
- **Refactors.** `examineCandidates` now uses `stockFactConfirm`, and `examineValue` uses `examinePick`. The 112 records tests and the 3,470 frontend tests pass unchanged.
- **Adversarial.** Tried pinning a facts record as an identity and an identity as facts, and a facts record missing its confidence: `brief-proposals.test.ts` refuses each as `invalid_contract`, the failure a malformed retained proposal already gave. Tried a Research pick searched by MPN only and by NSN only (unsearched), a manufacturer with no MPN (not unsearched), every `decided` case for packaging, condition and date code (rule 1 wins), and a Low name (provisional, never asked). The value-outcome mutations are in the entry above. With figures on every asked field, `ProcessingInputV7` is 0.62 MB inlined; the deep validation test passes.

### PR-A review round 1 (GPT-6.2 Sol on `4dcf263cf`)

Three blocking findings, all fixed with regressions that fail on `4dcf263cf`:

- A searched pair whose manufacturer names no catalogue company was accepted, though Review refuses its edit. `Candidate` gains `unimportable`, which `lotFields` maps to `edit_refuses` on both fields; design D2 lists the case.
- On a shared draft Part, a lot could read a sibling's merged identity and so never mark its own Research amendment `shared_draft`. `lotContext` now orders the lot's own subject and Match lot first, keeping the same set; tested in both orders.
- Examine candidates naming only a type or description, and every Examine candidate once Research gave the pick, lost their levels. Examine's candidates are now alternatives whatever gives the pick, and any candidate or maker no field holds is a shown-only `candidate` field. This is the field-coverage class of rounds 23 to 26. The rule they share is that every level in the lot's current outputs is placed once; the schema walk checks paths, so each case now has a vector.

Impact check of the fixes: `grep -rn 'candidatesOf(\|\.\.\.candidate\b'` finds no reader that spreads a whole `Candidate`; Review spreads only `evidence`, and the other `candidatesOf` matches are unrelated local functions. Review's own Part record still takes the first linked lot, unchanged. The reorder keeps `partLots` the same set, so `sharedDraft` is unchanged, including for an excluded lot.

### PR-A review round 2 (GPT-6.2 Sol on `4fb83bc19`)

Two blocking findings, both the field-coverage class again: an amendment's MPN and manufacturer levels were lost once Research's catalogue choice gave the pick, and removing repeated alternatives dropped a candidate naming the shown MPN at another level. Rounds 1 and 2 both found this class, so the loop was not converging on it; Mitch was told, with the proposal below, which this commit carries.

- **Design change so the class cannot recur.** `lotFields` ends with a sweep (`otherLevels`) that walks every output it reads (the lot's current outputs and the Part's `research/1`, without the `catalogue` copy `proposalsBySubject` adds) and places each level no field or alternative holds as a shown-only `other` value. A placed value takes the level at its path and confidence that it names (case ignored, each `·` part), else the first not yet taken. This replaces round 1's candidate-only catch-all.
- **The rule tested directly.** A seeded generator test (`contracts/lot-fields-levels`, 300 runs in `ci`) draws Examine candidates with repeated and overlapping names and levels, a maker, a Research amendment with an alias, a catalogue choice and each pick source. It checks that every level has a placed value of its own, by bipartite matching. It passes at `deep` and, with the sweep removed, fails along with four scenario regressions. Two counterexamples found while writing it were faults in the test (substring matching, greedy matching).
- **The path walk stays honest.** The schema-walk test now ignores `other` fields, so a builder that stops placing a path still fails it. On its rich fixture the sweep adds only Examine's maker (a repeat of Research's manufacturer) and the amendment's two levels under a catalogue pick.

### PR-A review round 3 (GPT-6.2 Sol on `72ef42b3b`)

The read-only run refused through three resumes; a scratch `workspace-write` run reviewed after one resume and changed no file. One blocking finding, fixed: the sweep matched a value to the first level it named even if another value had taken it, so two amendments repeating an alias at one level showed it again as `other`.

- The sweep now matches placed values to levels by maximum bipartite matching, as the generator does, so the result does not depend on order. A field may take only its own proposal's levels. A value takes a level it names, or any at its path and level when it names none (a fact mapped for the record).
- The generator draws a second amendment repeating the alias and checks that the number of `other` fields equals the levels the fields' own values leave unmatched, so a repeated placement fails it. Its levels now carry paths, as the sweep's do. Writing it found two more greedy-order cases in the round-2 sweep (two candidates sharing an MPN, one also naming the manufacturer), which the matching fixes; it passes at `deep`. The new regression and the duplicate check fail on `72ef42b3b`.

### PR-A review round 4 (GPT-6.2 Sol on `8db9a7ab7`, scratch `workspace-write`)

Two blocking findings.

- **Fixed: matching could hide a candidate.** A candidate repeating the pick's MPN at the same level, with its own sources and reason, could be matched to the field the first candidate gave, so its evidence was lost. Round 4 is the fourth round on the field-coverage class, and the reviewer named the shared cause: the sweep measured which level a value could stand for, not where it came from. Every placed value now carries `origin` (`<proposal id>#<JSON pointer>`), and the sweep is a set difference over origins with no matching. The generator checks provenance: every level's origin is named, no `other` repeats a named origin, and each named origin's level and name agree with the value. The schema-walk test allows `other` only where a pick can leave a level unshown, so a builder naming a wrong origin fails it (checked by breaking the facts alternatives' origin). The new regression and the generator fail on `8db9a7ab7`; both pass at `deep`.
- **Fixed after Mitch's decision: Examine's ranked candidates and conflict.** Since round 1 the field lists Examine's other candidates as alternatives whatever gives the pick, but `conflict` comes from Review's source summary, which does not count them (Review's merged-identity candidate has no alternatives). The spec says a value conflicts when it has an alternative that is a different value, so the two disagree. Mitch chose on 2026-12-21 that a lower-ranked candidate is not a conflict. Identity fields now list Examine's other ranked candidates and maker as `candidates`, shown with their levels and offered as answers (D5), and `alternatives` holds only Research's catalogue alternatives. The review-records delta says ranked candidates are not alternatives, with a scenario, and a vector checks a searched High pick with a lower-ranked candidate is accepted.

### PR-A review round 5 (GPT-6.2 Sol on `ceb6033da`, scratch `workspace-write`)

Two blocking findings, both fixed with regressions that fail on `ceb6033da`:

- **Repeated parameter templates.** Research may give one template more than once, and `lotFields` joined each reading to Review's candidate by template, so an unmapped reading could take another's candidate and two fields shared a key. Review's parameter candidates now carry their `entry` index, which `lotFields` matches; a template given once keeps the key `parameter:template:<pk>`, and one given twice keys each reading `parameter:index:<i>`. Tested in both orders. Sibling search (`grep -n "template_pk\|template?.pk" contracts/src/records-proposed.ts contracts/src/lot-fields.ts`): Review's own `candidatesOf` and `parameterFills` also take the first reading for a repeated template. That predates this change, so it was filed as #1136 (Medium). Since fixed in PR 1347: a repeated template is one field, `parameter:template:<pk>`, whose other readings are its alternatives.
- **A kept fill confirmation.** A confirmation counted as the operator's value even after Match stopped reporting the parameter missing, where Review shows `needs_recheck`. It now counts only for a `gap_fill_unconfirmed` parameter, one Match currently finds missing.

### PR-A review round 6 (GPT-6.2 Sol on `c45e5aa42`, scratch `workspace-write`)

Two blocking findings, both fixed with regressions that fail on `c45e5aa42`:

- **An operator lot's inherited quantity.** An operator-made lot inheriting a set batch default has the operator's quantity (capture's `effectiveLotQuantity`; Review's records projection), but the model counted only the lot's own selection, so a Low Examine estimate was asked and held. `quantityGiven` now follows capture: the lot's own selection, or for a lot the operator made a default that is not unset; an agent lot never takes the default. Stock facts already followed `effectiveLotStock`, which takes defaults for every lot.
- **A gap fill on an add-stock lot.** The gap-fill rule ignored the lot's decision. Rounds 5 and 6 both found the model's gap-fill rule drifting from Review's, so the model no longer works it out: `parameterFillState` reads the lot's parameter fill from Review's own `existingPartFills`, which keeps `fill_gaps` lots, parameters Match still finds missing, and `needs_recheck` for a kept confirmation. A fill being confirmed or ready is a gap fill; a ready one is the operator's value.

### PR-A review round 7 (GPT-6.2 Sol on `9629dafcc`, scratch `workspace-write`)

Two blocking findings, both the round 5 and 6 class (the model re-deriving what Review owns), fixed with regressions that fail on `9629dafcc`:

- **A repeated template's fill.** A confirmed fill made every reading of a template Research gave twice the operator's. Review's fill takes the template's first reading (#1136), so only that reading (`ResearchValue.fills`) takes the fill state; the others are shown only.
- **An existing Part Capture does not map.** The model used the lot's Match decision whatever Capture's Part choice, where Review counts a decision only when Capture maps the Part to that Part (`targetAgrees`). `mappedExisting` now applies the same check, so both the gap fill and the identity's `existing_part` follow it. The gap-fill fixture now maps the Part, as Review needs.

Search for other rules the model re-derives (`grep -n "existingTarget\|targetAgrees\|decidedStockFact\|effectiveLotStock\|existingPartFills\|candidatesOf\|examinePick\|stockFactConfirm\|confirmedSearched" contracts/src/lot-fields.ts`): each existing-Part, stock-fact, identity-pick, mapping and search rule now calls Review's, Capture's or Match's helper; the quantity rule mirrors capture's `effectiveLotQuantity`, which lives in the server and has no `contracts` copy.

### PR-A review round 8 (fresh Claude subagent on `be7d59304`)

Codex refused through three resumes in the scratch copy; Mitch chose a fresh read-only Claude reviewer for this round and the rest of the PR. It checked each helper the model calls against Review's and Match's own calls and found no other re-derived rule.

- **Blocking, fixed: a fact Review's Confirm mapping drops.** A blank date code or condition, or a packaging kind that is blank or holds a control character, maps to nothing in Review, which shows no value, but the model placed it as provisional (and asked or held at Low), so PR-B would hold on a value the operator cannot see. Such a value now gets no field and such an alternative leaves `alternatives`; the level sweep shows each as an `other` value. Conflict still counts every alternative, as Review's does. The regression fails on `be7d59304`; a trailing newline is trimmed before the control-character check, so it uses a tab.
- **Non-blocking, fixed: stale references.** Design D1 and D2 now name `stockFactConfirm`, `examinePick` and `confirmedSearched` in `identifiers.ts`.
- **Out of scope, added to its owner.** On a shared Part, a lot with no merged identity of its own takes a sibling's Examine pick but its own question material. This is the design's deferred "A Part shared by several lots" risk, owned by PR-B task 3.7, which now names the case.

### PR-A review round 9 (fresh Claude subagent on `afe6024d2`)

One blocking finding, the same class as rounds 5 to 8 (the model re-deriving a selection Review owns), fixed:

- **The quantity Review shows.** The model placed the current facts record's quantity, but Review shows the lot's recorded estimate, and only for an agent lot inheriting it while `lotEstimate` finds it current. An operator edit stops `recordLotEstimate`, so newer facts leave the estimate withdrawn and Review shows none, while the model placed (and at High accepted) the new value. The model now places a quantity the operator has not given only when Review would show it: `inheritsEstimate` (now shared with the records projection) and `lotEstimate` current, or withdrawn for an undetermined one. Anything else falls to the sweep as `other`.
- **The fixture.** Its agent lot had no `estimated_quantity`, a state Review reads as untyped. The test helper now records the current facts quantity on an agent lot as publishing does (`handlers.service.ts` → `recordLotEstimate`), and a test that gives its own estimate keeps it. The regression (an edited lot whose recorded estimate differs) and the operator-lot case fail on `afe6024d2`.
- Design D2's Facts bullet now says how each fact is selected, and one more stale `examineValue` became `examinePick`.

Helper search extended: `grep -n "lotEstimate\|inheritsEstimate" contracts/src/lot-fields.ts contracts/src/records-projection.ts` — the model and the projection both call them.

### PR-A review round 10 (fresh Claude subagent on `ad685ff15`)

No blocking findings; the round 9 fix and every other placement were checked against Review's helpers. Three non-blocking findings, all fixed with regressions (N1 and N3 fail on `ad685ff15`):

- **N1, an existing Part read from the lot's own Match row only.** Review's existing-Part record takes an agreeing decision from any lot on the Part, and proposes no Research value for a Part Capture maps to an existing one. `mappedExisting` now takes the first agreeing decision among the Part's lots (own first), `parameterFillState` passes every agreeing decision to `existingPartFills` as Review does, and a Research value on any `set` Part is `existing_part` with or without a decision.
- **N2, the estimate fixture.** It now skips an operator-edited or retired lot, as `recordLotEstimate` does.
- **N3, the NOS conflict.** It now uses Review's exact comparison (`summariseSources`), so an alternative repeating the same signals is no conflict.
- **Out of scope:** a lot on a shared Part reads its own Research first where Review's Part record reads the first lot's. Added to the design's "A Part shared by several lots" risk (PR-B task 3.7).

### PR-A review round 11 (fresh Claude subagent on `9141ddb18`)

No blocking findings; the round 10 fixes were checked for what they newly break and nothing new was found in the rest of the change. Two wording findings, batch-fixed without another round under the doc-drift rule: the `LotContext.existing` comment now says it may be a sibling's decision, and design D1 rule 2 and the pipeline spec now say every Research value beyond a gap fill on a Part Capture maps to an existing one is shown only. The loop stops here.

### PR-B task 2: the settings

PR-A merged as `ccd7462f8` (#1134). PR-B starts on `feat/bi-071-decide-fields-from-confidence-server`.

- `low_confidence` and `important_fields` are flat fields of `AgentSettings`, as D3 names them, so the settings DTO is itself the `AgentDecisionSettingsDto` the rule takes. Migration `0083_decision_settings.sql` adds both columns with the D3 defaults and checks, and the API role's column grant on `agent_settings` names them.
- The page draft carries both as `FieldKey`s with labels, so a conflict rebase keeps this tab's change and takes another tab's, as every other field does; task 8 adds the control. A field outside the list is refused as `invalid_contract` by the update's schema, before the page's own validation.
- Implementation order: the code before the RED test, since the contract change forced every fixture first; each test was then shown to fail with its line removed (the service's save of both fields, and the draft's `FIELD_KEYS` entries).

### PR-B task 3.1: the publish refusals

- The check is `examineRecordIssues` in `contracts`, called from `publishedProposal` before anything is stored. It reads the record alone, as the requirement words it ("each field that asks … that it gives at Low or could not determine"), so material is required whether or not the operator has since given the field. The identity's Low applies to the value `examinePickEntry` selects, the selector `examinePick` and the field model now share.
- The contradiction's rule is `undetermined_contradicted`: `identity_undetermined_contradicted` is longer than an issue's 32-character rule limit. Design D4 now says so.
- The publish check landed with 3.1's tests; 3.5 keeps the answer effects.
- Fixtures that publish a doubtful field gained material: the undetermined-quantity cases in `examine-facts.integration.test.ts` and `facts-identity-sequence.integration.test.ts`. The synthetic lead and the publication test give Low candidates with no MPN or manufacturer, which select nothing, so they need none.

### PR-B task 3: `fieldQuestions`

- `fieldQuestions` (`contracts/src/field-question.ts`) works out each asked field's question from `lotFields`, with the model's values in option order (`fieldValues`: the value when determined, then candidates, then alternatives), so the answer route applies the typed value at an option's index.
- `read_as` names what the agent read: a text value as given, not the stock status Review maps it to (the condition "used" reads as "used", though its option would say "Needs attention"). In a typed step every value is named, the lone offered one included; in a choice only the values the edit refuses.
- Texts are cut by `clipText` to the limit in UTF-16 units without splitting a character, so a cut text passes both the contract's code-point limit and a unit count.
- Found while writing fixtures: PR-A's `lot-fields.contract.test.ts` gives the Examine job the lot as its subject, which the server never does (`processing_job_lead_subject_check`). The model keys proposals by their own `subject_id`, so no result depends on it; the new tests use the checked builders, which refuse it.

### PR-B task 3: field questions on the Processing snapshot

**Moved off the snapshot on 2026-12-23** (DF-13); the working-out below is unchanged.

- `ProcessingSnapshot` gains optional `field_questions`, as D5 says ("Field questions add to the Processing snapshot"). The `FieldQuestion` schemas moved into `processing.ts`, beside the snapshot, since `field-questions.ts` imports from `processing.ts` and a cycle would leave the TypeBox values undefined at load; `field-questions.ts` re-exports them.
- `processing/field-questions.service.ts` works them out for each active lot over the read's capture, Processing and Match, with the settings read once. `processingService.read` adds them when it reads sessions, and the records reader's `withProcessing` read (attention's) adds them over the Match read it already makes. Fill confirmations and media kinds are not read: in the model they change only Research's parameter fields, which never ask.
- The array is bounded at 6000 (six fields for a thousand lots); the byte budget charged at publish is the real limit (task 3.2).

### PR-B task 3: counting field questions

- Attention lists each asked field as a `field:<lot>:<field>` question item routed to the lot in Review, counts it in Processing's questions and Examine's step, and adds its lot to Needs answer. `countStageWork` takes the asked-field count for Examine's step, so the attention read and the header count them by one rule.
- The header's step counts now read a session-free Processing snapshot and the settings for each counted `/7` batch, to work out its asked fields. That is a heavier header read (at most `MAX_HEADER_BATCH_STEPS` batches); left as is unless the speed tiers show it.
- The frontend's `questionedLotIds` adds lots with an asked field to Review's Needs answer filter and Processing's questioned lots. `openQuestionsByLot` stays agent-only, because Answer in place is for the agent's questions until PR-C draws the field question.
- The attention route and the header's import part need Changes' grants, which the formed-batch fixture lacks, so the integration test reads the records reader's `withProcessing` read and the header's Processing part; `projectAttention` is covered by a unit test.

### PR-B task 3: the field-question charge

**Replaced on 2026-12-23** by a read of their own (DF-13, option b); see "PR-B task 3: field questions in their own read".

- `FIELD_QUESTION_PROJECTION_BYTES` is 10.5 KiB: the largest question `fieldQuestions` can serialize is 10,236 bytes (both 500-unit prompts, six options with 80- and 160-unit texts, eight 80-unit `read_as` entries, the assumption, the basis), at three bytes a unit. To get there, `clipText` now turns control characters into spaces and lone surrogates into U+FFFD, so no unit serializes to more than three bytes, and the assumption names the value clipped to a label's 80 units instead of 2048.
- `questionMaterialCount` (contracts) and the SQL in `selectBatchResultBytes` count the same fields: the four material facts with `question`, and each key of an identity's `questions`. `requireRoom` charges the new record's count.
- **Open decision for Mitch (DF-13): the charge caps field questions at about 36 a batch.** The budget is 384 KiB, and every retained Examine record is charged, including those a newer record replaced, as results are today. A 40-lot batch with a Low quantity on every lot would be refused `capacity_reached` partway through Examine. Options: (a) charge only each lot's latest facts and identity records, since only they project questions (helps republishes, not wide batches); (b) serve field questions in their own read with its own budget instead of on the Processing snapshot; (c) raise `SESSION_RESULT_BUDGET_BYTES` and `MAX_PROCESSING_SNAPSHOT_BYTES`; (d) a smaller worst case (shorter option details or fewer `read_as` entries). Recommended: (b), since the questions are worked out on every read and need not share the agents' result budget. The design's charge is built as written until this is decided.

### PR-B task 3: the field-answer route

- The route is Capture's, `POST /batches/:id/field-answers` with `FieldAnswer` (lot, field, basis, expected capture revision, and an option or a typed number or text), because the answer is the operator's capture edit. Under the capture lock Capture calls Processing's `fieldAnswerChange` hook (`fieldQuestionHooks`, injected beside `matchCaptureHooks`, since Capture must not import Processing). The hook works out the lot's questions again and refuses `field_question_changed` (409) with the current questions when the field is no longer asked or its basis differs. Otherwise it returns Review's Confirm change, which runs through the same effects as any capture edit (`applyEdit`: Part choices, corrections told to sessions, Match's hook, publish).
- An option stands for the model value at its index; "Keep" is index 0. A typed answer is taken only when the step is typed or a choice with `other`: a number for the quantity (the `Quantity` scalar), text for a stock field, checked by `stockFactConfirm` as Review's Confirm is. Typed packaging is a kind with seal `unknown`. Anything else is `invalid_field_answer` (422).
- The capture revision is checked as every capture edit checks it (`revision_conflict`, refresh), besides the basis.
- `ErrorDto` gains `questions` for `field_question_changed`. `stockFactConfirm` is now exported from the package.

### PR-B task 3: `field_basis` on identity edits

- `CaptureEdit.field_basis` is checked in Capture's shared `applyEdit`, under the lock and before the edit applies, through Processing's `checkFieldBasis` hook. It refuses `field_question_changed` with the lot's current questions unless the lot's MPN or manufacturer is still asked, every identity question with the given basis. `FieldBasis` moved from `processing.ts` to `capture.ts`, since `processing.ts` imports `capture.ts`.
- `confirmedIdentifiers` takes an MPN whose manufacturer is a drafted name (a key with a manufacturer and no PK), so an identity answered with a new manufacturer records the operator's correction and Match searches with the drafted name. Its other readers (`correctionStands`, `followCorrections`, the Part-choice path) now let such a correction stand while the draft names it, as with a catalogue manufacturer.

### PR-B task 3: the ask dedupe across both kinds

- `fieldAskedTwice` (`agents/tools/question-dedupe.service.ts`) runs after today's `coveringQuestion`, inside the same exceptions (a preview and a replacing ask are never checked). An ask about a lot's `identity` or `quantity` is refused as `validation_failed` with an `asked_twice` issue at `/fields` when the operator gave the field and the ask names no conflict, or when the field is asked and the ask names neither a conflict nor evidence its question's figures don't show.
- The operator's having given the field is read by the new `operatorGiven` (contracts, `lot-fields.ts`), on the model's own `operatorIdentity` and `quantityGiven`. The field's `operator` flag can't be used for this: once the operator starts the Part, `lotFields` holds no identity field, and a lot whose quantity Examine never proposed has no quantity field.
- **Behaviour change:** `handlers.service.asks.integration.test.ts` asked again with only new evidence after the operator answered the quantity, and expected a new question. Under D5's rule it is now asked twice, and only the conflict asks again; the test is updated. An ask about a Part subject is not checked against field questions, which are per lot.

### PR-B task 3: Examine's pack

- Migration `0084_examine_question_material_pack.sql` replaces only the `shared-vm-agent/4` Examine pack row; its text is `0079`'s with a new "Questions for the operator" section after the facts. It asks for material on every low or undetermined field, a prompt written for the operator, figures of what is in doubt, values given as values rather than in the prompt, undetermined MPN or manufacturer never also given, and no waiting for answers. The pin in `stage-policy.service.ts` moved from `b2c0e803…` to `69d9bf2b…`.
- The guide rows are unchanged: the pack itself carries the new instructions, and no guide section's subject changed, so the guide digest stays. D11 named both; only the pack needed it.
- Cutover: a batch sealed under the old Examine digest is refused at claim, so existing batches are removed first (`pnpm dev:wipe-batches`); stated in the PR body.

### PR-B task 3.7: the shared-Part limit

- Filed as Low known issue #1142 (Effort M), with `TODO(#1142)` at `checkFieldBasis`. Checking every linked lot's basis is out of proportion to an operator Part shared across lots with different Examine identities; the issue also carries the sibling-pick and own-Research-first gaps from PR-A rounds 8 and 10.

### PR-B task 3: field-question figures

- Migration `0085_proposal_figures.sql` adds `processing_proposal_figure` (proposal, field, index 1–5, batch, version, page, recipe digest), immutable, with the field limited to the six asking fields. The Examine lead role inserts it; the media role and the API read it.
- `publish` checks each field's figures with `resolveFigures`, as `ask` checks its own, before sealing. A refusal's path names the figure in the record (`/proposal/quantity/question/figures/0/source/page`). The figures are charged `FIGURE_PROJECTION_BYTES` each in `requireRoom` and `selectBatchResultBytes`. After the outbox append, the figures are stored and their views queued. A view the same recipe already has is reused.
- The sweep's `VIEW_REFERENCED` counts the table, so a field question's view is kept, and requeued after a removed photo, as a question's is.
- `withFieldQuestions` reads the batch's stored figure states once and passes them to `fieldQuestions`. A figure with no stored row, or whose photo was removed, is left out, as the design says. In the formed batch, removing the lot's only photo makes the record stale, so the integration test checks the requeue there, and the unit test checks the left-out rule.
- **Behaviour change in the ask dedupe:** "evidence its question's figures don't show" now reads the asked field's own record figures. Before, a question never carried figures in that read, so any evidence counted as new.
- Route: `GET /api/v1/batches/:batchId/processing/proposals/:proposalId/figures/:field/:index/:size`, on `content.proposalFigure`, mirroring the crop route. The frontend's use of it belongs to PR-C's display.
- Obligations: `content.service.ts`, `figure-renders.repository.ts`, `media/routes.ts` and `proposals.repository.ts` grew, so each has a colocated integration test now, and their gap entries are gone. The setup is shared in `tests/support/field-figures.ts`, and the LED-facts helpers moved there from the field-questions test.
- Mutations, all caught and restored from backups: dropping the sweep reference, dropping the record-figures evidence from the dedupe, and keeping removed figures.

### PR-B task 3.4: the Part-start form and the prefilled confirmation

- **DF-14 withdrawn.** I had proposed moving the minimal Part-start form and the prefilled identity confirmation to PR-C, believing nothing in PR-B could open them. Task 5.4 builds a minimal question line with Answer in PR-B, so both are built there, with 5.4, as planned.

### PR-B task 4: the facts' currentness and the identity hold

- **Currentness (D7).** One SQL fragment, `RELIED_FIELDS` in `attempts/attempt-currentness.repository.ts`, gives the fields a proposal relies on without a facts record's `quantity`. Both `fieldsSuperseded`'s read and the provisional check use it. An operator's quantity (edit, field answer, or answer to the agent's own quantity question) leaves the facts current, and the agent's open quantity question no longer makes them provisional. The examine-facts scenario that asserted the old behaviour is rewritten, and the facts sequence test checks after each `quantity` event that the lot's current facts are unchanged. A mutation dropping the exclusion fails both.
- **The hold (D8).** `matchGate` now returns `held` for full work when `identityHoldsStages` finds an MPN or manufacturer whose outcome holds stages. Identify-mode Research is exempt. Every caller already holds on `held`, and the publish refusal's wording fits.
- **Departure: how the gate gets its context.** The design said the gate reads the settings "through the reads those callers already make". None of them reads the settings or the field model, and threading the config through every gate caller reached most tool handlers, through `ok()` → `principalPending` → group delivery. So `identityHoldsStages(client, lotId)` reads under the lot's own batch: its binding from `capture_batch`, its profile from the lead input (`leadInputProfile`), and an empty channel secret. The read uses the secret only for `runner_status`, which the hold ignores.
- **Cost.** The model read takes about 200 ms. A guard query (`selectDoubtfulIdentityBatch`) skips it unless an Examine identity of the lot gave an undetermined value, or a Low one while Low values hold. Without the `holding` condition, `lot-groups-more.functional.test.ts` timed out: 1,359 gate calls at about 211 ms each. With it, about 2 ms each, and all 23 pass. A lot with an undetermined MPN or manufacturer still reads the model on every gate call (speed, non-blocking).
- **Grant.** The Examine writer role (`grantAgentWriter`) reads the Match state through the hold, and it lacked SELECT on `processing_match_answer`. Two identify tests failed because the denied read aborted the stage start. The writer now has it. The API, writer and session-worker roles are exercised by the gate, identify, Match and stage-briefs tests.
- Tests: new `match/gate.service.integration.test.ts`. A Low identity under `holding` holds both stages and their claim but not Match, the settings are read as they are, and a newer identity releases it. The operator's Part start releases a held lot. An undetermined manufacturer stops holding once Match settles clear (`identity_incomplete`). Identify-mode Research isn't held. Mutations dropping the hold, the identify exemption, or inverting the settings check each fail.
- Not separately tested: 4.2's "full mode after an identify-mode search waits while a field holds". It follows from the same gate rule, but 4.2 stays unticked until a test shows it.

### PR-B task 5: approach

The survey found that no agent value fills a record field today. A field shows capture's value, and an agent value is only a proposal the operator confirms; the quantity estimate is the one exception. Preparation (`materialize`) reads no Processing output at all. So D9 needs new inputs on both paths. Decisions the design left open:

- **One rule, one place.** `lotOutcomes(input, lotId, settings)` in `contracts/src/value-outcome.ts` pairs each `lotFields` field with its `valueOutcome`. The records projection and preparation both use it, so the two cannot disagree on a value's use.
- **The records DTO.**
  - `RecordsInput.settings` is required: a projection without the settings cannot know an outcome. The records reader moves its `readAgentSettings` before projecting.
  - An agent value that fills a field (accepted or provisional) keeps origin `step` (or `estimate` for the quantity), with `used: 'accepted' | 'provisional'`. An origin without `used` still means capture's value matches the step's.
  - Each `/7` proposed value gains `used` (accepted, provisional, held or shown) and `asked`. An accepted value that fills its field is no longer offered as a proposal.
  - The lot record's `decision` gains `field_unanswered` and `value_unconfirmed`, in that order after `part_choice_required`.
- **Quantity.** For a `/7` lot, an accepted estimate is the quantity and needs no Accept. A provisional one raises `value_unconfirmed`. `quantity_required` stays only when there is no operator quantity and no accepted or provisional estimate, for example when it is held, blank or withdrawn. A held quantity raises `field_unanswered` first.
- **Which fields fill.** Lot stock fields (packaging, date code as `batch`, condition) and the quantity fill on the lot record. On a started Part, only blank fields can fill: a spec's name and category are never blank. That leaves the description, parameters and the MPN with its manufacturer, as the `manufacturer_part` record. An unstarted Part keeps `part_choice_required`, with every value proposed (D9).
- **Fixtures.** The lot-fields contract test's fixtures move to `contracts/tests/support/lot-fields.ts`, so the projection's `/7` tests build the same checked outputs.

### PR-B task 5A: a `/7` lot's record by its outcomes

- `records-outcomes.ts` holds the record rules: fills, proposals by use, the asked lines and the two decisions. `lotOutcomes` is the one rule source, so preparation (5B) reuses it.
- **Module cycle.** `records.ts` importing `AskingFieldName` from `processing.ts` made 68 contract tests fail: the value was read before it was initialised. `ASKING_FIELDS` and `AskingFieldName` moved to `asking-fields.ts`, which `processing.ts` re-exports, so every existing import still works.
- **Settings.** The records reader reads the settings only for a `/7` batch, before projecting, and hands the same row to `withFieldQuestions`. The record and the field questions it sits beside cannot disagree.
- **Identity hold in records.** Once Match settles with a blank identity, the identity is shown only (`identity_incomplete`) and no longer held. So the lot record's identity hold is tested before Match settles, as the field model's own tests pin.
- **Between 5A and 5B,** the records projection no longer asks to Accept an accepted estimate, but preparation still raises `quantity_required` for it. 5B moves preparation to the same rule, in the same PR, and adds the two codes to the frontend's issue filter and actions (`changes/model.ts`, `operator/problem-actions.ts`).
- **Speed (non-blocking).** The records read with processing now builds the field model twice per lot: once for the records and once for the field questions. Both are pure computation over reads already made.
- Tests: `records-projection.outcomes.contract.test.ts` (12), `records-outcomes.test.ts` (7) and `records/reader.service.integration.test.ts`, which shows the read follows the saved settings. Mutations caught:
  - keeping an accepted proposal;
  - dropping the fill;
  - dropping `value_unconfirmed`;
  - filling a held estimate;
  - dropping the asked lines;
  - blocking on a field that doesn't ask;
  - the reader using default settings.

### PR-B task 5B: preparation by the same outcomes

- `lotAgentUse` and `agentIssue` (`records-outcomes.ts`) give the values a lot uses, the estimate to plan, and the blocking issue with its wording. Records and preparation both use them, so a record and its preparation cannot disagree.
- **Reads.** `lotAgentOutcomes` reads each selected lot's outcomes as Records does: the batch's current outputs, Match, every lot's confirmed fills (a shared Part's fills come from each of its lots) and the media kinds when media is on. Its config comes from `batchReadConfig`, which `identityHoldsStages` now shares.
- **The settings lock** follows `materializeWithMedia`'s `lock` flag. Read-only callers (the workspace and operator-review reads) pass `false`, so a read-only transaction never takes it. Prepare and approve take the share lock, so a save waits for them.
- **Planning.** An accepted agent quantity is planned as given. The field model decides whose quantity it is: an agent lot never takes the batch default. `field_unanswered` or `value_unconfirmed` is raised as Records raises it, and `quantity_required` stays whenever the lot has no quantity. The old "Accept or replace the estimate" issue stays only for an earlier batch, an agent lot with no outcome.
- **The review binding** is `stageInputs.agent`: the values used, each as key, text and used state, without the proposal. It is present only when there are any, so a lot with none keeps its earlier fact bytes and version.
- The frontend's issue filter lists the two codes as blocking. Their actions (opening the question or the value) come with the display, task 5.4.
- Tests: `review/media/media-material.service.integration.test.ts`.
  - An accepted estimate is planned and bound.
  - A Low estimate blocks as unconfirmed, or as unanswered under holding, and that settings change alters the review digest.
  - A settings save waits for the preparation that locked the row.
  - Mutations caught: dropping the lock, not planning the estimate, dropping the issue.
- **Not yet covered:** an end-to-end approval refused after a settings change, through the real routes. That needs the pipeline fixture in `tests/records/records-proposed.integration.test.ts` with an agent lot that takes its estimate. Task 5.2 stays unticked until it is written.

### PR-B task 5C: a Part's values by their outcomes

- **The Part's lot.** A Part's record and plan take their outcomes from its first active lot in Capture's order (`partLeadLot`), whichever lots are selected. An agent lot with no Part uses its own.
- **Unstarted Part.** Every value stays proposed. A held value is marked `used: 'held'` and left out of Confirm all (`PartInput.held`), both when starting a spec and when applying proposals to a created one.
- **Created Part.** `acceptedPartSpec` applies each accepted Research parameter the spec lacks, through the Review candidate's own `apply`, so Confirm and the plan apply a value the same way.
  - Records render the Part from that spec, marking the added parameters `used: 'accepted'` and no longer proposing them.
  - Preparation plans and reviews from a capture copy holding it (`withAgentSpecs` in `review/model.ts`), so a Part with no additions keeps its bytes.
  - An accepted value that fills nothing stays proposed as it was: a started Part's Research MPN, or any value on an unstarted Part.
- **One pairing.** `outcomeFor` pairs a proposed value or a candidate with its field, by model key, or by template for a parameter.
- **A fix before commit.** My first edit of `usedValues` cut the helpers between it and `fieldKey`. Restored from a backup and redone as targeted replacements.
- Tests:
  - four Part cases in `records-projection.outcomes.contract.test.ts`;
  - `review/model.agent-values.test.ts`: planning, issue order, a held estimate still needing a quantity, and the Part's spec with its bytes unchanged without additions.
  - Mutations caught: dropping the held filter, `acceptedPartSpec` adding nothing, keeping an accepted parameter proposed, preparation ignoring the accepted spec.
- **Task 5.2's end-to-end approval refusal after a settings change** is left to task 6's sequence test, which drives preparation and approval with settings events. A preparable lot whose values change with the settings needs a lead's custom outputs on the full pipeline fixture, and the sequence test builds that state. What it relies on is already pinned: the settings change alters the lot's review digest (5B), and approval re-derives the material and refuses a changed review.

### PR-B task 5.4 and task 3.4's Part-start form: the minimal display

- **The route had no client.** Task 3 added `POST /batches/{id}/field-answers` on the server, but the OpenAPI generator lists capture paths by hand and never got it, so there was no typed client method. Added the path to `contracts/scripts/generate.cjs` and `captureClient.answerField`.
- **One command path.** Batch's `edit` and the new `answerField` share one `commit`: one kept input and key until confirmed or definitely refused, and one set of refusal handling.
  - `captureCommandRefusal` (`frontend/src/capture/command-refusal.ts`) sorts a failure:
    - a conflict;
    - a moved-on question (`field_question_changed`): released, then Processing and the saved values are read again after the command ends, since `reloadSavedValues` does nothing while a command is pending;
    - a definite refusal: `invalid_field_answer` and `field_answers_unavailable`, with their own words, plus the shared set;
    - an unknown outcome, kept for an exact retry.
- **Records.**
  - A field an agent value fills provisionally shows "Unconfirmed".
  - The estimate's chip says it is used, or unconfirmed, and asks to accept only when it is neither.
  - Proposed values show "Unconfirmed", "Held for an answer" or "Not imported" by `used`, each with a line saying what it means.
  - `FieldQuestionLines` lists the record's asked fields. Each line shows the question's prompt, what it holds and the values it was read as. For the four answerable fields it adds the step's choices, plus a typed answer when the step takes one. MPN and manufacturer say to set them in Review.
  - Before Processing is read, a line shows that a question is open but offers no Answer.
  - RecordsStage now reads Processing when the selected record has an asked field, with or without an agent chat.
- **Found in my adversarial pass.** The server's answer mapping (`processing/field-answer.ts`) takes a typed quantity only as `number` and any other typed field only as `text`. My first form picked the kind from the step, so "Something else" on a quantity choice would always have been refused. It now picks the kind from the field, with a test.
- **Part-start form.** `PartDecision` now also serves an agent-made lot with no Part (`part:proposed:<lot>`), sending `start_part` for the record's lots, and is prefilled from Confirm all's spec: its name, and its category when observed. The Part with no spec keeps sending a `part` create.
- **Examine** needs no change for the minimal display: its field list never asks for confirmation, and its "Provisional" note shows only while a question is open. Its outcome display stays with task 8 (`LotFields`).
- Tests:
  - `RecordDetail.outcomes.test.tsx`, `FieldQuestionLines.test.tsx`, `command-refusal.test.ts`, and a `RecordsStage.reads` case reading questions with no chat.
  - Mutations caught: the Unconfirmed marker off, the changed-question code unread, and the Processing read left disabled for asked records.

### PR-B task 6: the field-outcomes sequence test, with 4.2 and 5.2

- **The test.** `tests/processing/field-outcomes-sequence.integration.test.ts` (harness `intake/field-outcomes`, four runs in CI) runs sixteen steps on a formed `/7` batch, starting from a generated Low setting.
  - **Events:** identity and facts publishes at each level, using the lead's last read so operator events land between its tool calls. Also:
    - stock-field answers with the shown or an old basis;
    - Part starts with a current or stale `field_basis`;
    - the operator's quantity, a Review confirm, Confirm all and settings saves;
    - Review's material, as preparation reads it;
    - successor claims and Research turns.
  - **After every step:**
    - the questions shown equal those worked out from a fresh `lotFieldState`;
    - no field the operator gave is asked, and every operator value is accepted;
    - the stock record's quantity use equals its fresh `valueOutcome`;
    - Records raises neither `/7` issue but the one design D8 gives.
  - **Per event:**
    - an answer or start applies only with the basis shown now;
    - an answered field becomes the operator's and stops being asked;
    - Review's material blocks each lot with exactly D8's issue, and with `quantity_required` exactly when no quantity is set or accepted;
    - no Research turn sends anything while the lot's identity holds its stages.
- **Departures from the design's event list.**
  - Match settling and the operator's answer to Match's question are not generated. Match settles once when the batch forms, and the gate test pins settling with a question still shown.
  - Identify-mode amendments are left to the gate test below.
  - Review's material stands in for preparation: the processing fixture mounts no Review routes, and a formed batch's lots never pass preparation's own checks (no Part choice).
- **Found while writing it.**
  - My first "stale" answer reused the last basis seen, which equals the current one when the question has not moved, so a server accepting any basis passed. Stale sends now use the newest basis that differs, or one never shown.
  - Runs started from the default setting rarely met a Low value under holding, so a reader ignoring the saved settings passed. Each run now starts from a generated setting.
  - Both mutations are caught now.
- **Task 4.2's last case: full mode after identify-mode Research.** Writing it showed the design's case is narrower than its wording.
  - A Research amendment's MPN and manufacturer never ask (`asks: false`), so even Low under the holding setting they are provisional and hold nothing.
  - After identify mode, only an Examine field still doubtful can hold, such as a Low manufacturer Research left in place. Undetermined ones stop holding once Match settles (D1).
  - The gate decides full mode the same way however full mode was reached, and `gate.service.integration.test.ts` pins a Low Examine identity holding it.
  - The new case in `identify.integration.test.ts` pins the transition itself: after a Low Research MPN under holding, Match leaves identify mode, and neither Research nor Images is held.
  - Building an Examine Low manufacturer into the identify fixture needs the lead's session in the `beforeMatch` hook, which is out of proportion to a path the gate test already covers.
  - I first wrote the case expecting a hold; the failure is how I found this.
- **Task 5.2's approval refusal after a settings change.** A preparable lot needs a Part choice, a location and Match's validation, which neither fixture here builds. The refusal rests on two pinned facts:
  - the settings change alters the lot's review digest (`media-material.service.integration.test.ts`);
  - preparation demands a current review for every selected subject (`current_review_required` in `prepare-selection.service.ts`, covered by `tests/processing/stage-preparation.functional.test.ts`).

### PR-B task 5.5: the flows

On `ba740a0f3` the flow evidence files passed, one file at a time:

- `tests/records/record-edits.integration.test.ts` (10)
- `src/review/manual.functional.test.ts` (10)
- `src/processing/processing-suggestions.functional.test.ts` (2)
- `src/agents/session/examine-lead.integration.test.ts` (1)
- `src/agents/session/sessions.service.functional.test.ts` (49)
- `tests/processing/stage-preparation.functional.test.ts` (35)

The frontend's `App.capture-review.feature.test.tsx` passed with the 5.4 change. The Playwright journeys (`review-apply`, `settings`) run in CI only. Task 5.2 is ticked on the evidence in the task 6 entry: the review digest's change under a settings save, and preparation's demand for a current review.

### PR-B: what task 3 still owes (audit on `ba740a0f3`)

A read-only audit compared each case listed in tasks 3.2 and 3.3 with the tests. The server and contracts are covered. What's still owed before 3.2–3.5 can be ticked:

- **Review's identity answer (3.3, 3.4): built since; see the entry above.** As first found: An MPN or manufacturer question should:

  - open the Part start (no Part, or a Part with no spec) or the identity confirmation (a started Part), prefilled with the chosen candidate;
  - send `start_part`, a `part` create with the manufacturer, or `set_mpn`, each with the question's `field_basis`;
  - change nothing until confirmed, and not search again for an identity already searched.

  Today `PartDecision` prefills only from Confirm all, sends `manufacturer: null` and no `field_basis`, and `Batch.edit` cannot send one.
- **Integration cases tested only at unit or contract level (3.2, 3.3):**
  - ~~packaging, condition and date-code answers end to end~~: added in `field-questions.service.integration.test.ts`. A packaging option sends the structured value at its index, and a date code is the lot's batch code. Each answer ends its own question and leaves the others' values as answered;
  - a Research value and a Match decision ending a question;
  - a stale basis refused for the other identity field, and for `set_mpn`;
  - MPN asked while the manufacturer is accepted, with nothing else changed;
  - a later stage's ask about an answered field, citing a newer photo;
  - `read_as` cut at its limits by `fieldQuestions` itself;
  - Processing's per-lot count in the workspace.

### PR-B task 3.3 and 3.4: Review's identity answer

- **What an MPN or manufacturer question offers.** Its line offers the candidates of both questions as buttons, plus Answer. Either opens one identity form, prefilled with the choice; nothing is sent until Confirm identity.
- **What Confirm sends**, by the lot's state (`records/identity-answer.ts`):
  - a lot with no Part: `start_part` for that lot, with the name (the lot's label) and a category picked from observed and drafted categories;
  - a Part with no spec: a `part` create with the manufacturer;
  - a started Part: `set_mpn`.
  - A lot mapped to an existing InvenTree Part takes none.
- **The basis.** `field_basis` now passes through Records' `save` to Batch's `edit`, and only the edit that sets the identity carries it.
- **A new manufacturer** is drafted when no observed company has that name, case ignored, so an agent's "lite-on" reuses Lite-On.
  - For a started Part, the draft create's `then` is the `set_mpn`: one edit.
  - For a start or a create, the draft goes alone. The start follows once the batch re-renders with it, from that render's commands.
- **Found in my adversarial pass.** My first version sent both edits from one closure. Batch's `edit` names the revision of the render it came from, so the second edit would have been refused as a conflict. The fix is the re-render step above, keyed on the revision the draft was sent from, so it also holds when the batch re-renders before the draft's save resolves.
- **Server tests added** (`field-questions.service.integration.test.ts`):
  - a lot linked to a Part with no spec takes its identity as a `part` create;
  - a started Part with no MPN takes it as `set_mpn`.
  - Each is refused as changed with a stale basis, with nothing changed, and applied with the current one, after which neither field is asked.
- **Found writing them.** Linking a lot to a Part waits for Examine's next identity (Match's binding changed), so nothing is asked until then. The test links first and identifies after, which is the order D6 describes.
- **Tests:**
  - `identity-answer.test.ts` (7);
  - `IdentityAnswer.test.tsx` (3);
  - a FieldQuestionLines check that both fields share one form;
  - a RecordsStage case that the basis reaches the edit command.
  - Mutations caught: RecordsStage dropping the basis, and the basis put on the draft edit too.
  - Batch's one-line spread of `field_basis` into the request has no test of its own.

### PR-B task 3: field questions in their own read

- **Decision (Mitch, 2026-12-23): DF-13 option (b), in PR-B.** Field questions leave the Processing snapshot for `GET /batches/:id/field-questions`, and the charge for question material and figures is removed. A 40-lot batch with a doubtful field on every lot no longer stops Examine.
- **Why no charge is needed.** A question's text all comes from a retained record, whose bytes the 384 KiB budget already counts. `MAX_FIELD_QUESTIONS_BYTES` (4 MiB) is a guard; a unit test takes the record shapes that ask the most for their bytes and checks each stays under half of it at a full budget.
- **Removed:** `FIELD_QUESTION_PROJECTION_BYTES`, `questionMaterialCount`, `ProcessingSnapshot.field_questions`, and the two additions to `selectBatchResultBytes`. The Processing read no longer reads Match or the settings, so it is as cheap as before this change.
- **Server readers.** `batchFieldQuestions` is the one source: the new read, attention (through the records reader's `fieldQuestions`) and the header's count. The answer route and the `field_basis` check still work a lot's questions out again under the lock.
- **Frontend.** `useFieldQuestions` reads only while demanded: Review and Processing › Examine for a `/7` batch, and Records while the selected record has an asked field. Its key sits under the batch's Processing key, as Match's does, so live hints, polls and the re-read after `field_question_changed` reach it.
- **Impact check.** Searched `field_questions`, `withFieldQuestions`, `questionMaterialCount` and `FIELD_QUESTION_PROJECTION_BYTES` over the source and tests: every match is changed or removed. A tab restored from session storage shows no field questions until the read lands.
- **The sequence test's generator.** Its coverage check failed twice while this was checked: no answer had taken effect. The invariants held throughout, and logging each empty answer showed the lot had nothing doubtful yet or the operator's quantity. A run now opens with doubtful facts and an answer to them, and an answer whose lot asks nothing goes to the other lot.

### PR-B task 4: an answer in words

- **Defect in my task 4 work, fixed.** D7 keeps the facts current when an operator's edit or answer *sets* the quantity. The code skipped them for any answer about it, so "About a dozen" left the lead's own number in use and told the lead nothing. `fieldsSuperseded` now takes `quantityUnset`: when the lot has no operator's quantity after the answer, its facts are stale and the lead is told, as before task 4. If the operator had already set a quantity, it stands and the facts stay current.
- **How it was missed.** Task 4 ran the facts tests but not the `stage-outputs-*` files, and CI skips the PostgreSQL tiers on a draft. Running them now found it, along with two tests that still expected the notice D7 ended: the asks file and the bulk-edit case in `stage-outputs-stale-edits`. Both now expect the lead to be told nothing.

### PR-B: merging `main` on 2026-12-23

- **Migrations renumbered** after `main`'s `0081` and `0082`: `0083_decision_settings`, `0084_examine_question_material_pack` and `0085_proposal_figures`. Their statements are unchanged. A database that ran this branch before needs resetting.
- **A clean merge dropped the review binding.** #1155 rebuilt a lot's stage-input facts from its images and fills only, so the agent values no longer entered the review: changing one would have left the lot reviewed. `model.agent-values.test.ts` caught it. The values are now bound by digest, as #1155 holds fills, and a created Part's accepted values the same way, so neither can push a full batch's facts past `MAX_REVIEW_BYTES`.

### PR-B task 3: the owed cases

The audit's remaining cases are covered, so 3.2 to 3.5 are ticked:

- **A Research value and a Match decision end a question:** `identify.integration.test.ts`. A lot whose MPN Examine could not determine is asked and held; Research identifying it, or New Part answering Match's unresolved question, ends both.
- **The basis covers both identity fields:** `field-questions.service.integration.test.ts`. With only the MPN asked, a changed manufacturer refuses the answer with nothing changed, and the current basis applies it. This is also the case of an MPN asked beside an accepted manufacturer.
- **Confirming an identity Match already searched** keeps the search's generation and state.
- **`read_as`:** each entry is cut to 80 characters. A fact names at most five values (its own and four alternatives), so the limit of eight is reached only by an identity.
- **A later stage's ask about an answered field** was already covered: in `handlers.service.asks`, Images cites new evidence, is refused, and is allowed with a conflict.
- **Processing's lot count:** `ProcessingWorkspace.pages.test.tsx`, which also shows an earlier batch never requests the read.

### PR-B: adversarial pass before review round 1

I read the whole source diff against `main` and tried each part with the inputs and orders it now accepts.

- **Found and fixed: a kept identity was saved as its label.** An option for the agent's own value reads "Keep LTST-C191KRKT", and labels are cut to 80 characters. The identity form filled in the label, so confirming would have saved "Keep …" as the MPN. A question now carries `identity`: each option's value in full, and the agent's current MPN and manufacturer. The form also starts from those, so a manufacturer nobody asked about is no longer left blank. The component fixtures had plain labels the server never sends; they now use the real shape, and a contract test pins it.
- **Tried, and held:**
  - the draft-then-start sequence across a save: Records is not keyed on the revision, so the form keeps its state, and the start uses the new render's commands;
  - `field_basis` and answers: checked under the capture lock before the edit applies, with a refusal changing nothing;
  - figure routes: the field, index and size are validated and the row is read under the batch's binding;
  - the review binding after merging `main` (see above), and answers in words (see above);
  - a batch without `/7`: no request, no questions, and the records unchanged;
  - settings changes, live hints and polls: each refreshes the questions with the rest of Processing.

### PR-B: review round 1 on `0b04fc382` (Codex, gpt-6.2-sol)

3 blocking, 0 non-blocking. All valid, all fixed.

1. **A live refresh could move an identity answer to a newer question.** The open form kept the operator's choice but read the basis from the question shown now, so the server's stale check passed. The form now holds the question it was opened on (basis, values and category). When the question shown changes, Confirm waits until the operator says they have checked their answer.
   - *Sibling, same rule:* a typed quantity or stock answer had the same gap, and is held the same way. A choice button is sent with the question it is drawn from, so it needs nothing.
   - The draft-then-start sequence keeps the held basis. If the question changes between the two, the start waits for the operator, and the draft is reused.
2. **An accepted description was dropped from a started Part.** `acceptedPartSpec` applied only parameters.
   - *Sibling, same rule:* an accepted MPN with its manufacturer was dropped too, against "the MPN shown, held on and planned is Research's, accepted". Both now fill the record and the plan. The pair goes in only when both are accepted, since one edit writes both.
   - Every other Part field: name and category are never blank; tags are shown only.
3. **An identity answer ignored Research's category.** The form now starts from the category of the Part record that offers the lot's start.

**Impact check of the fixes.** Readers of the created Part's spec with accepted values: the Records projection and `withAgentSpecs` (plan, effects, duplicate check and review digest), both through `acceptedPartSpec`. `operatorIdentity` reads the captured spec, so an agent's accepted MPN is never taken as the operator's. An accepted MPN that came from Examine through Match, not Research, was shown as the operator's; found in this check and fixed, with a test. An operator can replace an accepted description or MPN but not decline it, as D8 already says of every Part spec value: clearing one lets the accepted value fill it again. The held question is set when a form opens or typing starts, and cleared on a successful send or when the text is emptied.

### PR-B: third merge of `main`

- Eight commits, bi-072's contracts among them. The only conflict was `gaps.txt`: took main's and ran `pnpm test:obligations --update`.
- `quantityGiven` now uses main's `heldQuantity`, which states the same rule: an agent lot never takes the batch's default.
- **The deep sequence run did not finish.** On `28170f0d2` it hit its 41-minute limit after 17 of 40 sequences, on a machine also running other suites. None of the 17 failed. The remaining depth is made up with repeated `ci` runs, each with its own seeds, on the reviewed commit.

### PR-B: review round 2 on `095376eca` (Codex, gpt-6.2-sol)

2 blocking, 0 non-blocking. Both valid, both fixed.

1. **Confirm all could confirm a held manufacturer.** An MPN is proposed with its manufacturer and writes both, but only the MPN's outcome was asked. This is the same cause as round 1's dropped MPN pair, so the rule moved to one place: `outcomeFor` gives an MPN no further use than its manufacturer has. Confirm all, both kinds of Part, the accepted spec and the "used" pill all read it.
2. **Confirm all also wrote values already filling their field**, making them the operator's, so a later correction by Research could not replace them. It now leaves those out, and is not offered when nothing else is left. An unstarted Part keeps its Confirm all, which creates the spec.

**Impact check.** Searched every reader of `'mpn'` in contracts, server and frontend, and every caller of `outcomeFor`. The others read search keys, questions or stage holds, which treat the two fields separately on purpose. Confirming the MPN on its own still works while the manufacturer is held: that shows both values and is the operator's own act. Mutations caught: ignoring a held manufacturer, ignoring a provisional one, and leaving filled values in Confirm all.

### PR-B: review round 3 on `5239dfc22` (Codex, gpt-6.2-sol)

1 blocking, 0 non-blocking. Valid and fixed: **a stock record's Confirm all still wrote held and accepted values**, its quantity included.

This is the third round to find the same class, and my round 2 search missed it: I looked for readers of the MPN, not for everything that builds a Confirm all. So the class is closed by a rule, tested directly, instead of by another case.

- **The rule.** Confirm all writes only what still waits for the operator: never a held value, nor one already filling its field.
- **One place.** `leftOutOfConfirmAll` states it. Searching `confirmAll` and `confirm_all` in contracts, server and frontend finds three builders, and all three ask it: a started Part, an unstarted Part, and a stock record. The frontend only sends what the record offers.
- **The approximate mark** describes the estimate and confirms it, so in Confirm all it goes with the quantity. It is not offered while the quantity is held.
- **Tested directly.** One test for stock records and one for started Parts draw every combination of levels under both settings (162 each). They check that nothing held or accepted is written, and nothing unconfirmed is missed. Mutating the rule, or any one use of it, fails them.

**Sequence test time.** Two `ci` runs of `field-outcomes-sequence` hit the five-minute limit after 3 of 4 sequences, on a machine at a load average above 14; the same count takes about 80 seconds when it is quiet. No sequence failed. Its limit is now two minutes a sequence.

### PR-B: review round 4 on `b4126d236` (Codex, gpt-6.2-sol)

3 findings called blocking: two valid and fixed, one declined.

1. **Fixed: shared records missed accepted values.** The company or parameter template that only an accepted value uses was not listed, because shared records read the captured spec. `records-projection.ts` now works out each created Part's spec once (`specs`), and every record is read from it. I then searched every reader of a created Part's spec in contracts, server and frontend, which found two more:
   - The **Parameters matrix** read the captured spec, so an accepted parameter was missing from it. It now takes those cells from the records.
   - The **bulk edits** of a shared record rewrite captured specs, so one that only an accepted value uses would always be refused. It now has no `target`, and says to open its Part instead. An accepted parameter's own record says the same.
   - The other readers are right to use the captured spec: Capture's editors, Match's keys and `operatorIdentity`, where an agent's value must not count as the operator's.
2. **Fixed: moving to another record lost a typed answer.** Both answer forms now use `useDraft`, so they count as unsaved until the answer is saved or discarded.
   - Found with it: "I've checked my answer" took the new question's values for any field left alone. The values on screen now stay, and only the question moves on.
3. **Declined: a confirmed stock value still shows the agent's level and sources.** This is BI-070's rule, already on `main` and enforced by its review rounds 2 and 3: a confirmed value shows the same evidence as when it was proposed. The chip says where a value came from. Ownership is separate: the outcome is the operator's, nothing asks or blocks, and later agent values do not replace it.

### PR-B: review round 5 on `9da4e48e2` (Codex, gpt-6.2-sol)

2 blocking, 0 non-blocking. Both valid, both fixed.

1. **A refresh could still drop an unsaved identity answer.** The identity form sat under whichever of its two questions came first, so it was remounted when that one closed. Each answer form now has a fixed place in the list, whichever questions are open. When a question closes, an unsaved answer stays, can't be sent, and offers "Discard my answer".
   - *Sibling, same rule:* a typed quantity or stock answer was dropped when its question closed, and is kept the same way.
   - This ends the class that rounds 1, 4 and 5 found. Its rule: an unsaved answer changes only by the operator's act, whatever the question does.
2. **The plan did not keep which output gave an accepted value**, which D9 and "Accepted values reach the plan" require. Task 5.1 was ticked without it.
   - The bytes a preparation is worked out from (`dependency_bytes`, already retained and compared at approval) now hold `agentValues`: each subject's accepted values by output and stage. They are absent when there are none, so other plans keep their bytes.
   - A newer output is therefore a different plan even when it repeats the value, as D9 says, and approval asks to prepare again. The review leaves sources out, so it stays current.
   - No migration. A preparation holds at most 10 lots, so this adds a few kilobytes to a 240 KB limit.
   - The sequence test checks it at every "prepare": the plan names the output behind an accepted quantity, and only then.

### PR-B: review round 6 on `ebba75754` (Codex, gpt-6.2-sol)

2 blocking, 0 non-blocking. Both valid, both fixed.

1. **An accepted quantity lost its level and sources.** It is no longer proposed, and its field's origin named only the facts record. The `estimate` origin now carries both, and the source chip shows them. The exhaustive rule test now also checks that every agent value filling a field carries its level and sources; only the quantity failed it.
   - *Sibling:* a location's lot line called every estimate "not yet accepted". It now says so only for a pipeline that needs the Accept, says "unconfirmed" for a provisional one, and nothing for an accepted one.
   - *Left for PR-C (task 8, the display):* the Lots view's estimate texts (`DecisionPanel`, `LotObservations`) still tell the operator to accept or set the quantity.
2. **Mapping the lot's Part to an existing one hid an unsaved identity answer.** That was the last early return in the form that skipped the round 5 rule. All three were checked.

### PR-B: fourth merge of `main`

- Seven commits. Main split the session tool handlers into units; ours stay in `handlers.service.ts` and use the moved helpers. No migration clash.
- `materialize` now takes the subjects present media supports, from main; our stage inputs are unchanged.
- Main now refuses an estimate from evidence changed since the lead read it. An operator's quantity or field answer is a capture edit, not evidence, so it does not trigger that. The nine database files where the two meet pass.

### PR-B: review round 7 on `bc1ba09f0` (Codex, gpt-6.2-sol)

1 blocking, 0 non-blocking. Valid and fixed: **a Part's review ignored its unconfirmed agent values.** It bound only the accepted ones, as the spec it would be planned with. The requirement names both, for the lot and its Part. The reviewed lot's own review did go stale, so its approval was blocked; another lot sharing the Part was not told.

- A Part's review now binds its first lot's accepted and provisional values (`partAgentValues`), by the same rule as the lot's (`valueUses`), leaving out the stock item's. The outputs that gave them stay out.
- **Impact check.** Every reader gets a Part's use from `lotAgentOutcomes` through `materializeWithMedia`, so marking reviewed, reading review state, preparing and approving agree. A Part with no agent values has no entry and keeps its bytes.

**Requirement sweep before round 8.** Rounds 5 to 7 each found one sentence of the specs with no code behind it, so I read every SHALL in the change's deltas against the code and tests. One is only partly met in PR-B: "a provisional value SHALL fill its field marked unconfirmed" holds for a lot's stock record, but a *Part's* provisional value is shown in its proposed values, marked "Unconfirmed", not in its field or the Parameters table. It is not planned, blocks nothing and can be confirmed there. Task 8.2 (PR-C) owns the in-field display and now names it. The settings controls, the chip styles and Processing › Examine's lines are PR-C's by plan.

### PR-B: review round 8 on `e3f433eeb` (Codex, gpt-6.2-sol)

3 blocking, 0 non-blocking. All valid, all fixed.

1. **Choosing another candidate's MPN kept the first candidate's manufacturer**, so confirming would have saved a wrong pair. Each MPN option now carries the manufacturer read beside it (else the item's own maker), and choosing it fills both. A manufacturer the operator has chosen or typed stays. The component fixture gave both candidates one maker, which hid this; it now gives two.
2. **The same values in another order voided a review.** The values a review binds are now ordered by key, and accepted parameters go into the spec by template.
3. **Preparation raised only the held issue when a lot had both.** D8 and the requirement name both. `agentIssues` returns every issue; preparation raises them all, and a record still shows the first. Two tests pinned the old behaviour, the sequence test's invariant among them; it now expects exactly the issues the outcomes give.

**Impact check.** `agentIssues` has two callers, Records and `materialize`. `valueUses` feeds both reviews. An option's shape has two readers, the form and the contract.

### PR-B: review round 9 on `8bbdfd565` (Codex, gpt-6.2-sol)

2 findings called blocking: one valid and fixed, one declined.

1. **Fixed: a question's figure could not be fetched reliably.** The route serves one by its record, field and place, and the question gave neither the record nor the place, which shifts when a removed photo's figure is left out. Each figure now carries `proposal_id` and `index`. The route is also in the OpenAPI document, which had missed it. No screen shows these figures until PR-C.
2. **Declined: candidates with the same MPN and different makers become one MPN option.** They are one value of the MPN field and differ only by manufacturer, which is asked in the same form. Both makers are offered there, so the right pair can be chosen; a contract test now shows it. Two identical "LM317T" buttons would not be clearer.

### PR-B: fifth merge of `main`

- Three commits; only `gaps.txt` conflicted.
- Main's new `correction.service.test.ts` pinned that an MPN with a drafted manufacturer is not confirmed. That is the behaviour this change set out to replace (see the review notes on `confirmedIdentifiers`), so its expectation now follows the design.

### PR-B: review round 10 on `14b55d7d4` (Codex, gpt-6.2-sol)

2 blocking, 0 non-blocking. Both valid, both fixed.

1. **Low packaging read over two lines lost its question.** Review's Confirm mapping dropped packaging with a control character, so the field, its question and its hold went with it. An earlier round had settled this by giving a dropped value no field, which stopped a hold nobody could see but also hid the doubt. `stockFactConfirm` now treats such packaging as it treats a date code: shown, and refused with a reason. The question names what was read and takes a typed answer. Only a blank value is still dropped.
2. **Options showed no evidence.** Both forms drew the label alone. `QuestionOption` now shows an option's level, sources and reason beside its button.

**Impact check.** `stockFactConfirm` has five readers. The stock record, `valueInForce`, `lotFields` and the field answer already handle a refused date code, and the typed-answer path still refuses such packaging. No other form draws question options in Review.

### PR-B: review round 11 on `2628de3c4` (Codex, gpt-6.2-sol)

1 blocking, 0 non-blocking; valid, fixed. **The kept MPN or manufacturer gave no reason**, though the other candidates did: `identityPlace` found the candidate behind the value but took only its place. It now takes its reason too.

**Impact check.** This is round 10's second finding again, one layer down, so I checked every kind of option. Only an identity candidate has a reason in the records (design D5); a maker, a stock fact and its alternatives have a level and sources, which their options show. A field's `reason` is read only for an option's detail, which the question's basis covers.

### PR-B: review round 12 on `808e9e00d` (Codex, gpt-6.2-sol)

1 finding, called blocking; filed as #1257 (Medium), not blocking. An identity question can offer a new manufacturer's name over 100 characters, which Capture refuses. Nothing is saved and the form stays open to shorten it, and company names that long are rare. No blocking finding is left, so the loop ends here.

Three tests timed out at their limits in the local run on this commit while the machine was loaded. Each passed when its file ran alone.

### PR-B: checks before marking ready

- `field-outcomes-sequence` passed at its deep count, 40 of 40 sequences in 45 minutes, on `8bbdfd565`. The fixes since then change question text, figure addresses and packaging over two lines, none of which its generator reaches.
- The last merge of `main` brought a test that follows each refusal of a replayed Examine turn to the letter (#1242). That turn leaves packaging and condition undetermined with no question material, which this change refuses, so the test's helper now gives the material the refusal asks for.

### PR-B: the first full CI run, on `07f995e2f`

Four tests outside the files I had run locally still expected the old behaviour, or were over a limit. No product code changed.

- `facts-identity-sequence` expected every estimate to wait as a proposal. A High one is now accepted and fills the field. Its rule now checks the use, the value and the source for both levels, and passes 40 of 40 at its deep count.
- `brief-read` published an undetermined count with no question material, which `publish` now refuses.
- `stage-briefs` revoked every settings read before Start fresh. Match's gate now reads whether Low values hold, for a lot whose MPN is Low, so the test grants the read back and still expects the configuration's refusal.
- `field-questions.service.test.ts` and `synthetic-lead.removal.test.ts` were over the 2.6 s unit budget and join the others allowed under #643. The first spends its time compiling the contract schemas for the checked builders.
- The Deep workflow's credential dialog sequence ran past its time limit. This change doesn't touch it; filed as #1261.

**How it was missed.** Each round ran the database files I knew the change reached. These three read the changed behaviour through shared fixtures, and CI skips the database tiers on a draft.

### PR-B: the second full CI run, on `2faa74c99`

- Every required check passed. The Coverage job failed: unit tests ran 14% of `field-questions.service.ts`, a new file, because its reads were covered only by database tests. `field-questions.service.reads.test.ts` tests what the service decides around those reads over the shared fake batch, and takes it to 83%.
- The Deep dialog timeout (#1261) repeated.
- Sixth merge of `main`: `media/routes.integration.test.ts` was added on both sides, so this change's figure-route test is now `routes.field-figures.integration.test.ts`. The two allow lists were joined.

### Task 7: the display, approved by Mitch on 2026-12-23

Drawn on the design canvas, artboard "Unsure values" beside the confidence board, in light and dark.

- **DF-8:** the settings card and the approval check are approved as drawn. The card is "Unsure values" in Settings › Agents: "When confidence is Low" (use it, marked unconfirmed; or wait for my answer if the field is important) and "Important fields", with MPN and manufacturer fixed. The approval check lists what stops each lot in sentences, grouped by lot, each with Answer or Review values.
- **DF-9:** option A. A question is blue (the accent), a hold is orange, with two new status tokens, `hold` and `hold-weak`. Needs you stays amber.
- The light hold is `#b23a0a`, not the board's `#c2410c`, which reads 4.38:1 on its tint; the new one reads 5.07:1.

### PR-C: the display

- **A Part's provisional values fill their own fields.** The projection reads two specs: the accepted one, which shared records, Confirm all and the plan still use, and a shown one with provisional values too. A company or template only an unconfirmed value uses is therefore not listed as one the batch uses.
- **MPN and manufacturer rows.** The lot's stock item carries their questions and, since round 4, their values as `identity`. The lot's record gets a row for each while either is asked or stops approval.
- **One form answers both identity questions.** Each has its line under its own row, and the form opens under the line chosen.
- **Two saves in one go.** Answering with a manufacturer InvenTree lacks drafts it, then starts the Part. That second save waited for the page to show the first. Processing reloads on each revision, so in Examine it would have been lost. The first save's reply now gives the batch and revision the second is planned on.
- **Examine reads the batch's records** for outcomes and questions, so it can't differ from Review. It marks a value only while that very record gave the value the lot uses.
- **Examine takes one unsaved answer at a time**, since saving one reloads Processing. The others can be opened and read.
- **An identity Examine could not read** now lists its MPN or manufacturer with the reason; the list left it out before.
- **Question pictures** show for the first time: PR-B served them, but no screen used them. `QuestionFigures` takes its address as a function, so both kinds of question use it.
- **The approval check replaces part of Left out.** Prepare is disabled while a selected lot has an issue, so a refused preparation is rare. What an operator sees is Changes' "Left out" list, which gave one reason per lot. The check lists every issue there, and also when a preparation is refused. Lots only waiting for review, changed or excluded stay under Left out.
- **Journeys.** Settings' browser journey saves the new card. An unsure value from question to answer is an App feature test over the fake server: a `/7` batch in the browser fixture would need a whole Examine session inside it. The live check (task 9) covers the real path.

### PR-C: the check on a real batch

A scratch server over a `/7` batch, with one lot Examine is unsure about, was checked in light and dark. Five things differed from the approved board.

- **No italics.** The page turns off made-up italics and loaded no italic font, so unconfirmed values were upright. The two italic fonts are loaded now, which also corrects the older italic texts.
- **The wrong reason on a manufacturer.** A High manufacturer beside a Low MPN said its own confidence was Low. The two are one edit, so neither is used further than the other. A value that only waits for the other now carries `waits_on` in place of `reasons`, and its popover names it.
- **The fields sat below the proposed values,** so the questions were off the screen. They now lead the record.
- **The identity form opened under Manufacturer** when only the MPN was asked. It opens under the line chosen.
- **"Something else" with nothing to choose from.** With no options the button now reads "Check and answer".

### PR-C: my pass before round 1

- **Tried on answers:** a question that closes, changes or moves to the other identity field while an answer is typed; two unsaved answers; a refused save; an answer needing two saves, across Examine's reload; a Part that becomes an existing one with the form open.
- **Tried on values:** every pair of outcomes for an MPN and its manufacturer; a value the operator replaced since Examine gave it; a Part's unconfirmed company, template and category, none of which may be listed as used or planned.
- **Tried on the approval check:** a lot with several kinds of issue, a lot only waiting for review, an excluded lot, and an InvenTree target not yet known (from the merge of `main`).
- **Readers of the outcome,** found by searching for `outcomeFor`, `usedValues`, `agentOrigin`, `waits_on` and `reasons`: Confirm all, the catalogue choice, the projection's origins, the chip, the proposed values, the record's rows and Examine. All agree.
- **Found and fixed:** the five differences above, and those already listed under "PR-C: the display".

### PR-C: review round 1 (GPT-6.2 Sol, `ffa3dc5c4`)

Three findings, all blocking and all fixed.

1. **A refused second save lost the identity answer in Examine.** The first save reloads Processing, so the form was gone when the Part start was refused. `records/refused-answers.ts` now keeps the answer and the form mounted next takes it. It is dropped once saved, closed or discarded.
2. **Examine marked the first candidate, whichever one the lot used.** The rule that picks each identity field (`examinePickEntry`) now also says which candidate it came from, and Examine marks and asks there.
3. **Proposed values gave their reason below the chip but not in its popover,** and a proposed manufacturer showed no outcome. Both do now.

**Impact check of the fixes**

- **Same cause, found by searching for what re-keys Processing:** `Batch` reloaded everything when the server said a question had changed, which dropped any answer typed in Examine. The refusal means the batch is unchanged, so it now re-reads the questions and records and keeps the answer. The other reloads are ones the operator asks for.
- **Refused answers:** a conflict, a changed question and a lost connection on the second save each leave the answer in the new form; its next save sends the start alone, since the manufacturer is saved. Restoring a backup and discarding changes clear it.
- **Readers of `examinePickEntry`:** the publish check and `examinePick` read only the value and level. **Other uses of the source chip** all pass their reason.

### PR-C: review round 2 (GPT-6.2 Sol, `24ad182ad`)

Two findings, both blocking and both fixed.

1. **A refused identity answer vanished when both questions had closed meanwhile.** The second case in a row of an answer lost to a remount or a closing question, so the rule is now stated once: an answer not yet saved, typed or refused, is `held`, and whatever is held keeps its rows, its form and its place open until it is saved or discarded. `useIdentityQuestion` works out `held` and everything reads it. `useIdentityQuestion.test.tsx` checks the rule for every combination of screen (with and without Processing's reload), what happens to the questions between the two saves, and the second save's result.
2. **A manufacturer with doubled spaces lost its mark in Examine,** because the words shown were compared with the tidied value the lot takes. Each value now carries what the lot takes from it, as the shared rule gives it, and that is compared.

**Impact check of the fixes**

- **Readers of a held answer:** the two lines, the form, `RecordFields`' kept rows and Examine's rows. The other fields' answers live in `FieldQuestion`, which one save answers, so no reload falls inside it.
- **Set and cleared:** set by typing or by a refusal; cleared by a save, by Discard, by closing the line of an unchanged form, and by discarding all changes or loading a restored batch.
- **Readers of `picks`:** `askedBy` and `outcomeOf` only. Facts compare by proposal, not by words, so spacing can't affect them.

### PR-C: review round 3 (GPT-6.2 Sol, `cc5eb4d51`)

Two findings, both blocking and both fixed.

1. **An edited refused answer was lost when its form moved to another row.** With MPN no longer asked, the form moved under Manufacturer and took the refused answer again without the edits. The form was pinned to its row while it holds an answer (round 5 replaced this with a better fix), and sending an answer again drops the earlier refusal first. The test renders the form in rows, as Records does, which the round 2 test did not.
2. **An Examine MPN on a Part said "Not imported unless confirmed", though it blocks approval.** The screen guessed from the record's type. The projection now sets `blocks` on the value, by the same function that raises Review's issue, and no screen decides it.

**Found while recording the demo:** Examine could show a superseded identity instead of the current one, because the Processing read orders proposals by random ID while the screen took the first as newest. It now takes the current record. The server's order is #1290 (Low): it only matters between two stale records.

**Impact check of the fixes**

- **Readers of `blocks`:** `outcomeWords` alone, reached from the chip, the proposed values, the rows, the parameter table and Examine. Research's values never carry it, unless saved with a doubtful Examine manufacturer.
- **Where the form can move:** `under` is the only thing that places it. It can change only while nothing is held, when there is no answer to lose.
- **Others taking the first proposal as newest:** searched `proposals.find`, `proposals[0]` and "newest first". The Images review orders its own; nothing else does.

### PR-C: review round 4 (GPT-6.2 Sol, `153331f41`)

Two findings, one blocking and one not, with one cause and both fixed: screens read a lot's identity from its Part's proposed pair, which exists only when an MPN was read.

1. **Blocking: a maker read without its MPN showed no outcome,** in Examine or Records.
2. **Not blocking: "Review values" opened a record that didn't list the unconfirmed MPN,** since the identity rows showed only while asked.

The projection now puts the identity on the lot's stock item, from the same field model that decides its use. Records lists it while it is asked or stops approval, and an unasked one links to the Part, where it is confirmed. Examine reads the same place, and the code that searched the Part's proposals is gone.

**Impact check of the fix**

- **Readers of a lot's identity:** `fieldRows` and `outcomeOf`, both moved. The Part's own proposed values are unchanged, for Confirm and Confirm all.
- **The question's basis** names the value and proposal only, so the evidence now carried beside them changes no basis.
- **An operator's identity** gives no agent outcome, so nothing is listed.

### PR-C: review round 5 (GPT-6.2 Sol, `46433d77a`)

Two findings, both blocking and both fixed.

1. **A candidate lost its mark when Research replaced its MPN but the lot kept its manufacturer.** Examine looked only at the MPN of a candidate that gives both. Each is now looked up by its own proposal and value.
2. **Examine opened the identity form below all the identity's rows,** not under its question. It was kept there because moving it would lose what was typed, which is the cause behind the first finding of rounds 1, 2 and 3 as well: the answer lived in the form. The answer now lives in `useIdentityAnswer`, called by the list of fields, so the form is only a view of it and can sit under any row. A test moves it between rows with an answer typed.

Seen in the demo and fixed: "Confirm it on the lot’s Part" also showed beside a question that confirms both fields. It shows only when neither is asked.

**Impact check of the fixes**

- **What still remounts the list of fields:** opening another record or discarding, which the unsaved-changes guard covers, and Processing's reload after a save, which `sent-answers.ts` covers.
- **Readers of `picks`:** `askedBy`, for where to ask, and `outcomeOf`, which no longer goes through it for identity.
- **`FieldQuestion`,** checked for the same cause: a quantity a newer record no longer gives moved to a second list of rows, which would have dropped a typed answer. Examine's rows are now one list keyed by field, as Records' already were.

### PR-C: review round 6 (GPT-6.2 Sol, `a9264912d`)

One finding, blocking and fixed. A typed identity answer was kept but could not be reached in Examine when a newer identity had nothing to list, since its whole group was left out. A group now shows while it has a record, a question or an unsaved answer, for identity and facts alike.

**Everything between an unsaved answer and the screen,** checked from the inside out so that no gate is left to find:

- **The form:** shown while asked or held (round 2).
- **Its row:** listed while its field is in the record, asked or kept, in Records and Examine (rounds 2 and 5).
- **Its group in Examine:** as above.
- **Its lot in Examine:** listed while it has observations or a record. A lot loses both only by being retired or regrouped away, which ends the question. Examine lists five lots at first, which round 7 found and is fixed below.
- **The page:** leaving it is guarded as unsaved, and Processing's reload after a save is covered by `sent-answers.ts`.

### PR-C: review round 7 (GPT-6.2 Sol, `911dd6c30`)

One finding, blocking and fixed. After a refused second save, Processing's reload listed only the first five lots again, so a refused answer on a later lot was off the screen and leaving the page was not guarded. A lot with a refused answer is now always listed. Its form opens there and reports the answer as unsaved, which restores the guard.

I listed the lot's gate in round 6 but missed its limit. The other limits on the way were then searched for (`slice(`, "Show more", `LOTS_SHOWN`): Records lists every record, and nothing else in Examine cuts the lots or their fields.

Eight new files also lacked a unit test beside them, which CI's obligations check caught. Their tests were at the screens that use them. Each now has its own.

### PR-C: review round 8 (GPT-6.2 Sol, `b72e663cb`), and a redesign

One finding, blocking and fixed. Retrying a refused answer on a lot past the first five took it out of the store first, so the lot left the screen with the retry still out, and a second refusal lost the answer.

This was the seventh round to find a way to lose an identity answer, so the cases were not patched one at a time any more. **The rule they share:** an answer lasts until it is saved or discarded, whatever is on screen. **The cause:** two owners. The form held the answer and the store took it over on a refusal, with a copy each way, so each gap between the two was a case.

**The answer now has one holder at a time.** `useIdentityAnswer` holds it until Confirm. From then until it is saved or discarded `sent-answers.ts` does, retries and later edits included, and whichever form is mounted shows it from there.

| Field       | Meaning                                | Set by                              | Cleared by         | Read by                                               |
| ----------- | -------------------------------------- | ----------------------------------- | ------------------ | ----------------------------------------------------- |
| `answering` | The question as the operator opened it | Opening; "I’ve checked my answer"   | Saved or discarded | The form's starting values, and the basis sent        |
| `edits`     | What they gave over those values       | Each change; Confirm fixes them all | Saved or discarded | The form, the plan of edits, and the navigation guard |
| `makerSet`  | They gave a manufacturer themselves    | Typing or choosing one              | Saved or discarded | Choosing an MPN, which otherwise brings its own       |
| `sending`   | A save of it is out                    | Confirm                             | A refusal          | The form, which is locked, and the guard              |

**Invariant:** while an answer has edits or is being sent, its form is on screen with those values and leaving the page is guarded.

**Discards:** the form's own Discard, the batch's, loading a restored batch, and Records' "Discard changes". The last did not clear the store, so a refused answer came straight back. No round had found that; it is fixed for the lots of the record on screen.

**A seeded sequence test** (`identity-answer.sequence.test.tsx`, 10 seeds of 40 events in CI) checks the invariant through Examine itself, on the last of six lots: opening, editing, sending, accepted and refused saves on either side of the reload, changed and closed questions, reloads and discards. Six earlier defects were put back one at a time and each failed it within five seeds: the lot not listed, a refusal dropping the answer, the group gone, the form gone with its questions, a send left unguarded, and edits after a refusal kept in the form.

### PR-C: review round 9 (GPT-6.2 Sol, `ca4c9bdfd`)

One blocking finding and one not, both fixed. Neither is about the identity answer, whose redesign the round reviewed.

1. **Blocking: saving a choice could drop another field's typed answer.** A one-tap choice has nothing typed, so it was not reported while its save was out, and Examine let another answer be started that the reload then dropped. A field question is now reported as unsaved from the tap until the save is settled, which locks the others, as an identity answer already was.
2. **Not blocking: the sequence test accepted saves the server would refuse,** those whose question had changed or closed. It now accepts only what the server's basis check could, and checks the MPN, lot and basis sent.

**Every save made from Examine's fields** was checked for the same gap: a typed answer and an identity answer are reported through their saves already, and a choice was the only one that wasn't.

### PR-C: review round 10 (Claude Opus 5.6, `bf5f0be37`)

Mitch asked for Claude Opus 5.6 subagents for the reviews from here. Two findings, one blocking and one not, both fixed.

1. **Blocking: an answer given in Examine was refused whenever an agent had published since the page opened,** and the only way on dropped it. Processing keeps the capture revision it opened with, each publish that sets a quantity or forms a lot raises the server's, and the server refuses an older one before it looks at the question.
2. **Not blocking: an identity answer could only be let go by putting every field back.** The form now has "Discard my answer" beside Confirm.

**The fix for the first.** An answer is about a question, not a revision, and its basis already says which: the server checks it under the capture lock. So when a save is refused only because the batch moved on, `Batch.tsx` reads the batch, has the answer planned again on it, and sends that as a new command, up to three times. A field answer is the same answer at the new revision. An identity answer is planned from the new batch by its form (`Replan`), so a manufacturer drafted meanwhile is used and not drafted twice. The edit that only drafts a manufacturer has no basis and needs none, since it adds one and changes nothing.

If the batch keeps moving, the answer stays with a message and the next press is a new save. A save with no answer to it (network lost) has "Load current values, keep this draft" in Examine as in Records.

**Impact check of the fixes**

- **Other edits** pass no replan, so they are refused as before and their drafts are never rebased silently.
- **A question that changed or closed meanwhile** is still refused by the basis check, after the resend as before it. A Part that became an existing one can't be planned, and the answer is kept.
- **Review › Records** sends the same answers through the same paths and gains the resend.
- **Examine's reading and region corrections** have the same limit from before this change: filed as #1307.

**Tests.** The sequence test now has agents moving the server's revision on, a refused save planned again, an answer discarded at any time and current values loaded over a refused one. Two App tests cover a batch that moved on once and one that keeps moving, over a fake server with the real revision check.

### PR-C: review round 11 (Claude Opus 5.6, `39d4924d2`)

**Nothing blocking.** Three findings that weren't, all in code this change adds, so all fixed before merge:

1. **An answer planned again and then left unconfirmed could not be retried,** since the retry was compared with what was last sent and not with what the operator had asked for. The save in hand now keeps both: a press that asks the same resends exactly what was sent, under its key, except in the two cases of #1317. An App test drops the reply to the resend and retries.
2. **An MPN or manufacturer read alone said "never imported",** though it is once the other is given. The projection now says which it lacks (`waits_on`), every screen words it as D9 does, and the special case in Proposed values is gone.
3. **A comment had moved off `CaptureEdit`.** It is back.

**Impact check of the fixes**

- **Readers of `waits_on`:** `outcomeWords` only. A pair where neither is missing is unchanged.
- **The save in hand** is set in one place, planned again in one place, and cleared on a reply, a definite refusal or a reload, as before.

### PR-C: review round 12 (Claude Opus 5.6, `dd84c08ff`)

**Nothing blocking.** One finding, Low: an unchanged answer retried after a lost reply can still be refused as a different one, when it drafts a manufacturer or the batch has moved on in Review. The answer is kept and can be recovered from the page, so it is filed as #1317 and not fixed here.

### PR-C: first full CI run

The identity-answer sequence test took 38.5 s of CI's 15.9 s for a component file and ran out of its two minutes at depth. It now renders six lots and runs 10 seeds, 100 at depth, choosing the steps that edit, save and try again more often. The six defects put back in round 8 were put back again: with fewer seeds alone two of them got through, and with the new weights each fails within five. The screens' code did not change.

### PR-D: the live check found the Processing read too slow

- The check ran one batch of four photos on the real VM agents. Examine published four lots, and the batch's Processing read then slowed as Research and Images joined: its median by minute rose from 0.2 to 0.5 s with Examine alone to between 4.5 and 7.6 s five minutes later, and it then met the 10 s limit on most tries. Changes showed only loading placeholders, and two attempts to open a question, of 20 and 40 s, never got its button. The machine was also busy with other work (load 24 to 45), so the times are not a clean measure.

- Cause: `matchGate` asks `identityHoldsStages` for every lot stage that would run in full, and that check reads the whole batch (Capture, Processing, Match and settings). One Processing read asks through Start fresh's eligibility and through each session's continuation, so its cost grew with the number of sessions. Every lot in the batch had an undetermined maker, which is what makes the check read the model.

- Fix, shipped ahead of the rest of PR-D because the check could not go on without it: `readStageHolds` works a batch's holds out once for one read, and the read passes it to Start fresh's eligibility and the continuations. Claim, resume, Start and replacement still check afresh. In the regression, one lot with an undetermined maker took seven whole-batch proposal reads and now takes two.

- Still open: #1097, the brief sealed for each active grouped job on the same read. The gain on the live batch is not measured yet; that waits for the running app to have this fix.

- My pass: listed every caller of `matchGate`, `startFreshEligibility` and `readContinuations`; only reads share the holds, each for one call, so no write lands between two uses. The first version still read twice more, through `deliveryLineages`, which the new test caught. A retired lot now costs a batch read before it is ruled out, where it was ruled out first; the claims and Start fresh check for a retired lot before the gate, but group delivery does not.

### PR-D: review round 1 of the read fix (Claude Opus 5.6, `07fe4e9bc`)

- Nothing blocking. Fixed: a read now also keeps each lot's answer, since every ask ran a query over all proposals; a unit test covers the shared reader; the gate test checks two lots get their own answers; the retired-lot sentence above was too broad. Filed: #1390, that query's missing batch condition and the few separate readers in the session list and history.

- Impact of the fixes: `readStageHolds` is the only code changed. Its readers are the same reads as before, each inside one call that writes nothing, so a kept answer cannot go stale in it. A failed ask is kept too, and fails the read as it did.

### PR-D: review round 2 of the read fix (Claude Opus 5.6, `2890b4fdf`)

- Nothing blocking; merged as #1389. Its three small points went to the next PR: the field outcomes sequence test compares the shared holds with fresh ones at the end of each run (once per run, since every step would add a batch read each time), a comment was rewrapped, and the session list has its own `TODO(#1390)`.

- The first full CI run failed one integration shard before any test ran, because its database container did not start. The rerun passed.

### PR-D: the live VM check (task 9)

- **Setup.** One batch of four photos on the real VM agents, through the running app, on 2026-12-24. The settings were left as saved: Low values provisional, and quantity the only field marked important (the MPN and manufacturer always are). Inventory writes were off.

- **What Examine gave.** Four lots and eight outputs, an identity and the facts for each. 18 values carried a level: 7 High, 10 Medium, 1 Low. MPN was High on 1 of 4, quantity on 1 of 4, packaging on 3 of 4, NOS signals on 1 of 2, and the one NSN was High. Both date codes and the one condition were Medium. It left 9 values undetermined: all four manufacturers, two date codes and three conditions.

- **Material for its doubtful fields.** Every undetermined value, and the one Low value (a quantity of 150, "very rough visual estimate"), had a question with a prompt, a reason and a cropped picture. The date code and condition prompts were generic; the manufacturer and quantity ones named the lot. The two lots Research then identified no longer asked for the manufacturer. No pack wording needed changing.

- **Asking and using.** Review showed the Low quantity as unconfirmed and used it until answered. Answering 220 saved it as the operator's and closed the question. High values that the plan can use counted as settled. Before the manufacturer was answered, Changes asked for the unconfirmed Medium values that block (quantity, packaging, date code and condition) to be confirmed, naming them, on three lots. The fourth, whose Low quantity the operator had already answered, had none. All four were also blocked for a Part, a location and a target that can take stock, and the two with a Medium quantity for an exact one.

- **Answering an identity.** The manufacturer question's form started the lot's Part, and Records then showed its name, MPN and manufacturer as the operator's. Match cleared, and the lot's full Research and its Images started, finished and each published.

- **Not seen live.** The hold of an undetermined or Low identity (design D8) did not act by itself: both lots without an identity were already waiting on Match's own question. The PostgreSQL tests cover it. Low values set to hold were not tried, since that would have changed the saved settings.

- **Found.** The Processing read's cost, fixed in #1389. After it the read took 3.8 to 6.7 s on this batch with the machine busy, and once met its 10 s limit; the rest is #1097, where the measurements are. #1407: a new batch has no categories, so Research proposed one InvenTree already has, and the identity form had none to pick until one was read in by its ID.

### PR-D: review round 1 of the live check (Claude Opus 5.6, `a3ca485d8`)

- One blocking finding: the notes said Changes blocked only the lots with Medium values, when all four were blocked for other reasons too. Corrected, with the smaller overstatements in the same section. #1407 and #1097 were raised to High, since both are reached in normal use, and the open items now say where each issue came from.

- Accepted as is: the sequence test's comparison asks about each lot once and does not require a held lot; the unit test covers the repeat ask.

- My pass: read each sentence of the live check section against the saved output again, and read the answered lot's record and sessions afresh.

### PR-D: review round 2 of the live check (Claude Opus 5.6, `62771ce75`)

- Nothing blocking. Its wording points on the live check section are fixed in PR-Z.

### PR-Z: sync and archive

- The overlap check found one real difference: `main` had gained the scenario "Research gives one parameter template twice" (#1347, which fixed #1136) under the requirement this change renames. The delta now keeps it. Its warnings name other active changes to the same spec files, but none of them touched a requirement this change then added or modified.

### PR-Z: review round 1 (Claude Opus 5.6, `5d0528c17`)

- Blocking: the hold colour was "used for nothing else", but BI-072's problems use it too (#1354). The spec and delta now say it marks only what holds work or approval.

- Also fixed: "Non-blocking questions with assumptions" still called a `/7` lot's facts provisional while its quantity question is open, which this change ended, so the delta now modifies it, and BI-072's delta, which modifies the same requirement, carries the same words; #1368 and #1336 were missing from the open items; #1278 was fixed by #1397 meanwhile; two status lines.

- My pass: searched every known issue that names this change or its PRs, and the specs for other sentences about a quantity question making a proposal provisional.

### PR-Z: review round 2 (Claude Opus 5.6, `3dfdfd286`)

- Nothing blocking. Added #1331, which names neither this change nor its PRs, and each open item's origin.

## Open items

- \#1142 (Low), introduced: an identity answer on a Part shared by several lots checks only the answering lot's basis.

- \#1257 (Medium), introduced: an identity question can offer a manufacturer name too long for Capture (round 12).

- \#1290 (Low), pre-existing: the Processing read lists a job's proposals in random order; found recording PR-C's demo.

- \#1307 (Medium), pre-existing: a reading correction in Examine is refused once an agent has published; found in PR-C round 10, predates this change.

- \#1317 (Low), introduced: an unchanged answer can be refused as different when retried after a lost reply; found in PR-C round 12.

- \#1390 (Low), introduced by #1138: the doubtful-identity check decodes every proposal, and session reads repeat it.

- \#1407 (High), introduced in part: a new batch has no InvenTree categories to choose from, which the identity form (#1287) now needs.

- \#1368 (High), introduced by #1138: a plan leaves out accepted Research values in a batch with no Examine lead. Found by BI-072.

- \#1331 (High), introduced by #1138: outside its batch, the header never lists a batch whose only open work is a field question. Found by the fix for #553.

- \#1336 (Medium), introduced by #1287: a tab open since before the lot identity fields can't read a batch's records.

- \#1097 (High), introduced in part: the Processing read ran hundreds of queries before this change, and working out the holds adds one more read of the batch when a lot's identity is doubtful.

- BI-050's plan should reuse this change's provisional mechanism (DF-4); for its next plan update.

- The lead is no longer told by a stale notice when the operator sets the quantity (design D7). Owned by `bi-072-notify-sessions-of-overrides`, whose brief now lists it.
