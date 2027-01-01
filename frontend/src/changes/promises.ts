import type { RoundPromise } from '@invimport/contracts'

/** The page that has the control for what a step writes, as links and sentences name it. */
export type Place = 'Records' | 'Lots' | 'Capture' | 'Processing › Images'

/** Left out by a sentence shown on that page. */
const at = (place?: Place) => (place ? ` in ${place}` : '')

type Words = Record<RoundPromise, (...facts: never[]) => string>

/**
 * Every sentence that says what preparing again, the next round or the runner does, or what to do first. The
 * server's tests keep each by its key, so a sentence like these is only ever written here.
 */
export const PROMISES = {
  corrected: (place?: Place) => `Correct it${at(place)}, then prepare again.`,
  correct_if_needed: () => 'Correct it if you need to, then prepare again.',
  another_chosen: (place?: Place) => `Choose another${at(place)}, then prepare again.`,
  /** For a step that names several records, none of which its round says was the one deleted. */
  deleted_replaced: (otherwise: string, place?: Place) =>
    `If the Part was deleted, choose another in Lots and set this again for it. If not, ${otherwise}${at(place)}. Then prepare again.`,
  said_not_made: (what?: string) =>
    what ? `Prepare again to ${what}.` : 'Prepare the lot again to send it in a new round.',
  barcode_freed: () =>
    'If that item is this lot’s, exclude the lot. If it isn’t, take the barcode off it in InvenTree, then prepare again.',
  added_as_new: () =>
    'If it is this lot’s, exclude the lot. If it isn’t, add the lot again as a new one.',
  looked_for: () => 'In case that was wrong, the next round looks for that stock first',
  needed_decided: (place?: Place) =>
    `Choose another for the record it needs${at(place)}, then prepare again.`,
  needed_made: (stopped?: string) =>
    stopped
      ? `Settle its stock item first: ${stopped}.`
      : 'Preparing again sends this too, once what it needs can be made.',
  round_finished: () => 'Once it is, the lot can be prepared again.',
  lot_included: (lots: string, it: string) => `${lots}, so it isn’t sent unless you include ${it}.`,
  never_again: (verb = 'sent', subject = 'It isn’t') => `${subject} ${verb} again.`,

  confirmed_or_cleared: (place?: Place, approving = false) =>
    `Confirm it again or clear it${at(place)}${approving ? ' before approving' : ', then prepare again'}.`,
  cleared: (place?: Place) => `Clear it${at(place)}, then prepare again.`,
  cleared_first: (what = 'it') => `Clear ${what} before approving.`,
  number_chosen: () => 'Choose that number or clear this before approving.',
  held_already: (after?: string) =>
    after ? `${after}, so approval doesn’t add it again.` : 'Approval doesn’t add it again.',
  one_per_company: (after: string) =>
    `${after}, and approval never adds another from the same company.`,
  part_unlocked: (done = false) =>
    done ? 'Prepare again.' : 'Unlock the Part in InvenTree, then prepare again.',
  part_purchaseable: (done = false) =>
    done ? 'Prepare again.' : 'Mark the Part purchaseable in InvenTree, then prepare again.',
  other_or_fixed: (other?: string) =>
    other
      ? `${other}, or prepare again if you fixed it there.`
      : 'Prepare again if you fixed it there.',
  checked_again: () => 'Preparing checks InvenTree again.',
  kept_sent_again: (what: string) =>
    `The next round sends ${what} again while InvenTree doesn’t have it. Clear it if you don’t want that.`,
  undone_confirmed: (what?: string) =>
    what
      ? `Confirm ${what} again, or clear it.`
      : 'If it’s been taken out in InvenTree since, confirm it again.',
  matched_again: (ifGone = false) =>
    ifGone
      ? 'If it’s been taken out in InvenTree since, check Match again, then confirm it again.'
      : 'Check Match again, then confirm it again.',
  sent_if_gone: () => 'The next round sets it only if InvenTree no longer has it.',

  image_left: () => 'Preparing again leaves the Part’s image as it is.',
  image_set: () => 'The next round sets one while the Part has none.',
  part_replaced: (place?: Place) =>
    `Choose another Part${at(place)} and set this again for it, then prepare again.`,
  pdf_cleared: (place?: Place) =>
    `Clear the PDF chosen for the Part${at(place)}, then prepare again.`,
  /** For a datasheet its round found there, which neither page reads again. */
  pdf_cleared_if_there: (place?: Place) =>
    `If it is still there, clear the PDF chosen for the Part${at(place)}. Then prepare again.`,
  pdf_replaced: () =>
    'Clear the PDF chosen for this Part, or choose another, before preparing again.',
  other_gone: () =>
    'Preparing again sends this only once the other datasheet is gone from InvenTree.',

  order_one_left: () =>
    'Keep one of those orders in InvenTree and delete the others, then prepare again.',
  order_started: (place?: Place) =>
    `Turn the order off, then on${at(place)} to start a new one. Then prepare again.`,
  order_put_right: (place?: Place) =>
    `Correct the order in InvenTree, or start a new one${at(place)}. Then prepare again.`,

  check_passed: (starts: string, once: string) =>
    `The runner keeps checking and ${starts} once ${once}.`,
  check_restarted: (started: string, writer: string) =>
    `${started} once the runner is restarted with ${writer}’s token.`,
  provenance_sent: () =>
    'The files are sent once the round has finished, unless it was cancelled. A file that can’t be attached changes nothing the round did.',
  provenance_again: (mayBeThere = false) =>
    `Try again sends each file that isn’t attached.${mayBeThere ? ' It first looks in InvenTree for any that may be there already.' : ''}`,
  provenance_stopped: () =>
    'They wait for Try again, or for the runner to work on this round again.',
  provenance_cancelled: () => 'A cancelled round’s files aren’t sent by themselves.',
  provenance_deleted: (one = true) =>
    one
      ? 'The record was deleted in InvenTree, so it gets no file.'
      : 'The records were deleted in InvenTree, so they get no file.',

  made_used: () => 'Later rounds use it as it is, so change it there, not here.',
  made_unlike: () =>
    'This batch no longer matches it, so a round that needs it can’t be prepared until it does.',
} satisfies Words

/** How the words of a step that was never sent begin, by whether any round still can. */
export const neverSent = (forGood: boolean) =>
  forGood ? 'Not sent, and never will be' : 'Not sent by this round'
