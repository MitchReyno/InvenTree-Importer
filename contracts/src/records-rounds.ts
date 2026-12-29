import type { ExistingTarget } from './records-proposed.ts'
import type { BatchRecordDto } from './records.ts'
import { alreadyAdded, type LotRoundDto, type PlannedRoundDto } from './round-steps.ts'

type Fill = NonNullable<BatchRecordDto['fills']>[number]
type PartChange = NonNullable<BatchRecordDto['part_changes']>[number]

/** What the last round of a lot to plan one field of an existing Part did with it. */
export interface PartRound {
  kind: Fill['kind'] | PartChange['kind']
  part_pk: string
  template_pk?: string
  round: PlannedRoundDto
}

/** What a lot's rounds did with it, and with what they planned for existing Parts. */
export interface LotPartRounds {
  lot_id: string
  /** Whether a round has the lot, so nothing said of it now changes what is imported. */
  approved: boolean
  /** That round, while no other may add the lot; null when it isn't one of a batch's rounds. */
  claimed_by: LotRoundDto | null
  steps: readonly PartRound[]
}

/** The later of two rounds of one batch, by number. */
const later = <T extends { round_number: string }>(a: T, b: T) =>
  BigInt(a.round_number) > BigInt(b.round_number) ? a : b

function latest<T extends { round_number: string }>(rounds: readonly T[]) {
  return rounds.length ? rounds.reduce(later) : undefined
}

/** The round that speaks for every claimed lot: the last that may still give one back, if any. */
const speaksFor = (claims: readonly LotRoundDto[]) =>
  latest(claims.filter((claim) => !alreadyAdded(claim))) ?? latest(claims)

/**
 * Adds to each fill or change of an existing Part what the last round to plan it did, and the round
 * that has its lots once none can be approved again. One for the Part goes with any lot it is for.
 */
export function withRounds<Item extends Fill | PartChange>(
  items: readonly Item[],
  targets: readonly ExistingTarget[],
  rounds: readonly LotPartRounds[],
): Item[] {
  const partPk = targets[0]?.target.part_pk

  const lotsFor = (item: Item) => {
    if (item.lot_id !== undefined) {
      return [item.lot_id]
    }
    // Only a lot that fills what's missing brings the datasheet; any lot brings the image.
    return targets
      .filter(({ decision }) => item.kind !== 'datasheet' || decision === 'fill_gaps')
      .map(({ lot }) => lot.lot_id)
  }

  return items.map((item) => {
    const lots = lotsFor(item)
    const own = rounds.filter((entry) => lots.includes(entry.lot_id))
    const planned = latest(
      own.flatMap(({ steps }) =>
        steps.flatMap((step) =>
          step.kind === item.kind &&
          step.part_pk === partPk &&
          step.template_pk === item.template_pk
            ? step.round
            : [],
        ),
      ),
    )
    const claims = own.flatMap((entry) => entry.claimed_by ?? [])
    const claimed = claims.length === lots.length ? speaksFor(claims) : undefined
    return {
      ...item,
      ...(planned ? { last_planned: planned } : {}),
      ...(claimed ? { claimed_by: claimed } : {}),
    }
  })
}
