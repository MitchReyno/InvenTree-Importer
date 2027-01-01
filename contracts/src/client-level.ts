/**
 * The write contract a browser build speaks. Every Intake API request names it, and a server
 * refuses a write from any level it doesn't support, older or newer, before changing anything.
 * A PR that changes what a write means moves it, so a tab left open across a deploy or a rollback
 * of the same live protocol can't send a write the server reads differently. Level 5 sends the value
 * each record edit was made from, which the server requires; level 6 sends a message to the session
 * it names alone, or to that session's Start fresh replacement; level 7 starts Research and Images
 * alone; level 8 reads a Capture write's reply with every snapshot field present; level 9 names one of
 * the batch's new suppliers as a Part's; level 10 keeps a batch's purchase order settings, and says
 * whether a round finishes the order; level 11 sends the manufacturer name an identity answer gave; level 12
 * no longer sends or reads a batch's default quantity; level 13 chooses how an order's
 * unknown step goes on; level 14 sends the name a company part's company was filled in from;
 * level 15 reads whether a batch can ask for a purchase order in a connection check's reply;
 * level 16 takes the answer to a retried media edit, dismissal or instruction as the batch by then,
 * which can hold later changes, not as what that write made;
 * level 17 says whether a round attaches the batch's photos and documents to its order;
 * level 18 says which supplier part a lot was bought as;
 * level 19 recovers a round by its steps alone, not by stock lines or attachments.
 *
 * `contracts/tests/fixtures/client-write-levels.json` records each level with a digest of what
 * writes accept and answer. A new level needs an entry there, and the test beside this file fails
 * when that contract changes without one.
 */
export const CLIENT_LEVEL = 19
export const CLIENT_LEVEL_HEADER = 'x-intake-client-level'
/**
 * The read contract a browser build speaks, sent with every request. An older build validates
 * each response against schemas that reject unknown fields, so a read adds a field only for a
 * level that knows it, and a request without this header gets the shape it had before. Level 1
 * reads session continuations; level 2 reads Match work and parked jobs; level 3 reads whether a
 * model list is being read; level 4 reads who made a history entry's revision or reading, and the
 * observations a proposal relies on; level 5 reads what a refused Codex turn was refused for;
 * level 6 reads a manufacturer page or datasheet as a value's source kind, an agent's reason for a
 * record's value, a removed file's versions, and why a waiting lot's own inputs hold it;
 * level 7 reads whether a counted batch is archived, and whether more batches wait than are counted;
 * level 8 reads the value a proposed name or description would replace;
 * level 9 reads what became of a message sent to one session, and each lot's brief in a group's;
 * level 10 reads whether a question blocks approval, and a flagged problem that needs the operator;
 * level 11 reads what the operator can answer for an unknown effect, what they answered, and which
 * steps that answer or a refusal rules out;
 * level 12 reads page extracts of a PDF, why one failed, where a fetched file came from, and the
 * datasheet a record can fetch;
 * level 13 reads what the last round did with a lot and with each change to an existing Part, what
 * can be prepared again, and that stock wasn't sent because it may be an earlier round's;
 * level 14 reads how many provenance files a preparation can attach, and what became of a round's;
 * level 15 reads which create of a round lost the record that a step of it needs;
 * level 16 reads where a category read into a batch sits, and whether it holds only subcategories;
 * level 17 reads what Research's InvenTree searches established about a new category's name,
 * and where a brief's categories sit;
 * level 18 reads the lot values a proposal used, and those a Research session's brief gave it;
 * level 19 reads that a Part a match question offers takes no manufacturer or supplier Parts;
 * level 20 reads which round made a batch's new record, and its number in InvenTree;
 * level 21 reads which of a batch's new suppliers a record is;
 * level 22 reads a batch's purchase order settings, and the order a preparation plans;
 * level 23 reads why a step of a purchase order, or stock on it, stopped;
 * level 24 reads that the Batches page has a batch whose saved records can't be read;
 * level 25 reads whether a batch can ask for a purchase order, and what a round last read of its order;
 * level 26 reads the identity revision a question was asked under and how its session closed it, that
 * a lot's identity changed before an answer, and what a session is told while one changes;
 * level 27 reads the tags Research suggests for a Part;
 * level 28 reads the zip of a batch's files its order can get, and what became of it;
 * level 29 reads the output one was kept from, the identity it was kept under and what was patched;
 * level 30 reads what a round needs of the operator, and which steps it never made need nobody;
 * level 31 reads which record a step no round can send goes on, and whether it was deleted.
 */
export const READ_LEVEL = 31
export const READ_LEVEL_HEADER = 'x-intake-read-level'
/**
 * The database history a response came from, or `none` without a database. A browser sends back
 * the one its state was built on with every write, and a write naming another one is refused.
 */
export const HISTORY_HEADER = 'x-intake-history'
/** Marks a refusal of an unsupported client level, so the browser latches update-required. */
export const UPDATE_REQUIRED_HEADER = 'x-intake-update-required'
