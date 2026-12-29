import type { RecordRoundDto } from '@invimport/contracts'
import { recordRoundText } from '#/records/record-round'
import { RoundText } from '#/components/changes/RoundText'
import { Banner, Paragraph } from '#/components/ui'

interface Props {
  batchId: string
  round: RecordRoundDto | undefined
}

/** Which round made a new record, linked to that round, or why it can't say it did. */
export function RecordRoundNote({ batchId, round }: Props) {
  if (!round) {
    return null
  }
  const text = (
    <RoundText batchId={batchId} round={round}>
      {recordRoundText(round)}
    </RoundText>
  )
  return round.outcome === 'made' || round.outcome === 'kept' ? (
    <Paragraph>{text}</Paragraph>
  ) : (
    <Banner tone="warn">{text}</Banner>
  )
}
