# Implementation notes

PR-A delivers the plan, the shared lookup and companies. PR-B delivers templates and category links.

## Changes to the plan

- **2026-12-30T03:58+11:00, task 1:** Records' rule for filling a maker from Match is now stricter, and `review-records` has a delta for it. Reading uncertain companies into a batch made its loose comparison pick the wrong one (round 1).

- **2026-12-30, task 2:** The design kept only links to the exact category. InvenTree also lists those of the categories above, so they are shown as inherited instead, and Research cites their template alone. Leaving them out would have hidden likely templates.

## Unexpected challenges

None.

## Decisions made during implementation

- **2026-12-30T03:45+11:00, task 1:** The company search reads InvenTree through Match's reader, not the pickers' `catalogueReader`, because that one knows companies only as suppliers.
- **2026-12-30T03:45+11:00, task 1:** The tool's `category` argument and `categories` answer were replaced, not kept beside the new ones. A running Research session is refused at its next claim anyway, since its pack changed, and nothing else reads them.

## Reviews

Scope: Research's lookups of categories and companies, through the tool, the table, the web loop and the instructions, with InvenTree reachable, unreachable, slow or answering late. Not in scope: templates and links (PR-B), Records' pickers (#1531), the supplier choice (BI-005).

Blocking: something a normal Research session or operator can reach that writes to InvenTree, cites a record the batch hasn't read, says a record is missing when InvenTree wasn't read, passes a limit, or loses what categories did before.

- **2026-12-30T03:45+11:00, impact check before the first round.** Search `rg -n "category.?lookup" -i` outside migrations and archived plans: every site is renamed. Readers of `selectAnsweredSearches`: the category mark only, now limited to category searches, so a company search named like a category can't mark it checked or taken. Tried: a maker's name that is only an ending ("Group") or only quotes; a short name with hundreds of matches; the second company read failing after the first answered; a company and a category with the same ID; a pending lookup across the migration. None gave a wrong answer.

- **Round 1**, Codex gpt-6.3-astra on `a32554b18`: 5 blocking, 1 not.
  - Records filled a maker with any company whose name starts alike, which this change makes easy to reach. Fixed with `sameCompanyName`, and by filling nothing when Research calls the maker new.
  - The plan said preparation blocks an existing name, and that Records always suggests an uncertain match. Both corrected.
  - A company name over 256 characters passed into an answer. The search now counts as not made.
  - Task 2's paired save could stop halfway at the limit. The plan now saves both in one command.
  - The sequence test joined only the last web process (Pre-existing). It now joins all.

- **2026-12-30T03:58+11:00, impact check before round 2.** `companiesAgree` is also called in Match, lot fields, notices, the sources summary and this lookup. None picks a company for a record, so they keep the loose rule. `sameCompanyName` has one caller. Tried: an ending in either name, punctuation, two companies of one name, one company read twice, an empty name.

- **Round 2**, Codex gpt-6.3-astra on the fixes above, before they were committed: 4 blocking, 1 not.
  - A supplier-only company Research chose could still be replaced by another company Match agreed with. This was round 1's class again, so the rule is now general: Records fills a maker from Match only when Research gave none.
  - The design described Records' suggestion and preparation's clash rule wrongly a second time. It now names their code instead of restating it.
  - A proposal's catalogue references aren't checked when it is published (Pre-existing). Records already refuses to use such a value, so it is not blocking here: filed as #1608.
  - The sequence test could leave reads running after a failed assertion (Pre-existing). It now always settles them.

- **2026-12-30T04:06+11:00, impact check before round 3.** Followed `own` in `mpnCandidate` through each case: no Research manufacturer, one that applies, one of another target, a supplier only and a new one. Only the first uses Match's maker. A stale proposal isn't read there, so Match's maker returns, as before this change.

- **Round 3**, Codex gpt-6.3-astra on `87d04d76a`: 3 blocking, 1 not.
  - Records looked at only the first lot's Research, so a maker Research left open on a second lot could still be filled. This is the class from rounds 1 and 2 a third time. The rule now reads every current Research output for the Part, and one test covers each kind of maker in each lot order.
  - The design promised a picker choice and a link offer without their conditions. Both now state them.
  - The new tests' batch lacked the observations its Part cites. It now keeps them, and each observation is checked against the contract.

- **2026-12-30T04:16+11:00, impact check before round 4.** The rule's inputs are now all of Research's outputs for the Part and Match's merged maker. `git grep currentOutput` lists the other readers: each picks one lot's values to show, and none fills a company. Tried: the maker on the first lot, the second lot and the only lot; no maker on either; the old rule, which fails the new test.

- **Round 4**, Codex gpt-6.3-astra on `595d0db9d`: 3 blocking, 1 not.
  - Two Research outputs for one lot could still let Match fill a maker. Four rounds have found this class, each because the rule looked at one chosen output. It is now stated over all of them: Match fills a maker only when no current output gives one. No order or count of outputs can change that.
  - When lots' outputs disagree, Records uses the first (Pre-existing, for every field, and not about Match). Filed as #1609.
  - The proposal still promised a link draft without its conditions. Fixed.
  - The tool test's company was built like a category. It now has the fields a company has.

- **2026-12-30T04:23+11:00, impact check before round 5.** `currentOutput` returns what it did, as the first of all outputs. Tried every pair of outputs (none, new, supplier only) on one lot and on two, in both orders.

- **Round 5**, Codex gpt-6.3-astra on `91833abbf`: 3 blocking, 1 not.
  - Two more statements of what Records shows were wrong in some state, as in rounds 1 to 4. The plan no longer describes behaviour this change doesn't touch: it names the code that decides, or says it is unchanged.
  - "Research output" could mean an identity amendment, whose maker is already in the merged identity. The rule now names `research/1`.
  - A company's role can change in InvenTree after the batch read it, so a search and the held record can differ. Recorded as a risk: categories have the same limit.
  - The new test built an absent manufacturer as null. It now leaves it out, and each proposal is checked against the contract.

- **2026-12-30T04:28+11:00, impact check before round 6.** Only documents, a comment and a test changed. Reread every mention of Records, Review and preparation in the change's files against the code it names.

- **Round 6**, Codex gpt-6.3-astra on `4e9f1ed69`: 3 blocking.
  - The rule covered every Research proposal, but still read only the first lot's merged maker. It is now one function, `makerFromMatch`, that reads every proposal and every lot's maker, so nothing it depends on is chosen by order.
  - An identity amendment enters the merged identity only when Match applies it. The plan now leaves that to Match.
  - A company search's total can be too low when two searches find different companies. The contract and design now say "at least". The use the agent makes of it holds: the total exceeds the results whenever the list is partial.

- **2026-12-30T04:36+11:00, impact check before round 7.** `makerFromMatch` has one caller. Its inputs are the proposals, the lots' makers and the observations, and it reads all of each. Tried makers that differ, one the batch hasn't read, and two spellings of one name, in both lot orders. A second lot that names no maker changes nothing. When the lot giving the MPN names none, none is filled, as before.

- **Round 7**, Codex gpt-6.3-astra on `f967054ce`: 2 blocking, 2 not.
  - "Acme Semiconductor" and "Acme Electronics" are different makers, but each agrees with a company named "Acme". The makers now have to agree with each other too.
  - Any 404 counted as "InvenTree has no such record", even a proxy's page. Categories had this since #1523 (Pre-existing). The lookup's readers now accept only InvenTree's own reply, for both kinds.
  - The plan for links missed that InvenTree lists every link for a category it doesn't have. Added to the design, the delta and task 2.
  - A comment still called the total exact. Fixed.

- **2026-12-30T04:46+11:00, impact check before round 8.** The lookup's readers are now built in one place, `lookupReaders`, for `main.ts` and the test's InvenTree, whose missing record now answers as the real one does. Match, the pickers and preparation keep their readers. Tried a 404 with a page, an empty object, no body, a body over the limit, another model's reply and a 503. The first version of that test passed with no clock installed, so it now checks which error it gets.

- **Round 8**, Codex gpt-6.3-astra on `9a3bf9803`: 1 blocking, 3 not, and none about the code's behaviour.
  - `stages.md` said every match is listed. It now says how a partial list shows.
  - A deleted category's link list can be over the bound, so task 2 reads the category first.
  - The test's InvenTree searched names only. It now uses the shared search the other fakes use.
  - The lookup's target type was taken from a function's parameter. It now names both targets.

- **2026-12-30T04:52+11:00, impact check before round 9.** Only documents, a type and the test's InvenTree changed. Searched the change for "every match", "all matches" and "always".

- **Round 9**, Codex gpt-6.3-astra on `4048c5ed9`: 1 blocking, 3 not.
  - The tool read the batch twice for one answer, so a record saved in between had a reference in one list and not the other (Pre-existing for categories). It now reads once per transaction, and `vocabularyPage` takes what was read.
  - The company test's fake ignored the page size. It now honours it, so a smaller page would fail the test.
  - Task 2's plan read the category before its links, which a deletion in between defeats. It now reads it after.
  - A test's answered lookup had no matches (Pre-existing). It now has them.

- **2026-12-30T04:58+11:00, impact check before round 10.** `vocabularyPage` and `heldRecords` have one caller, the tool, and no longer read the database. A page token still goes stale when the records change. Tried a record saved between the two old reads, and a page of 25 in place of 100: each fails its test.

- **Round 10**, Codex gpt-6.3-astra on `1c387d04e`: 1 blocking, 1 not.
  - A numeric category search also reads that ID, so round 7's stricter 404 could lose the search. Only reads by ID are strict now.
  - Two web-loop tests answered searches with fields missing (Pre-existing). One typed builder now makes them.

- **2026-12-30T05:06+11:00, impact check before round 11.** The strict read has two callers, a category and a company asked for by ID. No list or search uses it: companies are searched through Match's list, which reads no ID.

- **Round 11**, Codex gpt-6.3-astra on `f09513498`, after a rebase onto `cf4d0282c`: 2 blocking, 1 not.
  - The guide said never to propose a found company as new, while a failed read, a full batch or a spent limit said to. Both now say the same: propose it as new only without a reference, and name the match in the reason.
  - Two lookups at once is per web process, and processes can overlap in a restart (Pre-existing). The design now says so.
  - The wide company test held 61 rows of a 100-row page. It now fills the page.

- **2026-12-30T05:16+11:00, impact check before round 12.** The guide text changed in migration 0116, so both profiles' guide digests did too, computed from migrated rows. The section is nearly at its 1900 bytes, so task 2 needs a section of its own. The three refusals share one sentence.

- **Round 12**, Codex gpt-6.3-astra on `7c76d3f0b`: 2 blocking.
  - A read refused as full, late or failed ignored a record another session saved meanwhile (Pre-existing for categories). The tool now gives any held reference, unless InvenTree said the record is missing or holds only subcategories.
  - The guide called a company that isn't a manufacturer a supplier or customer, which the search doesn't show. It now says only what is known.

- **2026-12-30T05:23+11:00, impact check before round 13.** Checked each lookup state against a record saved meanwhile. The guide's digests were computed again.

- **Round 13**, Codex gpt-6.3-astra on `c525a44d9`: 1 blocking, 2 not.
  - Round 11's shared sentence told Research that InvenTree wasn't checked when a full batch kept back a record InvenTree had just given. That refusal now says InvenTree has it, and names its ID.
  - The sequence test never got near 60 lookups (Pre-existing). Half its seeds now start three short of it, with both kinds.
  - A test called the earlier of two records the latest (Pre-existing). Its times now agree with their order.

- **2026-12-30T05:29+11:00, impact check before round 14.** Read each refusal against what the lookup knew when it ended: InvenTree has it, hasn't it, or wasn't read. Counting only one kind towards the limit fails the sequence test.

- **Round 14**, Codex gpt-6.3-astra on `b0ccd10a6`: none blocking, 3 not. All fixed.
  - The full-batch refusal said the batch had no room, though 20 observations stay for the operator. It now says Research can add no more.
  - A numeric category search could still be lost when its read of that ID failed another way (Pre-existing). Research's search no longer makes that read.
  - Records shows the first 512 characters of a reason, so a match named late could be cut off (Pre-existing). The pack, guide and refusals now ask for it first.

- **2026-12-30T05:35+11:00, impact check before round 15.** Both profiles' pack and guide digests were computed again from migrated rows. The pickers still read the ID.

- **Round 15**, Codex gpt-6.3-astra on `29b3d2ab6`: 1 blocking, 1 not, both Pre-existing.
  - The guide said `propose_new`, which `research/1` refuses. Migration 0116 corrects it, and a test keeps every guide section free of it.
  - The tool test's answers lacked the inbox count. They have it now, and each is checked against the contract.

- **2026-12-30T05:42+11:00, impact check before round 16.** `propose_new` was in one guide section only. The guide digests were computed again.

- **Round 16**, Codex gpt-6.3-astra on `7c6c2af47`: 1 blocking, 2 not.
  - The corrected guide line covered templates too, which have no `proposed_new` (Pre-existing). It now says null for a template or mapping.
  - Capture also refuses a record when the batch is near its size limit, so the full-batch refusal now says only that Research can't add this one.
  - The tool test's refusals dropped their issues (Pre-existing). They now carry them.

- **2026-12-30T05:47+11:00, impact check before round 17.** Compared the guide section, line by line, with `ResearchV1`. The guide digests were computed again. Rebased onto #1611, which took migration 0115.

- **Round 17**, Codex gpt-6.3-astra on `832b5a1bb`: 1 blocking, 2 not, and none about the code's behaviour.
  - The delta and design didn't allow for round 12's reference saved meanwhile. They do now.
  - Round 16's shorter guide line no longer said which gaps `config_gaps` takes. It names them again.
  - Task 2's plan didn't say how a listing of links is stored. The design now gives its column, its checks and its limit.

- **2026-12-30T05:56+11:00, impact check before round 18.** The guide digests were computed again. Read the delta's failure rules against every lookup state.

- **Round 18**, Codex gpt-6.3-astra on `d728a1966`: 1 blocking, 1 not.
  - An operator's identity answer took the first company of that name, whatever its case (Pre-existing, and easier to reach now). It asks when more than one has it.
  - The state table lacked task 2's `category` column. Added.

- **2026-12-30T06:01+11:00, impact check before round 19.** Searched the frontend, contracts and server for every place that finds a company by name (`model === 'company'`, `toLowerCase() ===`, `companiesFor`, `likelyMatch`, `companiesAgree`, `sameCompanyName`). Two choose one for a record: `makerFromMatch` and `manufacturerNamed`. Both now need exactly one. `likelyMatch` only suggests, and the operator confirms.

- **Round 19**, Codex gpt-6.3-astra on `03f55b21d`: 1 blocking, 2 not.
  - An open page never took a record another session read, as a read doesn't raise the batch's revision, so an identity answer could miss the second company. The page takes such records now, also over unsaved edits. A read during the save is #1615.
  - A lookup test's match lacked fields (Pre-existing), and the tasks named a migration that has merged. Both fixed.

- **2026-12-30T06:11+11:00, impact check before round 20.** Every reader of the page's batch gets the added records: pickers list them, drafts follow field values and don't reset, and the saved snapshot keeps them. The batch stays the same object when nothing was read. The page's own reads use the same function.

- **Round 20**, Codex gpt-6.3-astra on `cc88a63f3`: 2 blocking, 1 not. All three came from round 19's page change, or were ways its copy can still lag.
  - Rounds 18 to 20 are one class: the page decides which company a name means from its own copy of the batch. Another patch there can't end it, so round 19's page change is gone, and #1615 covers the whole class.

- **2026-12-30T08:05+11:00.** #1615 is fixed first, on its own branch from main (#1617): the server checks the name under its lock. This branch is rebased on it, and its own changes for rounds 18 to 20 are dropped, code, tests and delta.
  - Impact check before round 21: no page file for identity answers differs from that branch. The one other place that finds a company by name is "Use Research's part" (#1616).

- **Round 21**, Codex gpt-6.3-astra on `102904cf4`: none blocking, 1 not. #1616 was listed as pre-existing though this change makes it easier to reach. Relabelled.

### Task 2

Scope: Research's lookups of templates and category links, and what they share with the other kinds: the tool, the table, the web loop, the paired save and the instructions. Not in scope: Records' pickers (#1531), adding links to InvenTree, and companies as task 1 left them.

Blocking: as for task 1, and also a link saved without its template in the batch, or a template no Part can use given as one to cite.

- **2026-12-30, impact check before the first round.** Readers of the lookup table: `selectAnsweredSearches` still counts category searches only. Callers of `captures.observe`: the operator's read keeps its behaviour, and only the lookup uses `observeMissing`, which now also spares categories and companies a second observation when someone read them meanwhile. `decodeMatchListPage`, `list` and `heldParameters` share the one list reader, with the same completeness rule for links. Tried: a held link with no template or a disabled one, an operator's read between the request and the save, a pair with one place left, a repeated lookup, a missing category (every link is listed) with a readable and an unreadable list, 26 and 100 links, an inherited link, a link deleted between the reads, and each argument combined with another. Found by the tests: the runner's grant lacked the new column.

- **Round 1**, Codex gpt-6.3-astra on `c30c90916`: 3 blocking, 2 not. All fixed.
  - The vocabulary and brief still gave a reference to a template no Part can use, once the operator had read it (Pre-existing, but it now contradicted the search). `catalogueVocabulary` leaves it out by the latest read, as it does a parent-only category.
  - A renamed template read again was dropped in favour of the old read, which preparation then refuses as changed. The name and path now count too.
  - The guide said two templates can share a name. InvenTree refuses that, whatever the case. Removed.
  - A template for another model was reported as unread when asked for by ID. It is now read as Match reads lists, and refused as unusable.
  - A test's inherited link belonged to the listed category. It now belongs to the one above.

- **2026-12-30, impact check before round 2.** Readers of `catalogueVocabulary`: the brief, the vocabulary pages and the tool's held records, and all three now follow one rule, `usableForParts`, which `validatePartSpec` uses too. Searched `heldAsRead`, `usableForParts` and `link(` for other callers: none. A record asked for by ID that the batch already holds is still given without a new read, as the design's risks say. Both profiles' digests were computed again.

- **Round 2**, Codex gpt-6.3-astra on `728d4f074`: 1 blocking, 1 not. Both fixed.
  - A template enabled after the batch read it kept its earlier, disabled read in the vocabulary. This is round 1's first finding again, so the rule is now stated once: a read is given to cite only when it, and the record's latest read, are of something a Part can use. It covers categories that hold only subcategories too.
  - A test gave two templates one name.

- **2026-12-30, impact check before round 3.** Tried every order of two reads for both kinds. Other places that pick a held read take the latest from this same list.

- **Round 3**, Codex gpt-6.3-astra on `7230dab64`: 2 blocking, 2 not. All fixed.
  - A search could mark a template unusable and still list the batch's earlier read of it beside that. The same answer now leaves it out, for categories too. Asked for by ID, the batch's record is still given: a held record can be out of date, as the design's risks already said of companies and now say of all three kinds.
  - `stages.md` promised both references for an inherited link.
  - The owned mock listed links without their template, which InvenTree always gives, so a listing against it failed.
  - Two fixtures had results InvenTree can't give.

- **2026-12-30, impact check before round 4.** A page token is made from the whole list, before anything is left out, so later pages still continue. Of the mock's other link reads, only the list lacked the template.

- **Round 4**, Codex gpt-6.3-astra on `0332f9708`: 3 blocking, 1 not. All fixed.
  - A search's second page could still give what its first left out, and a listing could pair a link's old reference with the reference of the template it is to now.
  - Rounds 1 to 4 kept finding one class: a reference to a read that no longer matches InvenTree. The rule is now one function, `agrees`: an answer gives a reference only where the batch's read agrees with InvenTree's match in that answer. It covers results, the batch's list and its later pages, for all four kinds. The vocabulary gives each record once, as last read, and asking for a record by ID always reads InvenTree again, where BI-087 returned the held one unread.
  - The fixture README still said link rows have no template. Two tests shared a copied helper.

- **2026-12-30, impact check before round 5.** Searched every place that gives a vocabulary reference: the brief, `vocabularyPage`, `searched` and `heldRecord`. The brief reads no InvenTree, so it shows the last read. Tried for each kind: unchanged, renamed or moved, made unusable, gone, no room for the new read, InvenTree down, and no lookups left. A page token holds at most 25 places in a list of at most 100, so it stays under its 512 characters.

- **Round 5**, Codex gpt-6.3-astra on `4b01cd0b9`: 3 blocking, 1 not. All fixed. All three were exceptions to round 4's rule.
  - A link agreed by its template alone. Its category counts too.
  - Asked for by ID, the batch's record was still given when InvenTree couldn't be read or the batch was full, though a link's first read may have shown it had changed. Now only a read that succeeded gives a reference, with no exception. The batch's own list, by `kind` alone, asks InvenTree nothing and still gives what it holds, and the refusal says so.
  - Tests had reads that succeeded with no observation, which the table refuses.

- **2026-12-30, impact check before round 6.** `heldRecord` now has one caller, after a read that succeeded. Every other end of a lookup is refused, so no partial result can matter. Checked the refusals' wording for all four kinds, and that `kind` alone makes no lookup.

- **Round 6**, Codex gpt-6.3-astra on `d9c2aa302`: 3 blocking, 1 not. All fixed.
  - A read by ID gave the batch's latest read of the record, not the one the lookup made. It now gives the observation the lookup settled with.
  - A web process that stopped between saving and settling left its replacement the first save's answer, though InvenTree had changed. The command's key now binds everything read, so a changed repeat is refused and the lookup counts as unread.
  - The design and delta still promised a record another session read during a lookup that timed out. The digest comments left out migration 0117.
  - What remains of the class is an InvenTree edit inside a lookup's own seconds. That is a limit in the design's risks, not a blocking case from here on: no read can rule it out, and preparation checks again.

- **2026-12-30, impact check before round 7.** `observe` keeps its key, as the operator's repeat should answer with the first read. Lookups are the only caller of `observeMissing`, each under its own key. Searched the change's documents for every promise of a held record after a failed lookup: two, both corrected.

- **Round 7**, Codex gpt-6.3-astra on `5e5511b8b`: 2 blocking, 1 not. All fixed, by making each rule positive rather than adding a case.
  - A link read by ID gave its template as last read, which could be an operator's slower one. The lookup now stores both observations it settled with (`template_observation_id`), and the answer is those two.
  - A search by a record's old name found nothing in InvenTree and still listed the batch's read of it. A search InvenTree answered now lists only records one of its matches confirms. So that list has at most 25 entries and no later page, and the page token is as it was on `main`.
  - The catalogue fixture found a category's parents by its path. It now has them by `parent`, as InvenTree does.

- **2026-12-30, impact check before round 8.** Every place a reference is given, by search for `reference` in `vocabulary-tool.service.ts`: by ID (the lookup's own observations), a match (`agrees`), the list beside a search (`unconfirmed`), and a listing's template (`agrees`). The brief and a list read without a search ask InvenTree nothing. A search that InvenTree didn't answer still lists all the batch has. Changed the readers of `observeMissing`'s answer, now one observation for each read. The runner can't set the new column.

- **Round 8**, Codex gpt-6.3-astra on `da550eafb`: 1 blocking, 1 not. Both fixed.
  - A template whose model changed from any to Parts still agreed, and preparation would have refused it. Agreement had compared chosen fields. It now covers every field preparation compares, which adds a company's supplier role and a category's own name too.
  - The catalogue fixture listed templates and companies in its own order, not by name.

- **2026-12-30, impact check before round 9.** Compared `agrees` with what `prepare-selection.service.ts` compares (label and the whole mapping), kind by kind. A link's label is made from its category and template, so comparing those two is enough. `MatchCompany` gains `is_supplier`, which every recorded company row has. Searched for its readers: the clash check and the lookup, and neither stores a row whole.

- **Round 9**, Codex gpt-6.3-astra on `ed6097722`, after main was merged in: 2 blocking, both in the documents. The delta said every answer InvenTree was asked for followed the rule, though a search it didn't answer lists the batch's records as last read. The design said preparation refuses all that changed, though it accepts a category that only moved. Both corrected. No code changed but a comment.

- **2026-12-30, impact check before round 10.** Read every sentence about references in the delta, the design's D4, D5 and risks, `stages.md` and the tool's comments against `unconfirmed`, `agrees`, `lookedUp` and `prepare-selection.service.ts`.

- **Round 10**, Codex gpt-6.3-astra on `4983bf6f5`: none blocking, 2 not. Both fixed. A template with a blank model, which InvenTree hasn't been seen to send, counted as one for any model and now counts as unusable. The listing's test replies are now typed as the readers' own.

- **2026-12-30, impact check before round 11.** `model_type` is read by `usableForParts` and the saved mapping only. Blank units still mean none.

- **Round 11**, Codex gpt-6.3-astra on `80dde7170`: 1 blocking, 1 not. Both fixed. A list that repeated one record in place of another was given as complete. Every search and listing now refuses one, for all four kinds, and says InvenTree wasn't searched. A test category had an inherited link and no parent.

- **2026-12-30, impact check before round 12.** The company search joins two reads and already drops a company both have, so only a repeat within one read is refused.

- **Round 12**, Codex gpt-6.3-astra on `f15d11d18`: 1 blocking, 1 not. Both fixed. Joining a company search's two reads hid a repeat in the second. Each page InvenTree gives is now checked before anything is done with it. The listing's reader already refused a repeat, so its check and a test the reader couldn't reach were removed.

- **2026-12-30, impact check before round 13.** Every list read by `inventree.service.ts`: categories, templates and both company pages go through `unrepeated`, and links through `proveCompleteList`.

- **Round 13**, Codex gpt-6.3-astra on `b850a7846`: 1 blocking, 1 not, both in the design. D1 said a search of links asks InvenTree, and D5 didn't say that a missing template means its link is gone. Both corrected. No code changed.

- **2026-12-30, impact check before round 14.** Read D1 to D5 against `inventree.service.ts`, `serve.service.ts`, the tool and `server.ts`. The tool's own description already said which kinds a search asks InvenTree for.

- **Round 14**, Codex gpt-6.3-astra on `1ba136ccd`: none blocking, 1 not. The sequence test took the order records were read in for the order they were saved in, so two saves in one millisecond could fail it. It now follows them as they appear. Only the test changed.

- **Round 15**, Codex gpt-6.3-astra on `253e9f48b`: none blocking, 1 not. That fix could miss a save past a limit in the same step. The test now takes the order from Capture's events, and its operator saves under the batch's lock with an event each, as Capture does.

- **Round 16**, Codex gpt-6.3-astra on `24ddc14c4`: 1 blocking, 1 not.
  - The design said preparation refuses every record that changed. When two Parts cite different reads of one record, it compares only one. That is from #58, and a template read again makes it easier to reach, so it is filed as #1633 and the design says so.
  - The sequence test's operator could go past 100 observations. It now stops there, as Capture does.

- Main was then taken in. #1612 had added the same company fields, so three files were resolved by hand.

- **2026-12-30, impact check before round 17.** The merged tree keeps #1612's reading of a company's email, which the lookup doesn't use.

- **Round 17**, Codex gpt-6.3-astra on `24493756f`: none blocking, 1 not. The guide told Research to read a template whose reference the answer already showed, which spends a lookup. It now says to use that reference.

- **2026-12-30, impact check before round 18.** Only the `parameter-templates` section changed, so only the guide digests did. The other sections already say to get a reference for a match that has none.

- **Round 18**, Codex gpt-6.3-astra on `0b3306f57`: none blocking, 1 not. When a link couldn't be read, the refusal and the guide told Research to leave the template out, even if the batch already held it. Both now say to cite that template with no mapping, which `research/1` allows.

- **2026-12-30, impact check before round 19.** The words come from one table by kind, used by the three refusals that say how to go on. The other two (no such link, unusable template) rightly don't offer the template.

- **Round 19**, Codex gpt-6.3-astra on `c02647c24`: none blocking, 1 not. The same problem as round 18, in the pack: with InvenTree unavailable it still said to use no template.

- **2026-12-30, impact check before round 20.** Every sentence in the pack, the guide, the tool's messages and the proposal contract about a missing template or link was searched for. They now follow one rule: use no template only when the batch has no reference for it. The pack was the only one left that didn't.

- **Round 20**, Codex gpt-6.3-astra on `56356bac7`: nothing found.

- **2026-12-30, the migration is now 0118.** #1618 (purchase orders) also used 0117 and merges on its own time, so this one moved. The SQL is the same. Impact check before round 21: the runner applies each file it hasn't recorded by name, startup compares the names in order, and the policy test refuses only a shared number, so a gap at 0117 is fine and either PR can merge first. #1618's migration changes only the executor's checks, and a trial merge with it (`2d5da07b6`) is clean.

- **Round 21**, Codex gpt-6.3-astra on `9773350bb`: nothing found.

- **2026-12-30, after round 21.** CI's documentation check failed: `intake-server/src/agents/stages.md` had passed 5,000 words. The lookup's entry was shortened. No rule in it changed. Impact check before round 22: read each shortened sentence against the lookup's code.

- **Round 22**, Codex gpt-6.3-astra on `1cc082536`: 1 blocking, in the shortened entry. It said a read isn't saved when no Part can use the record, but a company with neither role is saved. The entry names the two cases again.

- **Round 23**, Codex gpt-6.3-astra on `6e8b95a8f`: nothing found. #1621 merged with main taken in and its diff unchanged.

## Open items

The change is delivered by #1607 and #1621, which closed #1545. These stay open in their own issues:

- \#1616 (Introduced: already on main, but easier to reach once Research reads companies in): "Use Research's part" can fill in one of two companies with the same name when the page hasn't loaded the other. The operator still confirms it. #1624 fixes it.
- \#1633 (Introduced: already on main from #58, but easier to reach once Research reads a changed template again): preparation compares only one of two reads of a record that changed between them. Both Parts still use the same record.
- \#1531 (Pre-existing): Records' company and template pickers list only what the batch has read. Left there.
- \#1608 (Pre-existing): a proposal that cites a category or company the batch hasn't read is accepted, though Records doesn't use it.
- \#1609 (Pre-existing): Records uses the first of Research's outputs for a Part and hides that another disagrees.
