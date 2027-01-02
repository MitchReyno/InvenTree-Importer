import { AGENT_LOT, captureSnapshot } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { fixtureScope } from './scope'

/** IDs for identity-answer fixtures; the counter keeps them stable in each test file. */
export const identityId = (n: number) =>
  `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

/** The target the page is connected to, which a batch's own must be (`requireCurrentTargetContext`). */
const context = fixtureScope.targetContextId

export const IDENTITY_IDS = {
  lot: identityId(101),
  part: identityId(201),
  category: identityId(901),
  company: identityId(902),
}

const observation = (id: string, model: string, pk: string, label: string, mapping: object) => ({
  id,
  model,
  pk,
  target_context_id: context,
  label,
  observed_at: '2026-12-01T00:00:00.000Z',
  mapping,
})

/** A reference to a fixture observation, as a spec holds it. */
export const identityRef = (id: string, model: string, pk: string) => ({
  observation_id: id,
  target_context_id: context,
  model,
  pk,
})

/** A new Part's spec, with the manufacturer given. */
export const identitySpec = (manufacturer: object | null = null) => ({
  name: 'Red LED',
  category: identityRef(IDENTITY_IDS.category, 'category', '81'),
  parameters: [],
  manufacturer,
  supplier: null,
  tags: [],
})

/**
 * A batch with one agent-made LED lot, an observed category and Lite-On as a manufacturer;
 * `part` links the lot to a Part with that choice. Checked against the contract, `overrides` too.
 */
export function identityBatch(
  part?: { mode: 'unset' } | { mode: 'create'; spec: object } | { mode: 'set'; value: object },
  overrides: object = {},
) {
  return captureSnapshot({
    id: identityId(1),
    title: 'Bench drawer',
    revision: '9',
    cursor: { stream_id: identityId(2), sequence: '9' },
    target_context_id: context,
    defaults: { location: { mode: 'unset' } },
    parts: part ? [{ id: IDENTITY_IDS.part, label: 'Red LED', revision: '1', choice: part }] : [],
    lots: [
      {
        ...AGENT_LOT,
        id: IDENTITY_IDS.lot,
        label: 'LED 0603 red',
        revision: '1',
        contribution_key: identityId(301),
        part_subject_id: part ? IDENTITY_IDS.part : null,
        quantity: { mode: 'inherit' },
        location: { mode: 'inherit' },
      },
    ],
    observations: [
      observation(IDENTITY_IDS.category, 'category', '81', 'LEDs', { kind: 'category' }),
      observation(IDENTITY_IDS.company, 'company', '61', 'Lite-On', {
        kind: 'company',
        manufacturer: true,
        supplier: false,
      }),
    ],
    ...overrides,
  } as Partial<CaptureSnapshotDto>)
}
