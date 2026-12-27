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

/**
 * What became of these lots of one Part, which Records had decided for before. A lot is always
 * named, since another may still use the Part, and so is each lot that has the changes spoken of.
 * A lot that left may use the Part in another record, so nothing is said of approval as a whole.
 */
export function awayNotice(
  lots: readonly PartLot[],
  record: BatchRecordDto,
  {
    nameOf,
    isUnsaved,
  }: { nameOf: (lotId: string) => string; isUnsaved: (lot: PartLot) => boolean },
): { tone: 'info' | 'warn'; text: string } {
  const { partPk, partName } = lots[0]

  const when = (some: readonly PartLot[], sentence: (names: string) => string) =>
    some.length ? [sentence(listed.format(some.map(({ lotId }) => nameOf(lotId))))] : []

  const confirmed = lots.filter(({ changes }) => changes.some(isConfirmed))
  const unsaved = lots.filter(isUnsaved)
  const tone = confirmed.length || unsaved.length ? 'warn' : 'info'
  if (isUndecided(lots[0], record)) {
    return {
      tone,
      text: [
        ...when(
          lots,
          (names) =>
            `Records has no Match decision to use ${partName} for ${names} now, so nothing can be confirmed there.`,
        ),
        ...when(
          confirmed,
          (names) =>
            `What was confirmed for ${names} is shown again if Match decides for ${partName}.`,
        ),
        ...when(unsaved, (names) => `Unsaved changes for ${names} are kept below.`),
      ].join(' '),
    }
  }
  const now = record.match_target
  const moved = lots.filter(({ lotId }) => now?.part_pk !== partPk && now?.lot_ids.includes(lotId))
  return {
    tone,
    text: [
      ...when(lots, (names) => `This record no longer uses ${partName} for ${names}.`),
      ...when(moved, (names) => `It uses ${now!.name} for ${names} now.`),
      ...when(
        confirmed,
        (names) => `What was confirmed for ${partName} on ${names} isn’t applied from this record.`,
      ),
      ...when(
        unsaved,
        (names) =>
          `Unsaved changes to ${partName} for ${names} are kept below and can’t be confirmed now. Discard them once you no longer need them.`,
      ),
    ].join(' '),
  }
}

type OnParameter = {
  lot_id?: string
  part_pk?: string
  template_pk?: string
  confirmed?: unknown
}

/**
 * Whether `item` waits for one of `others`, a value to fill or a change, to be cleared. The server
 * keeps one confirmation for a lot's parameter, whichever kind it is. The one confirmed never
 * waits, so its Clear button is always a way out.
 */
// TODO(#1428): a fill confirmed before the lot was decided again isn't listed, so this misses it.
export const waitsFor = (item: OnParameter, others: readonly OnParameter[]) =>
  item.confirmed === undefined &&
  others.some(
    (other) =>
      other.confirmed !== undefined &&
      other.lot_id === item.lot_id &&
      other.part_pk === item.part_pk &&
      other.template_pk === item.template_pk,
  )

/** The state of a confirmed change on a lot Records no longer decides for. */
export const NOT_APPLIED_HERE = 'Confirmed; not applied here now'
