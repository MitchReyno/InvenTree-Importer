import type { RecordRoundDto } from '@invimport/contracts'

/** Whether the note on a record's round asks for something, or only says where it came from. */
export const recordRoundWarns = ({ outcome, changed_since }: RecordRoundDto) =>
  changed_since === true || outcome === 'gone' || outcome === 'unknown'

/** What the round that has a new record did with it. */
export function recordRoundText(made: RecordRoundDto) {
  const round = `Round ${made.round_number}`
  const as = [
    ...(made.made_as === undefined ? [] : [`“${made.made_as}”`]),
    ...(made.pk === undefined ? [] : [`number ${made.pk}`]),
  ].join(', ')
  const named = as && ` as ${as}`
  const next = made.changed_since
    ? 'This batch no longer matches it, so a round that needs it can’t be prepared until it does.'
    : 'Later rounds use it as it is, so change it there, not here.'
  switch (made.outcome) {
    case 'made':
      return `${round} made this in InvenTree${named}. ${next}`
    case 'kept':
      return `You kept the one ${round.toLowerCase()} left in InvenTree${named}.`
    case 'gone':
      return `${round} sent this to InvenTree, and it, or the Part it was for, has been deleted there since.`
    case 'unknown':
      return `${round} may have made this in InvenTree, but hasn’t confirmed it. Check that round before preparing again.`
  }
}
