// An existing Part a batch adds stock to, as the intake server's records and holdings reads give it.
// The Part follows `existingPartBatch` (`intake-server/tests/support/existing-part-batch.ts`).

import {
  emptySettingsIntent,
  validate,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type ExistingPartHoldingsDto,
  type SupplierDraftRecord,
} from '@invimport/contracts'
import { batch, context, entry, id, partA, ref } from './records-stage'

export type PartChange = NonNullable<BatchRecordDto['part_changes']>[number]

export const PART = { pk: '144', name: 'RES-0144' }
export const LOT_1 = id(101)
export const LOT_2 = id(102)
export const PROPOSAL = id(710)
export const YAGEO = ref(909, 'company')
export const VISHAY = ref(910, 'company')
export const DIGIKEY = ref(911, 'company')
export const DRAFT_MAKER = { draft_id: id(810), kind: 'manufacturer' as const }

/** Both lots use the Part. The batch drafted one manufacturer, and never read Tolerance (211). */
export const partBatch = {
  ...batch,
  target_context_id: context,
  parts: batch.parts.map((part) =>
    part.id === partA
      ? {
          ...part,
          choice: {
            mode: 'set',
            value: {
              observation_id: id(930),
              target_context_id: context,
              model: 'part',
              pk: '144',
            },
          },
        }
      : part,
  ),
  catalogue_drafts: [
    {
      draft_id: DRAFT_MAKER.draft_id,
      kind: 'manufacturer',
      value: { name: 'SEEQ' },
      version: '7',
      actor_id: id(2),
      created_at: '2026-12-20T10:00:00.000Z',
    },
  ],
} as unknown as CaptureSnapshotDto

export const DRAFT_SUPPLIER = { draft_id: id(811), kind: 'company' as const }

/** The batch once its settings add the new supplier Rockby. */
export function withNewSupplier(
  value: Partial<SupplierDraftRecord['value']> = {},
): CaptureSnapshotDto {
  return {
    ...partBatch,
    settings_intent: {
      value: {
        ...emptySettingsIntent(),
        supplier: { absent: false, selection: { mode: 'draft', draft_id: id(811) } },
      },
      default_location_draft: null,
      version: '7',
      actor_id: id(2),
      created_at: '2026-12-20T10:00:00.000Z',
    },
    reference_drafts: [
      {
        ...DRAFT_SUPPLIER,
        value: { name: 'Rockby', description: '', also_manufacturer: false, logo: null, ...value },
        version: '7',
        actor_id: id(2),
        created_at: '2026-12-20T10:00:00.000Z',
      },
    ],
  } as unknown as CaptureSnapshotDto
}

/** What `partHoldingsReader` (`intake-server/src/records/holdings.ts`) gives for the Part. */
export function holdings(value: Partial<ExistingPartHoldingsDto> = {}): ExistingPartHoldingsDto {
  const read: ExistingPartHoldingsDto = {
    target_context_id: context,
    part_pk: PART.pk,
    status: 'found',
    locked: false,
    purchaseable: true,
    parameters: {
      rows: [
        { row_pk: '3001', template_pk: '211', name: 'Tolerance', data: '5%' },
        { row_pk: '3002', template_pk: '212', name: 'Grade', data: 'Commercial' },
        { row_pk: '3003', template_pk: '213', name: 'Power', data: '' },
      ],
      complete: true,
    },
    manufacturer_parts: {
      rows: [{ row_pk: '7101', company_pk: '601', company: 'Vishay', number: 'CRCW-10K' }],
      complete: true,
    },
    supplier_parts: { rows: [], complete: true },
    ...value,
  }
  validate('ExistingPartHoldings', read)
  return read
}

/** The reader reads nothing else once the Part itself isn't found, so every list is null. */
export const unreadHoldings = (status: 'not_found' | 'unavailable') =>
  holdings({
    status,
    purchaseable: null,
    parameters: null,
    manufacturer_parts: null,
    supplier_parts: null,
  })

const owned = { lot_id: LOT_1, part_pk: PART.pk }

/** Research's value for a parameter the Part isn't missing (`parameterChanges` in contracts). */
export const tolerance = (value: Partial<PartChange> = {}): PartChange => ({
  ...owned,
  kind: 'parameter',
  label: 'Tolerance',
  template_pk: '211',
  state: 'needs_confirmation',
  detail: 'Research proposes 1%. Compare it with the value InvenTree has before confirming it.',
  proposed: { value: '1%', proposal_id: PROPOSAL },
  ...value,
})

/** The same once the operator confirmed it over `was`. */
export const confirmedTolerance = (was = '5%', value: Partial<PartChange> = {}): PartChange =>
  tolerance({
    state: 'ready',
    detail: `One approval changes Tolerance from ${was} to 1% on RES-0144.`,
    confirmed: {
      value: '1%',
      source: { kind: 'proposal', proposal_id: PROPOSAL },
      expected: { row_pk: '3001', data: was },
    },
    ...value,
  })

export const makerPart = (value: Partial<PartChange> = {}): PartChange => ({
  ...owned,
  kind: 'manufacturer_part',
  label: 'Manufacturer part',
  state: 'needs_confirmation',
  detail:
    'Research proposes RC0603 from Yageo. Check that RES-0144 has no manufacturer part from them before choosing it.',
  proposed: { value: 'RC0603', company: 'Yageo', proposal_id: PROPOSAL },
  ...value,
})

/** The Part's record, whose decision covers `lots`. */
export function partRecord(changes: PartChange[] = [], value: Partial<BatchRecordDto> = {}) {
  const record = entry({
    key: `part:${partA}`,
    type: 'part',
    label: PART.name,
    mapped: { model: 'part', pk: PART.pk },
    part_ids: [partA],
    lot_ids: [LOT_1, LOT_2],
    match_target: { decision: 'add_stock', part_pk: PART.pk, name: PART.name, lot_ids: [LOT_1] },
    ...(changes.length ? { part_changes: changes } : {}),
    ...value,
  })
  validate('BatchRecord', record)
  return record
}

/** Collects a record page's dirty reports, with a stable callback a source as its owner gives. */
export function dirtyReports() {
  const dirty = new Set<string>()
  const callbacks = new Map<string, (value: boolean) => void>()
  return {
    guarded: () => dirty.size > 0,
    reportFor(source: string) {
      const callback =
        callbacks.get(source) ??
        ((value: boolean) => void (value ? dirty.add(source) : dirty.delete(source)))
      callbacks.set(source, callback)
      return callback
    },
  }
}

/** The record while Match has no decision in force for its lots (`existingOf` in contracts). */
export const searchedAgain = () => partRecord([], { match_target: undefined })
