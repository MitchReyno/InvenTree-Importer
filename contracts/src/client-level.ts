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
 * level 19 recovers a round by its steps alone, not by stock lines or attachments;
 * level 20 no longer sends or reads an Inventory model choice, and reads runs and deleted files with
 * every field the server always sends;
 * level 21 names the session every message is for, and the record an Ask was written about;
 * level 22 applies a bulk edit, split, merge or move with the impact its preview gave, which the server
 * checks;
 * level 23 reads up to eleven readings in each question a changed answer's refusal gives, not eight;
 * level 24 deletes files with the impact the dialog showed, which the server checks;
 * level 25 reads a round as applied with `owned-fake-effects/5` or `inventree-effects/2` alone;
 * level 26 moves or marks a region with the lot and same-item regions it was shown with, which the server
 * checks;
 * level 27 asks Match to check the whole batch without naming its lots;
 * level 28 says when an edit confirms a proposed value, which the server checks is still offered;
 * level 29 sends only the batch settings that changed, and instructions, each with the saved value it
 * replaces, which the server checks is still saved;
 * level 30 reads the quantities a question suggests;
 * level 31 says that a step was done in InvenTree, or needs nothing done;
 * level 32 reads each page's preview sizes in the media a photo edit answers with.
 *
 * `contracts/tests/fixtures/client-write-levels.json` records each level with a digest of what
 * writes accept and answer. A new level needs an entry there, and the test beside this file fails
 * when that contract changes without one.
 */
export const CLIENT_LEVEL = 32
export const CLIENT_LEVEL_HEADER = 'x-intake-client-level'
/**
 * The database history a response came from, or `none` without a database. A browser sends back
 * the one its state was built on with every write, and a write naming another one is refused.
 */
export const HISTORY_HEADER = 'x-intake-history'
/** Marks a refusal of an unsupported client level, so the browser latches update-required. */
export const UPDATE_REQUIRED_HEADER = 'x-intake-update-required'
