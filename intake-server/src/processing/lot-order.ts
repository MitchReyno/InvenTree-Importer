/**
 * The order of what a lot's sessions published, newest first, over the lot's membership, its
 * attempt, the message and the proposal. Sessions run in the order the lot joined them. An
 * attempt's number, given on its group's anchor job, can't order them, nor can a message's
 * sequence, which starts again in each.
 */
export const NEWEST_FOR_LOT =
  'member.joined_at DESC NULLS LAST, a.number DESC, a.id DESC, m.sequence DESC, p.id DESC'
