import type { BatchRecordDto } from '@invimport/contracts'

export type PartChange = NonNullable<BatchRecordDto['part_changes']>[number]

/** One lot Match decided uses an existing Part, with what Records says it changes there. */
export interface PartLot {
  lotId: string
  partPk: string
  partName: string
  changes: readonly PartChange[]
  /** This deployment can't apply its changes, so only confirmed ones are listed. */
  unapplied: boolean
}

/** The Part is in the key, so a draft for one Part is never taken for another's. */
export const partLotKey = ({ partPk, lotId }: PartLot) => `${partPk}:${lotId}`

export function partLots({
  match_target: target,
  part_changes: changes = [],
  part_changes_unapplied: unapplied,
}: BatchRecordDto): PartLot[] {
  return (target?.lot_ids ?? []).map((lotId) => ({
    lotId,
    partPk: target!.part_pk,
    partName: target!.name,
    changes: changes.filter((change) => change.lot_id === lotId),
    unapplied: unapplied === true,
  }))
}

const isConfirmed = ({ confirmed, chosen }: PartChange) => Boolean(confirmed ?? chosen)

/** Whether a lot no longer decided so is worth a word: it has unsaved or confirmed changes. */
export const hasChanges = (lot: PartLot, unsaved: boolean) =>
  unsaved || lot.changes.some(isConfirmed)

/**
 * Whether the record still has the lot and its Part, so that only Match's decision is missing. The
 * record doesn't say why it is, such as a new search.
 */
export const isUndecided = (lot: PartLot, record: BatchRecordDto) =>
  record.mapped?.pk === lot.partPk && record.lot_ids.includes(lot.lotId)

const listed = new Intl.ListFormat('en')

/** Why nothing can be confirmed for these lots of one Part, which Records had decided for before. */
export function awayText(
  lots: readonly PartLot[],
  record: BatchRecordDto,
  { nameOf, unsaved }: { nameOf: (lotId: string) => string; unsaved: boolean },
) {
  const { partName } = lots[0]
  const names = listed.format(
    record.lot_ids.length > 1 ? lots.map(({ lotId }) => nameOf(lotId)) : ['this lot'],
  )
  if (isUndecided(lots[0], record)) {
    const kept = unsaved ? ' Unsaved changes are kept below.' : ''
    return `Records has no Match decision to use ${partName} for ${names} now, so nothing can be confirmed there. What was confirmed before is shown again if Match decides for ${partName}.${kept}`
  }
  const now = record.match_target
  const instead = now && now.part_pk !== lots[0].partPk ? ` It uses ${now.name} now.` : ''
  const confirmed = lots.some(({ changes }) => changes.some(isConfirmed))
    ? ` What was confirmed for ${partName} isn’t applied.`
    : ''
  const kept = unsaved
    ? ` The unsaved changes below are for ${partName} and can’t be confirmed. Discard them once you no longer need them.`
    : ''
  return `This record no longer uses ${partName} for ${names}.${instead}${confirmed}${kept}`
}
