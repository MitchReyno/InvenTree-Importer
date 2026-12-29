import type { RecordRoundDto } from '@invimport/contracts'

/** What the round that has a new record did with it. */
export function recordRoundText({ outcome, pk, round_number }: RecordRoundDto) {
  const round = `Round ${round_number}`
  const number = pk === undefined ? '' : ` as number ${pk}`
  switch (outcome) {
    case 'made':
      return `${round} made this in InvenTree${number}. Later rounds use it as it is, so change it there, not here.`
    case 'kept':
      return `You kept the one ${round.toLowerCase()} left in InvenTree${number}.`
    case 'gone':
      return `${round} sent this to InvenTree, and it has been deleted there since.`
    case 'unknown':
      return `${round} may have made this in InvenTree, but hasn’t confirmed it. Check that round before preparing again.`
  }
}
