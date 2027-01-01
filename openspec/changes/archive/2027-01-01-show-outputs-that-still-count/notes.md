# Notes

## Departures from the first rule

- "Newest" follows when an attempt took the lot, not the attempt number. Group attempts are numbered on the group's first lot.
- An amendment counts only while Match holds it. Currentness alone doesn't record that Match dropped or the operator refused one.
- An identity of markings alone replaces only markings. Taking its schema as its kind would have hidden the identity Match still uses.
- An output of a retired lot stays readable, as stale, while its attempt is current. The rule first hid it, but an existing test keeps a retired lot's history readable, and nothing is offered from it either way.

## Review

Round 1, on the change over #1687's head, found four problems, all fixed here: a confirmed fill planned from a replaced output, markings alone replacing an identity, accepted stock details losing their credit, and a run count missing from the test kit's table. A search for other code that reads staleness by itself then found `finishedIn`, fixed the same way. The Images review already followed the rule.

Round 2, on `29f756135`, found three, all fixed: a batch with no lead whose lots all wait planned none of the values Records shows, replaced markings came back once their replacement was stale, and a credit scenario overstated the rule.

Round 3, on `81c49212a`, found three. Two are fixed here: the datasheet, notice and finished-lot queries didn't ask whether the lot still has the Part an output was for, and a new test used a state the server can't produce. The third is pre-existing and left: an accepted quantity, approximate mark or stock note reads as the operator's (#1713), so the requirement now names the fields it covers.

Round 4, on `16492f466`, found five. Four are fixed: an accepted MPN and manufacturer lost their credit once Examine's identity went stale, the stock fixtures and the output limit test used states the server can't produce, and a query was written twice. The fifth is pre-existing and left: the Batches list's progress leaves out lots without a session (#1715).

Round 5, on `a08c366ce`, found four, all fixed: the same credit was lost when a newer identity replaced the accepted one, the output limit test gave several sessions one command, a builder's option went unchecked, and `records.md` described the old credit rule.

Round 6, on `42be2a868`, found three, all fixed. Rounds 4 to 6 each found another way for an accepted MPN to lose its credit, so the exceptions are gone: any identity output that Processing shows credits the pair it names, and the confirmed origins sequence now checks that rule where Research gives another value. The new tests' Examine job is the batch's, and the fake read numbers messages within each session.

Round 7, on `731a503d9`, found one and a test point, both fixed: a stale Research output took the credit before a current Examine identity, or before another lot's current one. The order is now one rule for both steps, and the sequence draws a replaced Research output and checks that it is credited only with what no current output gives. A search of every reader of retained outputs found that a Part's name had the same fault between two of its lots, now fixed with them (`currentFirst`).

Round 8, on `fae0ae76a`, found one and a test point, both fixed: a maker lost its credit when only the MPN was corrected. The two are now credited apart, an MPN still only under its maker. The sequence works out for each world which outputs give the MPN and the maker, and checks that the credit goes to one of them, a current one first, and is missing only when none does. That is the whole rule, so another case of this class fails it.

Round 9, on `7bafca38b`, found one and a test point, both fixed: Examine's MPN lost its credit once Research had refined its maker's name. Match joins an MPN and a maker from different outputs, so an MPN is now credited under any maker the lot's identity outputs name. The sequence draws amendments too.

Round 10, on `27690159a`, found four, all fixed: an accepted second candidate of Examine's lost its credit, a new test gave a job with no attempt a stale amendment, the main spec still counted a lot's replaced Research output when it decides whether Match may fill a maker, and the sequence built jobs unchecked. The credit now looks at every value an identity output names. No exception to the rule is left in the code, and the sequence draws second candidates.

Round 11, on `1e1aec53c`, found three. Two are fixed: a stale output that kept a parameter's credit still offered its alternatives, and test jobs shared an attempt. The third is pre-existing and left: a value picked from an output's alternatives reads as the operator's (#1726).

Round 12, on `06e68c5a4`, found no fault in the code. It found one line of `records.md` that round 11 had made wrong and two test fixtures, all fixed.

Round 13, on `7b90eca80`, found no fault in the code. BI-028's plan had a suggestion name its attempt, which the read doesn't give for an earlier session's output, so it now names the proposal alone. Two more tests build their jobs with the checked builder.

Round 14, on `49b59f47d`, found two. The datasheet queries, `finishedIn`, the decision notices and `keep_output` missed an output that cites a note rewritten since (pre-existing), the same cause as round 3's Part finding. Each had its own partial check, so they now share one, `readsStaleSql`, moved here from the #1604 change, with a test that fails without it. Searched for every read of `processing_proposal_stale`: the rest choose which outputs to mark stale, or read one output by ID. The second was two test lines of BI-028's plan that still refused a suggestion from a replaced attempt.

Round 15, on `2f9a27168`, found two, both from round 14's fix or a test. The shared check's own query used the alias `p`, which hid the datasheet queries' `p`, so any stale output in the database made every datasheet stale. Its aliases are now its own, and the test has an unrelated stale output beside the current one. The `keep_output` test marked an output stale by hand for a photo it didn't cite, so the operator now rewrites a note that only that output cites.

Round 16, on `36a9d5014`, found no fault in the code. The spec said a fill confirmed from a replaced output always waits for the operator again. It stands again when the newest output gives the same value, which is what the operator confirmed, so the spec now says so. The fill tests' hand-written `research/1` rows are pre-existing and noted on #1169.

Round 17, on `b79f02f41`, found nothing blocking. The design now says that Images still lets the operator confirm a stale crop.

Round 18, on `fb730cb6e`, found nothing blocking. An output that breaks its contract is now refused as damaged data before its kind is read, so the batch is skipped as unreadable and doesn't fail the whole read.

Round 19, on `1a0b31076`, found nothing blocking. The read parsed what changed in every kept output, replaced ones too, so a damaged patch in an old one could fail it. It now parses only the outputs it shows, as before this change.

## Final open items

None belongs to this change. Each has its own issue, and all are Pre-existing:

- [#1713](https://github.com/MitchReyno/InvenTree-Importer/issues/1713): an accepted quantity, approximate mark or stock note reads as the operator's.
- [#1715](https://github.com/MitchReyno/InvenTree-Importer/issues/1715): the Batches list's progress leaves out lots without a session.
- [#1726](https://github.com/MitchReyno/InvenTree-Importer/issues/1726): a value picked from an output's alternatives reads as the operator's.
