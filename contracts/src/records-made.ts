import type { BatchRecordDto } from './records.ts'
import type { RecordRoundDto, RoundOutcomeDto } from './round-steps.ts'

/** A new record an import round has: a draft, a new Part, or a part or value made with that Part. */
export interface MadeRecord {
  kind: 'draft' | 'part' | 'manufacturer_part' | 'supplier_part' | 'parameter'
  /** The draft's ID, or the Part's. */
  subject_id: string
  /** Of a parameter: its template's PK, or its draft's ID. */
  template?: string
  round: RecordRoundDto
}

type Named = Omit<MadeRecord, 'round'>

const keyOf = ({ kind, subject_id, template = '' }: Named) => `${kind}:${subject_id}:${template}`

/** Whether InvenTree has what a round was approved to make, as far as that round knows. */
export const inInvenTree = (round: { outcome: RoundOutcomeDto } | null | undefined) =>
  round?.outcome === 'made' || round?.outcome === 'kept'

/** What each new record of a batch reads as, from the rounds that have them. */
export function madeRecords(made: readonly MadeRecord[]) {
  const rounds = new Map(made.map((item) => [keyOf(item), item.round]))

  return {
    has: (record: Named) => inInvenTree(rounds.get(keyOf(record))),
    /** A new record's state, and the round that has it. */
    read(record: Named): Pick<BatchRecordDto, 'state' | 'made_by'> {
      const round = rounds.get(keyOf(record))
      return {
        state: inInvenTree(round) ? 'exists' : 'new',
        ...(round ? { made_by: round } : {}),
      }
    },
  }
}
