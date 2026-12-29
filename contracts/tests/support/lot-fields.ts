/** Checked `/7` lot fixtures shared by the field-model and records-projection contract tests. */
import { assert } from 'vitest'
import {
  validate,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
} from '../../src/index.ts'
import { AGENT_LOT, EMPTY_CAPTURE } from '../../src/testing/index.ts'
import { lotFields, type LotField, type LotFieldsInput } from '../../src/lot-fields.ts'

export const context = '3c8d2e51-6e3b-4f9c-8d22-8b7c6d5e4f03'
export const id = (n: number) => `3c8d2e51-6e3b-4f9c-8d22-${n.toString(16).padStart(12, '0')}`

export const part = id(10)
export const lot = id(110)
export const otherLot = id(111)

export const observation = (
  n: number,
  model: string,
  pk: string,
  label: string,
  mapping?: object,
) => ({
  id: id(n),
  model,
  pk,
  ...(mapping ? { mapping } : {}),
  target_context_id: context,
  label,
  observed_at: '2026-12-01T00:00:00.000Z',
})
export const observations = [
  observation(901, 'category', '81', 'Regulators', { kind: 'category' }),
  observation(903, 'parameter_template', '201', 'Output voltage', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(905, 'category_parameter', '301', 'Regulators · Output voltage', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  }),
  observation(909, 'company', '12', 'National Semiconductor', {
    kind: 'company',
    manufacturer: true,
    supplier: false,
  }),
  observation(911, 'part', '77', 'LM337T'),
  observation(912, 'part', '88', 'LM317T'),
]
export const ref = (n: number) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model: found.model, pk: found.pk }
}

export interface CaptureShape {
  lot?: object
  lots?: object[]
  choice?: object
  stock?: object
}

export function capture(shape: CaptureShape = {}): CaptureSnapshotDto {
  const base = (lotId: string, extra: object = {}) => ({
    ...AGENT_LOT,
    id: lotId,
    label: 'Regulator tube',
    revision: '1',
    contribution_key: id(410),
    part_subject_id: part,
    quantity: { mode: 'inherit' },
    location: { mode: 'inherit' },
    ...extra,
  })
  const value = {
    ...EMPTY_CAPTURE,
    id: id(1),
    revision: '9',
    target_context_id: context,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [
      { id: part, label: 'Regulator', revision: '1', choice: shape.choice ?? { mode: 'unset' } },
    ],
    lots: [base(lot, shape.lot), ...(shape.lots ?? []).map((extra) => base(otherLot, extra))],
    notes: [],
    observations,
    ...(shape.stock ? { stock: shape.stock } : {}),
  }
  return value as unknown as CaptureSnapshotDto
}

export const photo = {
  kind: 'media_version',
  evidence_id: id(800),
  version_id: id(801),
  sha256: 'b'.repeat(64),
}
export const photoRef = { kind: 'media_version', version_id: id(801) }
export const datasheet = { kind: 'web_page', url: 'https://example.com/lm337.pdf', title: 'LM337' }
export const observationSet = { kind: 'observation_set', lot_id: lot, version: '1' }

/** Each output is checked against its contract, so no fixture is one the server could not hold. */
export function checked<T extends object>(value: T): T {
  validate('StageProposal', value)
  return value
}

export const material = { prompt: 'Which part number is printed on the tube?', free_text: true }

export const examineIdentity = (values: object) =>
  checked({
    schema_version: 'examine-identity/2',
    subject_id: lot,
    summary: 'Examine read the label.',
    sources: [photo],
    relies_on: { fields: ['identity'], sources: [photo, observationSet] },
    markings: [{ observation_id: id(500), text: ['LM317T'] }],
    candidates: [],
    ...values,
  })

export const examineFacts = (values: object) =>
  checked({
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Examine read the stock details.',
    sources: [photo],
    relies_on: { fields: ['quantity'], sources: [photo, observationSet] },
    ...values,
  })

export const researchIdentity = (values: object) =>
  checked({
    schema_version: 'research-identity/1',
    subject_id: lot,
    summary: 'Research identified the part.',
    sources: [photo, datasheet],
    relies_on: { fields: ['identity'], sources: [photo] },
    resolution: 'resolved',
    ...values,
  })

export const research = (values: object, subject = lot) =>
  checked({
    schema_version: 'research/1',
    subject_id: subject,
    summary: 'Research read the datasheet.',
    sources: [photo, datasheet],
    relies_on: { fields: ['research'], sources: [photo] },
    ...values,
  })

