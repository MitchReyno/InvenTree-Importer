import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import type {
  CaptureCatalogueDraftRecordDto,
  CaptureSnapshotDto,
  EffectAnswersDto,
  ManualIssueDto,
  ManualPreviewDto,
  ManualRunDto,
  PreparationNodeDto,
  SupportedEffectPreviewDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'

/**
 * One lot whose Part needs new categories, parameter templates, template links and a
 * manufacturer, as the intake server prepares and applies it under `/5`. The effects follow
 * `partEffects` and `catalogueEffects` (`intake-server/src/execution/effects`), the rows
 * `preparationTree` and the results `manualRunSnapshot` (`intake-server/src/review`).
 */
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const CONTEXT = id(3)
export const BATCH_ID = id(1)
export const LOT = id(100)
export const PART = id(200)

export const DRAFTS = {
  memory: id(801),
  eprom: id(802),
  accessTime: id(803),
  grade: id(804),
  windowed: id(805),
  accessTimeLink: id(806),
  gradeLink: id(807),
  windowedLink: id(808),
  supplyLink: id(809),
  maker: id(810),
}
type DraftName = keyof typeof DRAFTS

/** The operation key of a draft's create. */
export const KEYS = Object.fromEntries(
  Object.keys(DRAFTS).map((name, index) => [name, id(901 + index)]),
) as Record<DraftName, string>
export const PART_KEY = id(950)

const observation = (n: number, model: string, pk: string, label: string, mapping = {}) => ({
  id: id(n),
  target_context_id: CONTEXT,
  model,
  pk,
  label,
  mapping: { kind: model, ...mapping },
  observed_at: '2026-12-20T09:00:00.000Z',
})

const mapped = (n: number, model: string, pk: string) => ({
  observation_id: id(n),
  target_context_id: CONTEXT,
  model,
  pk,
})

const circuits = mapped(701, 'category', '81')
const supply = mapped(702, 'parameter_template', '205')

const draft = (name: DraftName, kind: string, value: object) =>
  ({
    draft_id: DRAFTS[name],
    kind,
    value,
    version: '7',
    actor_id: id(2),
    created_at: '2026-12-20T10:00:00.000Z',
  }) as unknown as CaptureCatalogueDraftRecordDto

const drafted = (name: DraftName, kind: string) => ({ draft_id: DRAFTS[name], kind })

const template = (name: string, value: object = {}) => ({
  name,
  units: null,
  choices: [],
  checkbox: false,
  ...value,
})

const inEprom = { category: drafted('eprom', 'category') }

const parameter = (name: DraftName, link: DraftName, value: string) => ({
  template: drafted(name, 'parameter_template'),
  category_mapping: drafted(link, 'category_parameter'),
  value,
})

const SPEC = {
  name: '27C256 EPROM',
  category: drafted('eprom', 'category'),
  parameters: [
    parameter('accessTime', 'accessTimeLink', '150 ns'),
    parameter('grade', 'gradeLink', 'Commercial'),
    parameter('windowed', 'windowedLink', 'True'),
    {
      template: supply,
      category_mapping: drafted('supplyLink', 'category_parameter'),
      value: '5 V',
    },
  ],
  manufacturer: { company: drafted('maker', 'manufacturer'), mpn: 'DQ27C256-15' },
  supplier: { company: mapped(704, 'company', '72'), sku: 'DS-27C256' },
  tags: [],
}

export const catalogueBatch = {
  ...EMPTY_CAPTURE,
  id: BATCH_ID,
  source_id: id(4),
  actor_id: id(2),
  target_context_id: CONTEXT,
  title: 'EPROM tubes',
  revision: '7',
  archived: false,
  updated_at: '2026-12-20T10:00:00.000Z',
  defaults: {
    quantity: { mode: 'unknown' },
    location: { mode: 'set', value: mapped(703, 'location', '43') },
  },
  parts: [
    { id: PART, label: '27C256 EPROM', revision: '1', choice: { mode: 'create', spec: SPEC } },
  ],
  lots: [
    {
      ...OPERATOR_LOT,
      id: LOT,
      label: '27C256 EPROMs (tube)',
      revision: '1',
      contribution_key: id(101),
      part_subject_id: PART,
      quantity: { mode: 'set', value: '12' },
      location: { mode: 'inherit' },
    },
  ],
  notes: [],
  observations: [
    observation(701, 'category', '81', 'Integrated circuits'),
    observation(702, 'parameter_template', '205', 'Supply voltage', {
      model_type: 'part.part',
      enabled: true,
    }),
    observation(703, 'location', '43', 'Drawer 43'),
    observation(704, 'company', '72', 'DigiKey', { manufacturer: false, supplier: true }),
  ],
  catalogue_drafts: [
    draft('memory', 'category', { name: 'Memory', parent: circuits }),
    draft('eprom', 'category', { name: 'EPROM', parent: drafted('memory', 'category') }),
    draft('accessTime', 'parameter_template', template('Access time', { units: 'ns' })),
    draft(
      'grade',
      'parameter_template',
      template('Grade', { choices: ['Commercial', 'Industrial', 'Military'] }),
    ),
    draft('windowed', 'parameter_template', template('Windowed', { checkbox: true })),
    draft('accessTimeLink', 'category_parameter', {
      ...inEprom,
      template: drafted('accessTime', 'parameter_template'),
    }),
    draft('gradeLink', 'category_parameter', {
      ...inEprom,
      template: drafted('grade', 'parameter_template'),
    }),
    draft('windowedLink', 'category_parameter', {
      ...inEprom,
      template: drafted('windowed', 'parameter_template'),
    }),
    draft('supplyLink', 'category_parameter', { ...inEprom, template: supply }),
    draft('maker', 'manufacturer', { name: 'SEEQ' }),
  ],
  cursor: { stream_id: id(5), sequence: '7' },
} as unknown as CaptureSnapshotDto

type Effect = SupportedEffectPreviewDto

const create = (
  name: DraftName,
  kind: Effect['kind'],
  label: string,
  inputs: Effect['inputs'],
  dependencies: string[] = [],
): Effect => ({
  operation_key: KEYS[name],
  part_subject_id: DRAFTS[name],
  kind,
  label,
  dependencies,
  inputs,
})

const createTemplate = (
  name: DraftName,
  label: string,
  { units = '', checkbox = false, choices = [] as string[] } = {},
): Effect => ({
  ...create(name, 'create_template', 'Create new parameter template', {
    name: label,
    units,
    checkbox: String(checkbox),
    choice_count: String(choices.length),
    choices_sha256: 'c'.repeat(64),
  }),
  ...(choices.length ? { choices } : {}),
})

const createLink = (name: DraftName, made?: DraftName) =>
  create(
    name,
    'create_category_link',
    'Add the parameter to the category',
    {
      category_operation_key: KEYS.eprom,
      ...(made ? { template_operation_key: KEYS[made] } : { template: '205' }),
    },
    [KEYS.eprom, ...(made ? [KEYS[made]] : [])],
  )

const ofPart = (n: number, kind: Effect['kind'], label: string, inputs: Effect['inputs']) => ({
  operation_key: id(n),
  part_subject_id: PART,
  kind,
  label,
  dependencies: [PART_KEY],
  inputs,
})

export const PARAMETER_KEY = id(951)
export const SUPPLY_VALUE_KEY = id(954)
export const MANUFACTURER_PART_KEY = id(955)
export const SUPPLIER_PART_KEY = id(956)
export const BARCODE_KEY = id(960)

const effects: Effect[] = [
  create('memory', 'create_category', 'Create new category', { name: 'Memory', parent: '81' }),
  create(
    'eprom',
    'create_category',
    'Create new category',
    { name: 'EPROM', parent_operation_key: KEYS.memory },
    [KEYS.memory],
  ),
  createTemplate('accessTime', 'Access time', { units: 'ns' }),
  createLink('accessTimeLink', 'accessTime'),
  createTemplate('grade', 'Grade', { choices: ['Commercial', 'Industrial', 'Military'] }),
  createLink('gradeLink', 'grade'),
  createTemplate('windowed', 'Windowed', { checkbox: true }),
  createLink('windowedLink', 'windowed'),
  createLink('supplyLink'),
  create('maker', 'create_manufacturer', 'Create new manufacturer company', {
    name: 'SEEQ',
    is_manufacturer: 'true',
    is_supplier: 'false',
  }),
  {
    operation_key: PART_KEY,
    part_subject_id: PART,
    kind: 'create_part',
    label: 'Create one shared Part',
    dependencies: Object.values(KEYS).filter((key) => key !== KEYS.memory),
    inputs: { name: '27C256 EPROM', category_operation_key: KEYS.eprom, tags: '[]' },
  },
  ofPart(951, 'parameter', 'Create mapped parameter', {
    template_operation_key: KEYS.accessTime,
    data: '150 ns',
  }),
  ofPart(952, 'parameter', 'Create mapped parameter', {
    template_operation_key: KEYS.grade,
    data: 'Commercial',
  }),
  ofPart(953, 'parameter', 'Create mapped parameter', {
    template_operation_key: KEYS.windowed,
    data: 'True',
  }),
  ofPart(954, 'parameter', 'Create mapped parameter', { template: '205', data: '5 V' }),
  ofPart(955, 'manufacturer', 'Create manufacturer relationship', {
    manufacturer_operation_key: KEYS.maker,
    MPN: 'DQ27C256-15',
  }),
  {
    ...ofPart(956, 'supplier', 'Create supplier relationship', {
      supplier: '72',
      SKU: 'DS-27C256',
    }),
    dependencies: [PART_KEY, MANUFACTURER_PART_KEY],
  },
  {
    operation_key: BARCODE_KEY,
    part_subject_id: LOT,
    kind: 'link_stock_barcode',
    label: 'Link the stock item to its intake barcode',
    dependencies: [LOT],
    inputs: { barcode: `bi1:${id(4)}:${id(101)}` },
  },
]

export const MAKER_FILE_KEY = id(961)

/** The round with an unsent datasheet for the new Part's manufacturer part, held while that isn't usable. */
export function withMakerFile(run: ManualRunDto): ManualRunDto {
  const all = run.supported_effects!

  const effectOf = (key: string) => all.find((effect) => effect.operation_key === key)!

  const file: SupportedEffectResultDto = {
    ...effectOf(SUPPLIER_PART_KEY),
    ...ofPart(961, 'manufacturer_datasheet', 'Attach “Datasheet” to the manufacturer part', {
      manufacturer_part_operation_key: MANUFACTURER_PART_KEY,
      comment: 'Datasheet',
    }),
    dependencies: [MANUFACTURER_PART_KEY],
    ...(isUsable(effectOf(MANUFACTURER_PART_KEY)) ? {} : { recovery_action: null }),
  }
  return { ...run, supported_effects: [...all, file] }
}

export const cataloguePreview: ManualPreviewDto = {
  id: id(50),
  batch_id: BATCH_ID,
  selected_lot_ids: [LOT],
  remaining_lot_ids: [],
  plan_sha256: 'a'.repeat(64),
  review_fingerprint: 'b'.repeat(64),
  target_revision: '1',
  capability: 'owned-fake-effects/5',
  part_attachments: [],
  attachments: [],
  evidence: [],
  media_inputs_sha256: 'd'.repeat(64),
  supported_effects: effects,
  catalogue_notes: [{ operation_key: KEYS.maker, existing: { pk: '64', label: 'Seeq' } }],
  effects: [
    {
      lot_id: LOT,
      lot_label: '27C256 EPROMs (tube)',
      part_id: null,
      part_operation_key: PART_KEY,
      part_label: '27C256 EPROM',
      quantity: '12',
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

const newKey = (prefix: string, name: DraftName) => `${prefix}:new:${DRAFTS[name]}`

export const NODE_KEYS = {
  memory: newKey('category', 'memory'),
  eprom: newKey('category', 'eprom'),
  accessTime: newKey('template', 'accessTime'),
  grade: newKey('template', 'grade'),
  windowed: newKey('template', 'windowed'),
  supplyLink: newKey('link', 'supplyLink'),
  maker: newKey('company', 'maker'),
}

const link = (name: DraftName, label: string) =>
  node({
    key: newKey('link', name),
    kind: 'category_parameter',
    label: `${label} in EPROM`,
    parent_key: NODE_KEYS.eprom,
  })

const partRow = (key: string, kind: PreparationNodeDto['kind'], label: string) =>
  node({ key, kind, label, parent_key: `part:${PART}`, part_subject_id: PART })

export const catalogueNodes: PreparationNodeDto[] = [
  node({ key: 'category:81', kind: 'category', label: 'Integrated circuits', state: 'exists' }),
  node({
    key: NODE_KEYS.memory,
    kind: 'category',
    label: 'Memory',
    parent_key: 'category:81',
  }),
  node({ key: NODE_KEYS.eprom, kind: 'category', label: 'EPROM', parent_key: NODE_KEYS.memory }),
  node({
    key: NODE_KEYS.accessTime,
    kind: 'parameter_template',
    label: 'Access time',
    detail: 'Units: ns',
  }),
  link('accessTimeLink', 'Access time'),
  node({
    key: NODE_KEYS.grade,
    kind: 'parameter_template',
    label: 'Grade',
    detail: 'Choices: Commercial, Industrial, Military',
  }),
  link('gradeLink', 'Grade'),
  node({
    key: NODE_KEYS.windowed,
    kind: 'parameter_template',
    label: 'Windowed',
    detail: 'Checkbox',
  }),
  link('windowedLink', 'Windowed'),
  link('supplyLink', 'Supply voltage'),
  node({ key: NODE_KEYS.maker, kind: 'company', label: 'SEEQ' }),
  node({ key: 'company:72', kind: 'company', label: 'DigiKey', state: 'exists' }),
  node({ key: 'location:43', kind: 'location', label: 'Drawer 43', state: 'exists' }),
  node({
    key: `part:${PART}`,
    kind: 'part',
    label: '27C256 EPROM',
    parent_key: NODE_KEYS.eprom,
    part_subject_id: PART,
  }),
  partRow(`parameter:${PART}:${KEYS.accessTime}`, 'parameter', 'Access time: 150 ns'),
  partRow(`parameter:${PART}:${KEYS.grade}`, 'parameter', 'Grade: Commercial'),
  partRow(`parameter:${PART}:${KEYS.windowed}`, 'parameter', 'Windowed: True'),
  partRow(`parameter:${PART}:205`, 'parameter', 'Supply voltage: 5 V'),
  partRow(`manufacturer_part:${PART}`, 'manufacturer_part', 'DQ27C256-15 · SEEQ'),
  partRow(`supplier_part:${PART}`, 'supplier_part', 'DS-27C256 · DigiKey'),
  node({
    key: `stock:${LOT}`,
    kind: 'stock_item',
    label: '27C256 EPROMs (tube) · 12',
    parent_key: `part:${PART}`,
    location_key: 'location:43',
    lot_id: LOT,
    part_subject_id: PART,
  }),
]

type Result = Partial<SupportedEffectResultDto>

const UNSENT = {
  certainty: 'none' as const,
  remote_pks: [],
  verification: null,
  recovery_action: null,
}

const created = (pk: number): Result => ({ certainty: 'confirmed', remote_pks: [String(pk)] })

/** When the server takes "Nothing was made" for a create it lost. */
export const NOT_MADE_FROM = '2026-12-20T11:05:00.000Z'

/** The answers the server takes for a create whose record is lost (`supportedEffectResultState`). */
export const lostAnswers = (
  lost: Partial<NonNullable<EffectAnswersDto['lost']>> = {},
  check: EffectAnswersDto['check'] = null,
): EffectAnswersDto => ({
  lost: {
    not_made_from: NOT_MADE_FROM,
    not_made_ready: true,
    matching_stock: [],
    stock_unread: false,
    ...lost,
  },
  check,
})

/** A create whose reply was lost, in a round nothing is working on. */
export const LOST: Result = { certainty: 'unknown', effect_answers: lostAnswers() }

/** The same create while the runner may still be sending it, which takes no answer yet. */
export const SENDING: Result = { certainty: 'unknown' }

/** A create InvenTree answered with its own 400: it made nothing, and is never sent again. */
export const refusal = (...fields: string[]): Result => ({
  rejected: true,
  ...(fields.length ? { refused_fields: fields } : {}),
})

/** A stock line the operator said made nothing, while InvenTree has two items equal to it. */
export const contradictedStock: Result = {
  certainty: 'unknown',
  effect_answers: lostAnswers({
    matching_stock: [
      {
        pk: '7142',
        quantity: '12',
        location_pk: '43',
        batch: '',
        inventree_created: '2026-12-20 22:03',
      },
      {
        pk: '7138',
        quantity: '12',
        location_pk: '43',
        batch: '',
        inventree_created: '2026-12-20 21:40',
      },
    ],
  }),
}

/** A create whose named record holds other values. */
export const differing: Result = {
  certainty: 'unknown',
  verification: 'missing_or_changed',
  effect_answers: lostAnswers(
    {},
    { remote_pk: '640', found: 'differs', fields: ['units', 'description'], keepable: true },
  ),
}

/** A create the operator said made nothing. */
export const NOT_MADE: Result = {
  conflict: 'create_not_made',
  effect_answered_at: '2026-12-20T11:30:00.000Z',
}

/** A create whose record the operator kept though it differs. */
export const kept = (pk: string): Result => ({
  conflict: 'record_kept_as_found',
  effect_answered_at: '2026-12-20T11:30:00.000Z',
  remote_pks: [pk],
  verification: 'missing_or_changed',
})

/** Never sent, since a record it needs is deleted or never made. */
export const RULED_OUT: Result = { target_deleted: true }

/** Every effect sent before this one, confirmed: a round sends them in order and stops at an unknown. */
export function madeBefore(key: string): Record<string, Result> {
  const sent = effects.slice(
    0,
    effects.findIndex((effect) => effect.operation_key === key),
  )
  return Object.fromEntries(
    sent.map((effect, index) => [effect.operation_key, created(601 + index)]),
  )
}

/** A round whose new category EPROM was inspected, and found deleted, after its first link. */
export function categoryDeleted(): Record<string, Result> {
  const lost = [KEYS.gradeLink, KEYS.windowedLink, KEYS.supplyLink, PART_KEY, LOT]
  const onPart = effects.filter((effect) => effect.dependencies.includes(PART_KEY))
  const ruledOut = [...lost, ...onPart.map((effect) => effect.operation_key)]
  return {
    ...changedBefore(PART_KEY, 'eprom'),
    ...Object.fromEntries(ruledOut.map((key) => [key, RULED_OUT])),
  }
}

/** A round stopped before `key` was sent, whose named records were then changed and inspected. */
export function changedBefore(key: string, ...names: DraftName[]): Record<string, Result> {
  const made = madeBefore(key)
  const changed = names.map((name) => [
    KEYS[name],
    { ...made[KEYS[name]], verification: 'missing_or_changed' },
  ])
  return { ...made, ...Object.fromEntries(changed) }
}

type Kinds = ReadonlySet<SupportedEffectResultDto['kind']>

/** The records whose own results hold the steps that need them (`withUnconfirmedDependencies`). */
const HOLDS: Kinds = new Set([
  'create_category',
  'create_template',
  'create_category_link',
  'create_manufacturer',
  'add_manufacturer_part',
  'manufacturer_datasheet',
  'create_stock',
])
/** Steps that only change a record, so a conflict on one leaves nothing unmade (`makesRecord`). */
const CHANGES_ONLY: Kinds = new Set([
  'parameter_change',
  'part_image',
  'link_stock_barcode',
  'stock_tags',
])

const isUsable = ({ certainty, verification }: SupportedEffectResultDto) =>
  certainty === 'confirmed' && (verification === null || verification === 'matches')

/** Whether a step waits for a create or stock line that isn't usable, directly or through a step. */
function isHeld(
  effect: SupportedEffectResultDto,
  all: readonly SupportedEffectResultDto[],
): boolean {
  const { operation_key: own, dependencies, inputs } = effect
  // The plan's stock line names its Part; its result doesn't.
  const needs = [...dependencies, ...Object.values(inputs), ...(own === LOT ? [PART_KEY] : [])]
  return all
    .filter((item) => needs.includes(item.operation_key))
    .some(
      (need) =>
        (HOLDS.has(need.kind) && !isUsable(need)) ||
        (need.certainty === 'none' && isHeld(need, all)),
    )
}

/**
 * What an inactive round offers for an effect, as `supportedEffectResultState` decides it: nothing
 * to resume while any result is unknown, or while something holds it
 * (`withUnconfirmedDependencies`).
 */
function offered(
  effect: SupportedEffectResultDto,
  all: readonly SupportedEffectResultDto[],
): SupportedEffectResultDto['recovery_action'] {
  if (effect.target_deleted || effect.not_sent_because || effect.rejected || effect.conflict) {
    return null
  }
  if (effect.certainty !== 'none') {
    return effect.remote_pks.length === 1 ? 'verify_effect' : null
  }
  return isHeld(effect, all) || all.some(({ certainty }) => certainty === 'unknown')
    ? null
    : 'resume_effect'
}

/** Why a step never sent never will be, when a create it needs made nothing or was kept. */
function ruledOutBy(
  effect: SupportedEffectResultDto,
  all: readonly SupportedEffectResultDto[],
): SupportedEffectResultDto['not_sent_because'] {
  const isOver = effect.rejected || effect.conflict || effect.target_deleted
  if (effect.certainty !== 'none' || isOver) {
    return undefined
  }
  const needs = [...effect.dependencies, ...(effect.operation_key === LOT ? [PART_KEY] : [])]
  const needed = all.filter((item) => needs.includes(item.operation_key))
  for (const need of needed) {
    if (need.conflict === 'record_kept_as_found') {
      return 'kept_as_found'
    }
    const madeNothing =
      need.conflict && need.remote_pks.length === 0 && !CHANGES_ONLY.has(need.kind)
    const because = need.rejected || madeNothing ? 'not_made' : ruledOutBy(need, all)
    if (because) {
      return because
    }
  }
  return undefined
}

/** Each effect with what its round's results rule out and offer, as an inactive round sends it. */
export function settled(states: readonly SupportedEffectResultDto[]): SupportedEffectResultDto[] {
  const impossible = states.find((effect) => effect.rejected && effect.certainty !== 'none')
  if (impossible) {
    throw new Error(`${impossible.kind}: a refusal is never unknown (effects-state.service.ts)`)
  }
  return states
    .map((effect) => {
      const because = ruledOutBy(effect, states)
      return { ...effect, ...(because ? { not_sent_because: because } : {}) }
    })
    .map((effect, _, all) => ({ ...effect, recovery_action: offered(effect, all) }))
}

/** A round that stopped to be checked, with what became of each effect its results name. */
export function catalogueRun(results: Record<string, Result>): ManualRunDto {
  const all: Effect[] = [
    ...effects,
    {
      operation_key: LOT,
      part_subject_id: LOT,
      kind: 'create_stock',
      label: '27C256 EPROMs (tube)',
      dependencies: [],
      inputs: {},
    },
  ]
  const states = all.map((effect) => ({
    ...effect,
    ...UNSENT,
    ...results[effect.operation_key],
  }))
  const supported = settled(states)
  const part = supported.find((effect) => effect.operation_key === PART_KEY)!
  const stock = supported.find((effect) => effect.operation_key === LOT)!
  const unknown = supported.some((effect) => effect.certainty === 'unknown')
  return {
    run_id: id(60),
    batch_id: BATCH_ID,
    approval_id: id(61),
    preparation_id: cataloguePreview.id,
    round_number: '1',
    approved_at: '2026-12-20T11:00:00.000Z',
    capability: 'owned-fake-effects/5',
    revision: '3',
    state: unknown ? 'recovery_required' : 'settled_incomplete',
    // It covers stock and attachments only.
    effect_certainty: stock.certainty,
    confirmed_stock_ids: [],
    attributed_stock_ids: [],
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [
      {
        operation_key: LOT,
        lot_id: LOT,
        lot_label: '27C256 EPROMs (tube)',
        quantity: '12',
        certainty: stock.certainty,
        remote_pk: stock.remote_pks[0] ?? null,
        recovery_allowed: false,
        part_label: '27C256 EPROM',
        location_label: 'Drawer 43',
      },
    ],
    part_attachments: [],
    part_outputs: [
      {
        label: '27C256 EPROM',
        operation_key: PART_KEY,
        part_subject_id: PART,
        spec_sha256: 'e'.repeat(64),
        certainty: part.certainty,
        remote_pks: part.remote_pks,
        usable: part.certainty === 'confirmed',
        verification: null,
      },
    ],
    supported_effects: supported,
    attachments: [],
    cursor: { stream_id: id(5), sequence: '9' },
  }
}

/** What blocks a preparation whose drafts InvenTree would refuse, or couldn’t be asked about. */
export const catalogueIssues: ManualIssueDto[] = [
  {
    code: 'catalogue_record_exists',
    message:
      'InvenTree would refuse the new category “Memory”: it already has this record “Memory”. Use it instead.',
    lot_id: LOT,
    run_id: null,
    catalogue: {
      draft_id: DRAFTS.memory,
      kind: 'category',
      existing: { pk: '612', label: 'Memory' },
    },
  },
  {
    code: 'catalogue_record_exists',
    message:
      'InvenTree would refuse the new template link: it already has this record. Use it instead.',
    lot_id: LOT,
    run_id: null,
    catalogue: {
      draft_id: DRAFTS.supplyLink,
      kind: 'category_parameter',
      existing: { pk: '318', label: 'Category 612 / template 205' },
    },
  },
  {
    code: 'inventory_read_unavailable',
    message:
      'InvenTree couldn’t be checked for the new parameter “Grade”. No executable preparation was created; prepare again.',
    lot_id: LOT,
    run_id: null,
    catalogue: { draft_id: DRAFTS.grade, kind: 'parameter_template', existing: null },
  },
]

/** What blocks a later round whose drafts an earlier one used, and InvenTree or Capture changed. */
export const earlierRoundIssues: ManualIssueDto[] = [
  {
    code: 'target_choice_changed',
    message:
      'The record an earlier round made for the new parameter “Grade” can no longer be used. Look at it in InvenTree, or draft a new one.',
    lot_id: LOT,
    run_id: null,
    catalogue: { draft_id: DRAFTS.grade, kind: 'parameter_template', existing: null },
  },
  {
    code: 'inventory_read_unavailable',
    message:
      'The record an earlier round made for the new manufacturer “SEEQ” couldn’t be read in InvenTree. Prepare again. If it was deleted there, draft a new one.',
    lot_id: LOT,
    run_id: null,
    catalogue: { draft_id: DRAFTS.maker, kind: 'manufacturer', existing: null },
  },
]

/** What preparation says of a draft an earlier round used that it can't use again. */
export const priorDraftIssues: ManualIssueDto[] = [
  {
    code: 'prior_record_spec_changed',
    message:
      'The new category “Memory” was changed after an earlier round used it. Change it back, or draft a new one.',
    lot_id: LOT,
    run_id: null,
    catalogue: { draft_id: DRAFTS.memory, kind: 'category', existing: null },
  },
  {
    code: 'prior_record_unconfirmed',
    message:
      'The new template link was used by an earlier round that hasn’t confirmed its record. Check it in Changes › Added, or draft a new one.',
    lot_id: LOT,
    run_id: null,
    catalogue: { draft_id: DRAFTS.gradeLink, kind: 'category_parameter', existing: null },
  },
]

/** A Part's value that isn't one of its new parameter's choices, found when its lot is prepared. */
export const valueIssue: ManualIssueDto = {
  code: 'catalogue_value_refused',
  message:
    'InvenTree would refuse “Comm”: it isn’t one of the choices of the new parameter “Grade”. Change the value or the draft.',
  lot_id: LOT,
  run_id: null,
  catalogue: { draft_id: DRAFTS.grade, kind: 'parameter_template', existing: null },
}

/** The batch once its manufacturer is renamed to text InvenTree would refuse, with that issue. */
export const refusedText = {
  batch: {
    ...catalogueBatch,
    catalogue_drafts: catalogueBatch.catalogue_drafts.map((item) =>
      item.draft_id === DRAFTS.maker ? { ...item, value: { name: 'SE<b>EQ' } } : item,
    ),
  } as CaptureSnapshotDto,
  issue: {
    code: 'catalogue_draft_refused',
    message:
      'InvenTree would refuse the new manufacturer “SE<b>EQ”: its name would be read as HTML. Change the draft.',
    lot_id: LOT,
    run_id: null,
    catalogue: { draft_id: DRAFTS.maker, kind: 'manufacturer', existing: null },
  } satisfies ManualIssueDto,
}
