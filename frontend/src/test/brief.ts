import { validate, type BriefEntryDto } from '@invimport/contracts'
import { briefView } from '#/processing/brief-view'
import { at, H, historyBrief } from './session-history'

type Entry<K extends BriefEntryDto['kind']> = Extract<BriefEntryDto, { kind: K }>

/** The view of a Research brief holding these entries, once the contract accepts it. */
export function viewOf(...entries: BriefEntryDto[]) {
  const item = historyBrief(entries)
  validate('SessionHistoryBrief', item)

  return briefView(item.brief)
}

/** The operator's note about the whole batch, unless it names something. */
export const briefNote = (extra: Partial<Entry<'note'>> = {}): Entry<'note'> => ({
  kind: 'note',
  source: 'human',
  note_id: H.note,
  subject_id: null,
  evidence_id: null,
  group_id: null,
  text: 'Bought in 2019',
  text_sha256: 'b'.repeat(64),
  actor_id: H.actor,
  created_at: at(1),
  ...extra,
})

/** The operator's correction of an observation's marking. */
export const briefCorrection = (extra: Partial<Entry<'correction'>> = {}): Entry<'correction'> => ({
  kind: 'correction',
  source: 'human',
  observation_id: H.observation,
  lot_id: H.lot,
  before: { markings: ['1N4001'] },
  after: { markings: ['1N4007'] },
  earlier_known: true,
  actor_id: H.actor,
  corrected_at: at(3),
  revision: '7',
  ...extra,
})

/** A question already asked about the lot, still open. */
export const briefQuestion = (extra: Partial<Entry<'question'>> = {}): Entry<'question'> => ({
  kind: 'question',
  question_id: H.question,
  job_id: H.job,
  subject_id: H.lot,
  fields: ['identity', 'quantity'],
  state: 'open',
  title: 'Which variant is this?',
  steps: [{ id: 'variant', prompt: 'Which variant is this?', assumption: 'ATmega328P-AU' }],
  answer_id: null,
  ...extra,
})

/** A lot of the batch as an Examine lead's brief lists it. */
export const briefLot = (extra: Partial<Entry<'lot'>> = {}): Entry<'lot'> => ({
  kind: 'lot',
  lot_id: H.lot,
  label: 'Packet A',
  origin: 'agent',
  operator_edited: false,
  retired: false,
  excluded: null,
  reexamine: false,
  reexamine_reasons: [],
  reexamine_reasons_omitted: 0,
  part_subject_id: null,
  estimated_quantity: null,
  quantity_basis: null,
  observation_set_version: null,
  observation_ids: [],
  suggested_observation_ids: [],
  ...extra,
})
