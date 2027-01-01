import {
  RECORD_BASIS_VERSION,
  type BasisFile,
  type RecordBasis,
} from '#/execution/record-files/basis.ts'
import type { DocumentInput } from '#/execution/record-files/document.ts'
import { statesByKey, writtenRecords } from '#/execution/record-files/outcomes.ts'
import { planSteps } from '#/execution/record-files/targets.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { id, supportedState } from './effects-run-plan.ts'

/** A settled round in which every step was written, its record's ID from 1001, but for `changed`. */
export function settledStates(
  plan: EffectsPlan,
  changed: Record<string, Partial<SupportedState>> = {},
) {
  return statesByKey(
    planSteps(plan).map(({ operationKey, kind }, index) =>
      supportedState({
        operationKey,
        kind,
        certainty: 'confirmed',
        remotePks: [String(1001 + index)],
        ...changed[operationKey],
      }),
    ),
  )
}

export const UNSENT: Partial<SupportedState> = { certainty: 'none', remotePks: [] }

export const basisFile = (n: number, fields: Partial<BasisFile> = {}): BasisFile => ({
  version_id: id(n),
  evidence_id: id(n + 50),
  name: `file-${n}.jpg`,
  sha256: String(n).padStart(64, '0'),
  byte_size: '15',
  media_type: 'image/jpeg',
  ...fields,
})

export function recordBasis(plan: EffectsPlan, fields: Partial<RecordBasis> = {}): RecordBasis {
  return {
    version: RECORD_BASIS_VERSION,
    made_at: '2026-12-01T00:00:00.000Z',
    batch: { id: 'ab12cd34-0000-4000-8000-000000000001', name: 'Shed shelf 3' },
    lots: plan.operations.map(({ operationKey }, index) => ({
      id: operationKey,
      name: `Lot ${index + 1}`,
    })),
    values: {},
    files: [],
    names: {},
    ...fields,
  }
}

/** What a settled round's files are made from. */
export function documentInput(
  plan: EffectsPlan,
  basis: RecordBasis = recordBasis(plan),
  states = settledStates(plan),
): DocumentInput {
  return {
    plan,
    states,
    basis,
    approval: {
      runId: id(911),
      approvalId: id(912),
      planDigest: 'f'.repeat(64),
      round: '3',
      approvedAt: '2026-12-02T00:00:00.000Z',
    },
    written: writtenRecords(plan, states),
    sentAt: new Map(),
    named: new Set(),
  }
}
