import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import type {
  HandAnswerDto,
  CaptureSnapshotDto,
  ManualIssueDto,
  ManualPreviewDto,
  ManualRunDto,
  PreparationNodeDto,
  StepRecordDto,
  SupportedEffectPreviewDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { settled } from './catalogue-round'

/**
 * One lot of stock for a Part InvenTree has, whose values and company parts the round changes, as
 * the intake server prepares and applies it under `/5`. The effects follow `existingPartEffects`
 * (`intake-server/src/execution/effects/existing-part-changes.ts`), the rows `existingPartNodes`
 * (`intake-server/src/review/preparation/existing-part-tree.ts`) and the results
 * `supportedEffectResultState` (`intake-server/src/review/supported-effect-result.ts`).
 */
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const CONTEXT = id(3)
export const BATCH_ID = id(1)
export const LOT = id(100)
/** The batch's Part, which uses InvenTree's Part 144. */
export const PART = id(200)
export const MAKER_DRAFT = id(810)

export const KEYS = {
  tolerance: id(901),
  grade: id(902),
  maker: id(903),
  manufacturerPart: id(904),
  supplierPart: id(905),
  pages: id(906),
  book: id(907),
}
type Key = keyof typeof KEYS

const observation = (n: number, model: string, pk: string, label: string, mapping?: object) => ({
  id: id(n),
  target_context_id: CONTEXT,
  model,
  pk,
  label,
  ...(mapping ? { mapping: { kind: model, ...mapping } } : {}),
  observed_at: '2026-12-20T09:00:00.000Z',
})

/** The batch never read Grade's template (212), so the pages have only its number. */
export const partBatch = {
  ...EMPTY_CAPTURE,
  id: BATCH_ID,
  source_id: id(4),
  actor_id: id(2),
  target_context_id: CONTEXT,
  title: 'Resistor reels',
  revision: '7',
  archived: false,
  updated_at: '2026-12-20T10:00:00.000Z',
  defaults: { location: { mode: 'unset' } },
  parts: [
    {
      id: PART,
      label: 'RES-0144',
      revision: '1',
      choice: {
        mode: 'set',
        value: { observation_id: id(701), target_context_id: CONTEXT, model: 'part', pk: '144' },
      },
    },
  ],
  lots: [
    {
      ...OPERATOR_LOT,
      id: LOT,
      label: '10 kΩ resistors (reel)',
      revision: '1',
      contribution_key: id(101),
      part_subject_id: PART,
      quantity: { mode: 'set', value: '25' },
      location: { mode: 'inherit' },
    },
  ],
  notes: [],
  observations: [
    observation(701, 'part', '144', 'RES-0144'),
    observation(702, 'parameter_template', '211', 'Tolerance', {
      model_type: 'part.part',
      enabled: true,
    }),
    observation(703, 'company', '7001', 'Yageo', { manufacturer: true, supplier: false }),
    observation(704, 'company', '7002', 'Mouser', { manufacturer: false, supplier: true }),
  ],
  catalogue_drafts: [
    {
      draft_id: MAKER_DRAFT,
      kind: 'manufacturer',
      value: { name: 'SEEQ' },
      version: '7',
      actor_id: id(2),
      created_at: '2026-12-20T10:00:00.000Z',
    },
  ],
  cursor: { stream_id: id(5), sequence: '7' },
} as unknown as CaptureSnapshotDto

type Effect = SupportedEffectPreviewDto

const change = (
  key: Key,
  kind: Effect['kind'],
  label: string,
  inputs: Effect['inputs'],
  dependencies: string[] = [],
): Effect => ({
  operation_key: KEYS[key],
  part_subject_id: key === 'maker' ? MAKER_DRAFT : PART,
  kind,
  label,
  dependencies,
  inputs,
})

/** The two datasheet files of the new manufacturer part (`manufacturerDatasheetEffects`). */
const makerFiles = (): Effect[] =>
  (['Datasheet', 'Datasheet (full document)'] as const).map((comment, n) =>
    change(
      n ? 'book' : 'pages',
      'manufacturer_datasheet',
      `Attach “${comment}” to the manufacturer part`,
      { manufacturer_part_operation_key: KEYS.manufacturerPart, comment },
      [KEYS.manufacturerPart, ...(n ? [KEYS.pages] : [])],
    ),
  )

interface Extras {
  /** The manufacturer part is of a maker the round creates. */
  drafted?: boolean
  /** The manufacturer part gets pages of a data book, and the book beside them. */
  files?: boolean
}

/** The round's changes. */
export function partEffects({ drafted = false, files = false }: Extras = {}): Effect[] {
  const maker = change('maker', 'create_manufacturer', 'Create new manufacturer company', {
    name: 'SEEQ',
    is_manufacturer: 'true',
    is_supplier: 'false',
  })
  return [
    ...(drafted ? [maker] : []),
    change('tolerance', 'parameter_change', 'Change a parameter’s value', {
      part: '144',
      template: '211',
      parameter: '3001',
      data: '1%',
      expected: '5%',
    }),
    change('grade', 'parameter_change', 'Change a parameter’s value', {
      part: '144',
      template: '212',
      parameter: '3002',
      data: 'Military',
      expected: 'Commercial',
    }),
    change(
      'manufacturerPart',
      'add_manufacturer_part',
      'Add a manufacturer part to the Part',
      {
        part: '144',
        ...(drafted ? { manufacturer_operation_key: KEYS.maker } : { manufacturer: '7001' }),
        MPN: 'RC0603',
      },
      drafted ? [KEYS.maker] : [],
    ),
    change(
      'supplierPart',
      'add_supplier_part',
      'Add a supplier part to the Part',
      {
        part: '144',
        supplier: '7002',
        SKU: '603-RC0603',
        manufacturer_part_operation_key: KEYS.manufacturerPart,
      },
      [KEYS.manufacturerPart],
    ),
    ...(files ? makerFiles() : []),
  ]
}

export const partPreview: ManualPreviewDto = {
  id: id(50),
  batch_id: BATCH_ID,
  selected_lot_ids: [LOT],
  remaining_lot_ids: [],
  plan_sha256: 'a'.repeat(64),
  review_fingerprint: 'b'.repeat(64),
  target_revision: '1',
  capability: 'owned-fake-effects/5',
  part_attachments: [],
  evidence: [],
  media_inputs_sha256: 'd'.repeat(64),
  supported_effects: partEffects(),
  effects: [
    {
      lot_id: LOT,
      lot_label: '10 kΩ resistors (reel)',
      part_id: '144',
      part_label: 'RES-0144',
      quantity: '25',
      location_id: '43',
      location_label: 'Drawer 43',
      contribution_key: id(101),
      barcode: `bi1:${id(4)}:${id(101)}`,
    },
  ],
}

const node = (
  value: Pick<PreparationNodeDto, 'key' | 'kind' | 'label'> & Partial<PreparationNodeDto>,
): PreparationNodeDto => ({
  state: 'new',
  parent_key: null,
  location_key: null,
  lot_id: null,
  part_subject_id: null,
  detail: null,
  ...value,
})

const partRow = (
  key: Key,
  value: Pick<PreparationNodeDto, 'kind' | 'label'> & Partial<PreparationNodeDto>,
) =>
  node({
    key: `existing_part:${KEYS[key]}`,
    parent_key: `part:${PART}`,
    part_subject_id: PART,
    ...value,
  })

export const partNodes: PreparationNodeDto[] = [
  node({ key: 'location:43', kind: 'location', label: 'Drawer 43', state: 'exists' }),
  node({
    key: `part:${PART}`,
    kind: 'part',
    label: 'RES-0144',
    state: 'exists',
    part_subject_id: PART,
  }),
  partRow('tolerance', {
    kind: 'parameter',
    label: 'Tolerance',
    state: 'update',
    changes: [{ field: 'Tolerance', before: '5%', after: '1%' }],
  }),
  partRow('grade', {
    kind: 'parameter',
    label: 'Parameter 212',
    state: 'update',
    changes: [{ field: 'Parameter 212', before: 'Commercial', after: 'Military' }],
  }),
  partRow('manufacturerPart', { kind: 'manufacturer_part', label: 'RC0603 · Yageo' }),
  partRow('supplierPart', { kind: 'supplier_part', label: '603-RC0603 · Mouser' }),
  node({
    key: `stock:${LOT}`,
    kind: 'stock_item',
    label: '10 kΩ resistors (reel) · 25',
    parent_key: `part:${PART}`,
    location_key: 'location:43',
    lot_id: LOT,
    part_subject_id: PART,
  }),
]

type Result = Partial<SupportedEffectResultDto>
export type Results = Partial<Record<Key, Result>>

/** Every write confirmed. A changed value keeps its own row; the others are new records. */
export const MADE: Required<Results> = {
  maker: { certainty: 'confirmed', remote_pks: ['7101'] },
  tolerance: { certainty: 'confirmed', remote_pks: ['3001'] },
  grade: { certainty: 'confirmed', remote_pks: ['3002'] },
  manufacturerPart: { certainty: 'confirmed', remote_pks: ['8101'] },
  supplierPart: { certainty: 'confirmed', remote_pks: ['8201'] },
  pages: { certainty: 'confirmed', remote_pks: ['8301'], verification: 'matches' },
  book: { certainty: 'confirmed', remote_pks: ['8302'], verification: 'matches' },
}

/** A lost value change whose check found the parameter holding something else. */
export const DIFFERS: Result = {
  certainty: 'unknown',
  remote_pks: ['3002'],
  verification: 'missing_or_changed',
  effect_answers: {
    lost: null,
    check: { remote_pk: '3002', found: 'differs', fields: ['data'], keepable: true },
  },
}

/** A stopped round with what became of each change; one not named was never sent, or is ruled out. */
export function partRun(results: Results, extras: Extras = {}): ManualRunDto {
  const keyOf = (effect: Effect) =>
    (Object.keys(KEYS) as Key[]).find((key) => KEYS[key] === effect.operation_key)!

  const supported = settled(
    partEffects(extras).map((effect) => ({
      ...effect,
      certainty: 'none' as const,
      remote_pks: [],
      verification: null,
      recovery_action: null,
      ...results[keyOf(effect)],
    })),
  )
  const unknown = supported.some(({ certainty }) => certainty === 'unknown')
  const complete = supported.every(({ certainty }) => certainty === 'confirmed')
  // The stock is added once every change is made or over (`existing-part-changes.md`).
  const added =
    !unknown && !supported.some(({ recovery_action: action }) => action === 'resume_effect')
  const stock = added ? 'confirmed' : 'none'
  const stockPks = added ? ['7101'] : []

  // Its lot is its own, so `nothingLeft` (`intake-server/src/review/nothing-left.service.ts`) ends these.
  const over = ({ not_sent_because: why }: SupportedEffectResultDto) => why === 'kept_as_found'

  /** The record a change goes on (`goesOn`, `intake-server/src/review/step-record.service.ts`). */
  const recordOf = ({ kind, inputs }: SupportedEffectResultDto): StepRecordDto | undefined => {
    if (kind !== 'manufacturer_datasheet') {
      return inputs.part ? { model: 'part', pk: inputs.part } : undefined
    }
    const maker = supported.find(
      ({ operation_key: key }) => key === inputs.manufacturer_part_operation_key,
    )
    return maker?.certainty === 'confirmed'
      ? { model: 'manufacturerpart', pk: maker.remote_pks[0]! }
      : undefined
  }

  /** What can be said of a change by hand (`handFacts`, `intake-server/src/review/hand-answers.ts`). */
  const answersFor = (effect: SupportedEffectResultDto): HandAnswerDto[] | undefined => {
    const made = effect.conflict === 'record_kept_as_found'
    if (unknown || made || over(effect) || effect.hand_record) {
      return undefined
    }
    return recordOf(effect) ? ['done', 'nothing_to_do'] : ['nothing_to_do']
  }

  const effects = supported.map((effect) => {
    const unmade =
      effect.certainty === 'none' && (effect.rejected || effect.conflict || effect.not_sent_because)
    const on = unmade ? recordOf(effect) : undefined
    const answers = unmade ? answersFor(effect) : undefined
    return {
      ...effect,
      ...(over(effect) ? { needs_nobody: true as const } : {}),
      ...(on ? { goes_on: on } : {}),
      ...(answers ? { hand_answers: answers } : {}),
      // A test's own record, such as one found deleted since.
      ...(effect.goes_on ? { goes_on: effect.goes_on } : {}),
    }
  })
  return {
    run_id: id(60),
    batch_id: BATCH_ID,
    approval_id: id(61),
    preparation_id: partPreview.id,
    round_number: '1',
    approved_at: '2026-12-20T11:00:00.000Z',
    capability: 'owned-fake-effects/5',
    revision: '3',
    state: unknown ? 'recovery_required' : complete ? 'settled_complete' : 'settled_incomplete',
    effect_certainty: stock,
    confirmed_stock_ids: stockPks,
    attributed_stock_ids: stockPks,
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [
      {
        operation_key: LOT,
        lot_id: LOT,
        lot_label: '10 kΩ resistors (reel)',
        quantity: '25',
        certainty: stock,
        remote_pk: stockPks[0] ?? null,
        part_label: 'RES-0144',
        location_label: 'Drawer 43',
      },
    ],
    part_attachments: [],
    part_outputs: [],
    supported_effects: effects,
    cursor: { stream_id: id(5), sequence: '9' },
  }
}

const issue = (code: string, message: string): ManualIssueDto => ({
  code,
  message,
  lot_id: LOT,
  run_id: null,
})

/**
 * What blocks a lot's confirmed changes, as `existingPartScope`
 * (`intake-server/src/review/existing-part-scope.ts`) and `changesUnavailable`
 * (`intake-server/src/review/stage-plan.service.ts`) say it.
 */
export const partIssues: ManualIssueDto[] = [
  issue(
    'existing_value_changed',
    'InvenTree now has “2%” for Tolerance, not the value Review showed. Confirm it again in Records, or clear it.',
  ),
  issue(
    'existing_value_gone',
    'InvenTree has no value for Tolerance that a new one could replace. Clear it in Records.',
  ),
  issue(
    'parameter_fill_no_longer_missing',
    'The target no longer lists Dielectric as missing. Clear the stale fill confirmation in Records before preparing stock.',
  ),
  issue(
    'invalid_parameter_fill',
    'Edit or clear the confirmed parameter value before preparation.',
  ),
  issue(
    'part_locked',
    'This lot’s Part is locked in InvenTree, which would refuse the value for Tolerance. Unlock the Part there, or clear the confirmed values in Records.',
  ),
  issue(
    'parameter_template_deleted',
    'InvenTree no longer has the template of parameter 212, so the Part can’t hold a value for it. Clear the confirmed value in Records.',
  ),
  issue(
    'parameter_value_refused',
    'InvenTree wouldn’t keep the value confirmed for parameter 212 as it is. Use one of its choices, or change it in InvenTree.',
  ),
  issue(
    'parameter_choice_required',
    'Lots for the same Part confirm different values for Tolerance. Confirm the same value for each.',
  ),
  issue(
    'company_part_present',
    'This lot’s Part already has a manufacturer part from Yageo with the MPN “RC-OTHER”. Clear the one chosen in Records, or choose the same MPN.',
  ),
  issue(
    'company_part_choice_required',
    'Lots for the same Part choose different numbers or makers for one supplier part. Choose the same for each, or clear the others in Records.',
  ),
  issue(
    'part_not_purchaseable',
    'This lot’s Part isn’t purchaseable in InvenTree, which refuses its supplier part from Mouser. Mark the Part purchaseable there, or clear the choice in Records.',
  ),
  issue(
    'absence_unproved',
    'InvenTree couldn’t show that this lot’s Part has no supplier part from Mouser, so none is planned. Prepare again, or clear the choice in Records.',
  ),
  issue(
    'existing_part_change_unavailable',
    'This target can’t change what an existing Part already has: it isn’t set up to write those changes. Clear them in Records.',
  ),
  issue(
    'target_choice_changed',
    'Yageo is no longer the manufacturer chosen for this lot’s Part. Read it again in Records and choose again.',
  ),
  issue(
    'inventory_read_unavailable',
    'InvenTree couldn’t show the parameters this lot’s confirmed values are for. No executable preparation was created; prepare again.',
  ),
]
