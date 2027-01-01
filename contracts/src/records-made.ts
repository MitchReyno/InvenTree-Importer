import { sameValue, type CapturePartSpecDto } from './capture-catalogue.ts'
import type { BatchRecordDto } from './records.ts'
import type { RecordRoundDto, RoundOutcomeDto } from './round-steps.ts'
import { storedPartSpec } from './stored-text.ts'

/** A new record an import round has: a draft, a new Part, or a part or value made with that Part. */
export interface MadeRecord {
  kind: 'draft' | 'part' | 'manufacturer_part' | 'supplier_part' | 'parameter'
  /** The draft's ID, or the Part's. */
  subject_id: string
  /** Of a parameter: its template's PK, or its draft's ID. */
  template?: string
  /** Of a Part and what is made with it: the Part as that round was approved to make it. */
  approved?: CapturePartSpecDto
  round: RecordRoundDto
}

type Named = Omit<MadeRecord, 'round' | 'approved'>

/** A new Part as the batch has it. */
interface PartNow {
  spec: CapturePartSpecDto
  /** It holds every value a plan would; without the agents' values it can't show those changed. */
  complete: boolean
}

const keyOf = ({ kind, subject_id, template = '' }: Named) => `${kind}:${subject_id}:${template}`

/** Whether InvenTree has what a round was approved to make, as far as that round knows. */
export const inInvenTree = (round: { outcome: RoundOutcomeDto } | null | undefined) =>
  round?.outcome === 'made' || round?.outcome === 'kept'

export const templateOf = (parameter: CapturePartSpecDto['parameters'][number]) =>
  'draft_id' in parameter.template ? parameter.template.draft_id : parameter.template.pk

/** What a plan compares of a record of a Part: all of the Part, or the one part or value. */
function planned({ kind, template }: Named, { spec, complete }: PartNow) {
  switch (kind) {
    case 'manufacturer_part':
      return spec.manufacturer
    case 'supplier_part':
      return spec.supplier
    case 'parameter':
      return spec.parameters.find((item) => templateOf(item) === template)?.value
    case 'part':
      // An agent's value is never one of these.
      return complete ? spec : [spec.name, spec.category, spec.tags]
    case 'draft':
      return null
  }
}

/** The round of a record of a Part, told whether the batch has changed the record since. */
function roundOf({ round, approved, ...record }: MadeRecord, typed: PartNow | undefined) {
  // A later round never uses one that was kept, changed or not.
  if (!approved || !typed || round.outcome !== 'made') {
    return round
  }
  const now = { ...typed, spec: storedPartSpec(typed.spec) }
  const then = { spec: approved, complete: now.complete }
  if (sameValue(planned(record, then), planned(record, now))) {
    return round
  }
  const renamed = record.kind === 'part' && approved.name !== now.spec.name
  return {
    ...round,
    changed_since: true as const,
    ...(renamed ? { made_as: approved.name } : {}),
  }
}

/** What each new record of a batch reads as, from the rounds that have them. */
export function madeRecords(made: readonly MadeRecord[]) {
  const records = new Map(made.map((item) => [keyOf(item), item]))

  return {
    has: (record: Named) => inInvenTree(records.get(keyOf(record))?.round),
    /** Whether a round made it or may have, so a change to it now can't be planned. */
    claimed: (record: Named) => records.has(keyOf(record)),
    /** A new record's state, and the round that has it. */
    read(record: Named, now?: PartNow): Pick<BatchRecordDto, 'state' | 'made_by'> {
      const found = records.get(keyOf(record))
      return {
        state: inInvenTree(found?.round) ? 'exists' : 'new',
        ...(found ? { made_by: roundOf(found, now) } : {}),
      }
    },
  }
}
