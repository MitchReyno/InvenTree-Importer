// Fixtures shared by the RecordsStage component tests.

import { captureSnapshot, OPERATOR_LOT, EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  BatchRecordDto,
  BatchRecordsDto,
  CaptureSnapshotDto,
  InventoryPartSpecDto,
} from '@invimport/contracts'

import { fixtureScope } from './render'

export const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'

export const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

type Model = 'category' | 'parameter_template' | 'category_parameter' | 'company'

const observation = (n: number, model: Model, pk: string, label: string, mapping: object) => ({
  id: id(n),
  model,
  pk,
  mapping,
  target_context_id: context,
  label,
  observed_at: '2026-11-06T00:00:00.000Z',
})

export const observations = [
  observation(901, 'category', '81', 'Resistors', { kind: 'category' }),
  observation(902, 'category', '82', 'Capacitors', { kind: 'category' }),
  observation(903, 'parameter_template', '201', 'Composition', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(904, 'parameter_template', '202', 'Resistor type', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(905, 'category_parameter', '301', 'Resistors · Composition', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  }),
  observation(906, 'category_parameter', '311', 'Resistors · Resistor type', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '202',
  }),
  observation(907, 'category_parameter', '312', 'Capacitors · Composition', {
    kind: 'category_parameter',
    category_id: '82',
    template_id: '201',
  }),
  observation(908, 'category_parameter', '313', 'Capacitors · Resistor type', {
    kind: 'category_parameter',
    category_id: '82',
    template_id: '202',
  }),
  observation(915, 'parameter_template', '209', 'Legacy note', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: false,
  }),
  observation(909, 'company', '12', 'Yageo', {
    kind: 'company',
    manufacturer: true,
    supplier: true,
  }),
  observation(910, 'company', '601', 'Vishay', {
    kind: 'company',
    manufacturer: true,
    supplier: false,
  }),
  observation(911, 'company', '602', 'DigiKey', {
    kind: 'company',
    manufacturer: false,
    supplier: true,
  }),
]

export const ref = <M extends Model>(n: number, model: M) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model, pk: found.pk }
}

export const partA = id(10)
export const partB = id(11)
export const partC = id(12)
const specA: InventoryPartSpecDto = {
  name: 'Carbon film resistor',
  category: ref(901, 'category'),
  parameters: [
    {
      template: ref(903, 'parameter_template'),
      category_mapping: ref(905, 'category_parameter'),
      value: 'Carbon',
    },
  ],
  manufacturer: { company: ref(909, 'company'), mpn: 'CF-47' },
  supplier: { company: ref(909, 'company'), sku: 'S-47' },
  tags: ['SMD'],
  description: 'Through-hole',
}
const specB: InventoryPartSpecDto = {
  name: 'Ceramic capacitor',
  category: ref(902, 'category'),
  parameters: [
    {
      template: ref(903, 'parameter_template'),
      category_mapping: ref(907, 'category_parameter'),
      value: 'Ceramic',
    },
  ],
  manufacturer: null,
  supplier: { company: ref(909, 'company'), sku: 'S-100' },
  tags: [],
}

const lot = (n: number, part: string | null) => ({
  ...OPERATOR_LOT,
  id: id(100 + n),
  label: `Lot ${n}`,
  revision: '1',
  contribution_key: id(200 + n),
  part_subject_id: part,
  quantity: { mode: 'set', value: '5' },
  location: { mode: 'unset' },
})

export const batch = {
  ...EMPTY_CAPTURE,
  id: id(1),
  target_context_id: context,
  revision: '7',
  archived: false,
  parts: [
    { id: partA, label: 'A', revision: '1', choice: { mode: 'create', spec: specA } },
    { id: partB, label: 'B', revision: '1', choice: { mode: 'create', spec: specB } },
    { id: partC, label: 'Unknown resistor', revision: '1', choice: { mode: 'unset' } },
  ],
  lots: [lot(1, partA), lot(2, partA), lot(3, partB), lot(4, partC)],
  defaults: {
    location: {
      mode: 'set',
      value: { observation_id: id(920), target_context_id: context, model: 'location', pk: '43' },
    },
  },
  observations,
  notes: [],
} as unknown as CaptureSnapshotDto

