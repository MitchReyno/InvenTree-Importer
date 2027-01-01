/**
 * What the pages promise that preparing again, or the next round, does. The browser has each
 * promise's words and the server a test that keeps it, so each needs a row for a new one.
 */

/** About a step of a lot, or of what its stock needs. */
export const LOT_PROMISES = {
  corrected: 'a refused step is sent again once what InvenTree refused is corrected',
  correct_if_needed: 'a lot that needs nothing corrected is sent again as it is',
  another_chosen: 'a step whose record was deleted is sent once another is chosen',
  deleted_replaced:
    'a lot goes on once another is chosen for its deleted Part, or a step naming another is cleared',
  said_not_made: 'a step said to have made nothing is sent again',
  barcode_freed: 'a lot whose barcode was taken is added once that item gives it up',
  added_as_new: 'a lot whose stock may be there already is added once it is added anew',
  looked_for: 'the next round of a lot said not made looks for its stock before adding it',
  needed_decided: 'a step that needed a record kept as found is sent once another is chosen',
  needed_made: 'a step ruled out by another is sent with it',
  round_finished: 'a lot its round didn’t add can be prepared once that round is finished',
  lot_included: 'a step of an excluded lot is sent only once the lot is included again',
  never_again: 'what a round made is not made again, though it was deleted since',
} as const

/** About a value or a company part for an existing Part. */
export const CHANGE_PROMISES = {
  confirmed_or_cleared: 'a change is sent again once it is confirmed over what InvenTree has now',
  cleared: 'a change that no longer applies stops nothing once it is cleared',
  cleared_first: 'a change the page finds no longer applies stops nothing once it is cleared',
  number_chosen: 'a manufacturer part InvenTree has stops nothing once its number is chosen',
  held_already: 'what InvenTree has already is not sent again',
  one_per_company: 'a company part is not added beside another from the same company',
  part_unlocked: 'a change the Part’s lock stopped is sent once it is unlocked',
  part_purchaseable: 'a company part is sent once its Part is purchaseable',
  other_or_fixed: 'a refused change is sent once another is confirmed, or fixed in InvenTree',
  checked_again: 'preparing looks at what InvenTree has now, and plans over that',
  kept_sent_again: 'a change kept as found is sent again while InvenTree lacks it, unless cleared',
  undone_confirmed: 'a change undone in InvenTree is sent again once it is confirmed again',
  matched_again: 'a filled value taken out is sent again once Match offers it and it is confirmed',
  sent_if_gone: 'a filled value confirmed again is sent only if InvenTree no longer has it',
} as const

/** About a Part’s image or datasheet. */
export const FILE_PROMISES = {
  image_left: 'an image isn’t sent to a Part that has one',
  image_set: 'an image is sent while the Part has none, whatever became of an earlier one',
  part_replaced: 'what was set for a deleted Part is sent once it is set again for another',
  pdf_cleared: 'a datasheet kept as it was found stops a lot until its PDF is cleared',
  pdf_cleared_if_there:
    'a datasheet found on its Part stops a lot while it is there, or until the PDF is cleared',
  pdf_replaced: 'a datasheet deleted since is sent once another PDF is chosen, or left out',
  other_gone: 'a manufacturer part’s datasheet is sent once the other one is gone',
} as const

/** About a round’s provenance files, and what else waits for the runner’s check. */
export const PROVENANCE_PROMISES = {
  check_passed: 'what waits for the runner’s check is sent once it passes',
  check_restarted: 'what waits for the right token is sent once the runner has it',
  provenance_sent: 'provenance files are sent once their round has finished, and never change it',
  provenance_again: 'Try again looks for a file that may be attached, and sends each that isn’t',
  provenance_stopped: 'stopped files wait for Try again, or for more work on their round',
  provenance_cancelled: 'a cancelled round’s files are sent only when they are asked for',
  provenance_deleted: 'a deleted record gets no file',
} as const

/** About a new record a round made, as Records shows it. */
export const RECORD_PROMISES = {
  made_used: 'a later round uses what an earlier one made, and doesn’t make it again',
  made_unlike:
    'a record changed here since it was made stops a round that needs it until it matches',
} as const

/** About a round’s purchase order. */
export const ORDER_PROMISES = {
  order_one_left: 'a round uses its order once InvenTree has one with the batch’s tag',
  order_started: 'a round makes a new order once the last was kept as found, or deleted, and left',
  order_put_right: 'a round uses its order once InvenTree has what the batch asked for',
} as const

export const ROUND_PROMISES = {
  ...LOT_PROMISES,
  ...CHANGE_PROMISES,
  ...FILE_PROMISES,
  ...PROVENANCE_PROMISES,
  ...RECORD_PROMISES,
  ...ORDER_PROMISES,
}

export type LotPromise = keyof typeof LOT_PROMISES
export type ChangePromise = keyof typeof CHANGE_PROMISES
export type FilePromise = keyof typeof FILE_PROMISES
export type ProvenancePromise = keyof typeof PROVENANCE_PROMISES
export type RecordPromise = keyof typeof RECORD_PROMISES
export type OrderPromise = keyof typeof ORDER_PROMISES
export type RoundPromise = keyof typeof ROUND_PROMISES
