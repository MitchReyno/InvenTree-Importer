import { alreadyAdded, type CaptureSnapshotDto, type LotRoundDto } from '@invimport/contracts'
import { placeHref } from '#/changes/fix-place'
import type { Place } from '#/changes/promises'
import { lotAdvice, lotRoundText, mayBeAdded, stoppedBy } from '#/changes/round-words'
import { RoundText } from '#/components/changes/RoundText'
import { Banner, Paragraph } from '#/components/ui'

type Lot = CaptureSnapshotDto['lots'][number]

interface Props {
  batch: CaptureSnapshotDto
  lot: Lot
  round: LotRoundDto | undefined
  /** The page the note is on, whose name doesn't link. */
  on: Extract<Place, 'Lots' | 'Records'>
}

/** The link to where what stopped a lot is changed, when the note says to. */
function placeOfFix(batch: CaptureSnapshotDto, lot: Lot, round: LotRoundDto) {
  const place = lotAdvice(round)?.place
  const { kind } = stoppedBy(round)
  // A round names the kind of new record that stopped a lot, not which one it was.
  const subject =
    kind.startsWith('create_') && kind !== 'create_part' ? undefined : lot.part_subject_id
  const href = place && placeHref(batch, place, { kind, subject: subject ?? undefined }, lot.id)
  return href ? { name: place, href } : undefined
}

/** What the last round to have this lot did with it, linked to that round and to what fixes it. */
export function LotRoundNote({ batch, lot, round, on }: Props) {
  if (!round) {
    return null
  }
  const place = placeOfFix(batch, lot, round)
  const text = (
    <RoundText batchId={batch.id} round={round} place={place?.name === on ? undefined : place}>
      {/* Preparing an excluded lot again, or one of an archived batch, is no advice. */}
      {lotRoundText(round, { closed: batch.archived || Boolean(lot.excluded) })}
    </RoundText>
  )
  const settled = alreadyAdded(round) && !mayBeAdded(round)
  return settled || round.outcome === 'waiting' ? (
    <Paragraph>{text}</Paragraph>
  ) : (
    <Banner tone="warn">{text}</Banner>
  )
}