const { notes: _notes, ...whole } = JSON.parse(
  JSON.stringify(batch).replaceAll(context, fixtureScope.targetContextId),
) as CaptureSnapshotDto

/** The same batch as the server reads it out whole, in the target the page is connected to. */
export const readBatch = captureSnapshot({ ...whole, defaults: { location: { mode: 'unset' } } })

/** What the server reads out after one more edit, or a record read when `edited` is false. */
export const afterEvent = (
  before: CaptureSnapshotDto,
  change: Partial<CaptureSnapshotDto>,
  { edited = true } = {},
): CaptureSnapshotDto => ({
  ...before,
  ...change,
  revision: edited ? String(Number(before.revision) + 1) : before.revision,
  cursor: { ...before.cursor, sequence: String(Number(before.cursor.sequence) + 1) },
})

export const operatorOrigin = { kind: 'operator' as const }
export const research = { kind: 'step' as const, step: 'research' as const, proposal_id: id(710) }

export const entry = (
  value: Partial<BatchRecordDto> & Pick<BatchRecordDto, 'key' | 'type' | 'label'>,
) =>
  ({
    state: 'exists',
    target: null,
    fields: [],
    part_ids: [],
    lot_ids: [],
    decision: null,
    ...value,
  }) as BatchRecordDto

export const records: BatchRecordsDto = {
  batch_id: batch.id,
  revision: '7',
  counts: [
    { type: 'category', new: 0, existing: 2, decide: 0 },
    { type: 'company', new: 0, existing: 2, decide: 0 },
    { type: 'part', new: 2, existing: 0, decide: 1 },
    { type: 'manufacturer_part', new: 1, existing: 0, decide: 0 },
    { type: 'supplier_part', new: 2, existing: 0, decide: 0 },
    { type: 'parameter_template', new: 0, existing: 1, decide: 0 },
    { type: 'parameter', new: 2, existing: 0, decide: 0 },
    { type: 'location', new: 0, existing: 0, decide: 0 },
    { type: 'stock_item', new: 4, existing: 0, decide: 0 },
    { type: 'tag', new: 0, existing: 1, decide: 0 },
  ],
  records: [
    entry({
      key: 'company:supplier:12',
      type: 'company',
      label: 'Yageo',
      target: { kind: 'company', role: 'supplier', pk: '12' },
      part_ids: [partA, partB],
      lot_ids: [id(101), id(102), id(103)],
    }),
    entry({
      key: `part:${partA}`,
      type: 'part',
      label: 'Carbon film resistor',
      state: 'new',
      target: { kind: 'part', part_subject_id: partA },
      part_ids: [partA],
      lot_ids: [id(101), id(102)],
      fields: [
        { name: 'name', value: 'Carbon film resistor', origin: operatorOrigin },
        { name: 'description', value: 'Through-hole', origin: operatorOrigin },
        { name: 'category', value: 'Resistors', origin: research },
        { name: 'tags', value: 'SMD', origin: research },
      ],
    }),
    entry({
      key: `part:${partC}`,
      type: 'part',
      label: 'Unknown resistor',
      state: 'choose',
      part_ids: [partC],
      lot_ids: [id(104)],
      decision: {
        code: 'part_choice_required',
        detail: 'Choose an existing Part or start a new one.',
      },
    }),
    entry({
      key: `supplier_part:${partA}`,
      type: 'supplier_part',
      label: 'S-47 · Carbon film resistor',
      state: 'new',
      target: { kind: 'supplier_part', part_subject_id: partA },
      part_ids: [partA],
      lot_ids: [id(101), id(102)],
      fields: [
        { name: 'company', value: 'Yageo', origin: operatorOrigin },
        { name: 'sku', value: 'S-47', origin: operatorOrigin },
      ],
    }),
    entry({
      key: 'parameter_template:201',
      type: 'parameter_template',
      label: 'Composition',
      target: { kind: 'parameter_template', pk: '201' },
      part_ids: [partA, partB],
      lot_ids: [id(101), id(102), id(103)],
    }),
  ],
}

export async function open(user: ReturnType<typeof userEvent.setup>, type: RegExp, record: string) {
  await user.click(await screen.findByRole('button', { name: type }))
  await user.click(screen.getByRole('button', { name: record }))
}
