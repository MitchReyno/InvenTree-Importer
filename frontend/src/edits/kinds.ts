import type { CaptureEditDto, RecordChangeDto } from '@invimport/contracts'

/**
 * How each kind of change is kept from replacing a value nobody was shown. A kind without an answer
 * doesn't compile, so a new one can't be missed.
 *
 * - `held`: its value is an edit in the store, and no other form can send one typed or picked.
 *   Confirming a proposed value still sends it, with the value it replaces.
 * - `shared`: as `held`, but a form that hasn't moved, or a button, still sends one too.
 * - `form`: its form works that out. Those forms move to the store one at a time.
 * - `revision`: only the batch's revision guards it.
 * - `adds`: it replaces nothing.
 */
type Answer = 'held' | 'shared' | 'form' | 'revision' | 'adds'

type Change = CaptureEditDto['change']
type DraftCreate = Extract<Change, { kind: 'catalogue_draft'; op: 'create' }>
type Operation = RecordChangeDto['operation']

export const RECORD_OPERATIONS = {
  set_name: 'held',
  set_tags: 'held',
  set_description: 'held',
  set_category: 'form',
  set_parameter: 'shared',
  remove_parameter: 'form',
  set_mpn: 'shared',
  set_sku: 'shared',
  map_to_existing: 'form',
  map_template: 'form',
} as const satisfies Record<Operation['op'], Answer>

export const CHANGES = {
  batch: 'revision',
  add_part: 'adds',
  add_lot: 'adds',
  lot: 'form',
  lot_exclusion: 'form',
  part: 'form',
  group_location: 'revision',
  note: 'adds',
  batch_settings: 'form',
  catalogue_draft: 'form',
  start_part: 'form',
  confirm_fill: 'form',
  confirm_company_part: 'form',
  confirm_location: 'form',
  choose_bought_as: 'form',
  observation: 'form',
  observation_same_item: 'form',
  observation_move: 'form',
  observation_suggestion: 'form',
} as const satisfies Record<Exclude<Change['kind'], 'record'>, Answer>

type Answered<Answers, With extends Answer> = {
  [Key in keyof Answers]: Answers[Key] extends With ? Key : never
}[keyof Answers]

type OperationAnswered<With extends Answer> = Extract<
  Operation,
  { op: Answered<typeof RECORD_OPERATIONS, With> }
>

/** A change that saves an edit the store holds. */
export type HeldChange = Omit<RecordChangeDto, 'operation'> & {
  operation: OperationAnswered<'held' | 'shared'>
}

/** One that the store sends, and another form or a button too. */
export type SharedChange = Omit<RecordChangeDto, 'operation'> & {
  operation: OperationAnswered<'shared'>
}

/** A record's change that its own form still sends. */
export type FormRecordChange = Omit<RecordChangeDto, 'operation'> & {
  operation: Exclude<Operation, OperationAnswered<'held'>>
}

/** A change its own form still sends. */
export type FormChange =
  | Exclude<Change, { kind: 'record' } | DraftCreate>
  // A new record can carry the edit that chooses it, which is no way round the store either.
  | (Omit<DraftCreate, 'then'> & { then?: FormRecordChange })
  | FormRecordChange
