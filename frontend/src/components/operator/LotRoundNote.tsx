import { alreadyAdded, type LotRoundDto } from '@invimport/contracts'
import { lotRoundText } from '#/changes/round-words'
import { RoundText } from '#/components/changes/RoundText'
import { Banner, Paragraph } from '#/components/ui'

interface Props {
  batchId: string
  round: LotRoundDto | undefined
  /** The lot is excluded or its batch archived, so preparing it again is no advice. */
  closed: boolean
}

/** What the last round to have this lot did with it, linked to that round. */
export function LotRoundNote({ batchId, round, closed }: Props) {
  if (!round) {
    return null
  }
  const text = (
    <RoundText batchId={batchId} round={round}>
      {lotRoundText(round, { closed })}
    </RoundText>
  )
  return alreadyAdded(round) || round.outcome === 'waiting' ? (
    <Paragraph>{text}</Paragraph>
  ) : (
    <Banner tone="warn">{text}</Banner>
  )
}