export const proposal = (n: number, value: object) => ({
  id: id(n),
  message_id: id(n + 1),
  value,
  currentness: { state: 'current' },
})
export const job = (n: number, stage: string, proposals: object[]) => ({
  id: id(n),
  subject_id: lot,
  stage,
  state: 'ready',
  proposals,
  questions: [],
})
export const processing = (jobs: object[]) =>
  ({ batch_id: id(1), jobs }) as unknown as ProcessingSnapshotDto

export interface MatchShape {
  merged?: object[]
  state?: string
  settled?: boolean
  keys?: object[]
  identity?: object
  outcome?: object
  target?: object
  candidates?: object[]
}

export const match = (shape: MatchShape = {}) =>
  ({
    batch_id: id(1),
    capture_revision: '9',
    lots: [
      {
        lot_id: lot,
        identity: shape.identity ?? { kind: 'examine', proposal_id: id(600) },
        identity_revision: '2',
        state: shape.state ?? 'clear',
        generation: '2',
        settled_generation: shape.settled === false ? '1' : '2',
        keys: shape.keys ?? [],
        searchable: true,
        candidates: shape.candidates ?? [],
        waits: [],
        merged: shape.merged ?? [],
        ...(shape.outcome ? { outcome: shape.outcome } : {}),
        ...(shape.target ? { target: shape.target } : {}),
      },
    ],
    questions: [],
  }) as unknown as BatchMatchDto

/**
 * Publishing a lot's current facts record its quantity on an agent lot as the estimate, unless the
 * operator has edited the lot (`agents/tools/handlers.service.ts` → `recordLotEstimate`). A lot
 * the test gives an estimate keeps it.
 */
export function recordEstimate(
  snapshot: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto | undefined,
  lotId: string,
) {
  const formed = snapshot.lots.find((item) => item.id === lotId)
  if (
    !formed ||
    formed.origin !== 'agent' ||
    formed.operator_edited ||
    formed.retired ||
    'estimated_quantity' in formed
  ) {
    return snapshot
  }
  const facts = (processing?.jobs ?? [])
    .flatMap((item) => item.proposals)
    .find(
      (item) =>
        item.currentness?.state === 'current' &&
        item.value.schema_version === 'examine-facts/1' &&
        item.value.subject_id === lotId,
    )?.value as { quantity?: { value?: string } } | undefined
  const value = facts?.quantity?.value
  if (value === undefined) {
    return snapshot
  }
  const recorded = structuredClone(snapshot)
  const target = recorded.lots.find((item) => item.id === lotId)
  Object.assign(target ?? {}, { estimated_quantity: value })
  return recorded
}

export function fields(input: Partial<LotFieldsInput>, lotId = lot) {
  const snapshot = recordEstimate(input.capture ?? capture(), input.processing, lotId)
  return lotFields(
    { processing: undefined, mediaKinds: new Map(), ...input, capture: snapshot },
    lotId,
  )
}

export const byKey = (all: readonly LotField[], key: string) => {
  const found = all.find((item) => item.key === key)
  assert.ok(found, `no ${key} field`)
  return found
}

export const examineJob = (...proposals: object[]) => job(700, 'examine', proposals)
export const researchJob = (...proposals: object[]) => job(701, 'research', proposals)

export const PROVISIONAL = {
  low_confidence: 'provisional' as const,
  important_fields: ['quantity' as const],
}
export const HOLDING = {
  low_confidence: 'holding' as const,
  important_fields: ['quantity' as const],
}

export const twoCandidates = examineIdentity({
  candidates: [
    {
      mpn: 'LM317T',
      manufacturer: 'Texas Instruments',
      confidence: 'high',
      sources: [photoRef],
      reason: 'Printed on the tube.',
    },
    { mpn: 'LM317', manufacturer: 'ON Semi', confidence: 'low', sources: [photoRef] },
  ],
  maker: {
    name: 'National Semiconductor',
    method: 'logo',
    confidence: 'medium',
    sources: [photoRef],
  },
  questions: { mpn: material },
})

export const merged = (
  mpn: string | null,
  manufacturer: string | null,
  stage = 'examine',
  from = 600,
) => [
  ...(mpn ? [{ field: 'mpn', value: mpn, stage, proposal_id: id(from) }] : []),
  ...(manufacturer
    ? [{ field: 'manufacturer', value: manufacturer, stage, proposal_id: id(from) }]
    : []),
]
