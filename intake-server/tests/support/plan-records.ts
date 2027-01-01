import {
  validate,
  type BatchRecordDto,
  type BatchRecordsDto,
  type CaptureSnapshotDto,
  type RecordOriginDto,
} from '@invimport/contracts'
import {
  batchRecords,
  captureLot,
  captureSnapshot,
  OPERATOR_LOT,
} from '@invimport/contracts/testing'
import { logicalEffectKey } from '#/execution/effects/effects-plan.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { EXISTING_PART, id, SCOPE } from './effects-run-plan.ts'

/** Who gave some of a record's fields, by the names Records gives them. */
export type Credits = Record<string, Record<string, RecordOriginDto>>

/** The Part that lots of an existing Part are on. */
export const EXISTING_SUBJECT = id(405)

/** The batch `plan` could be of: its new Parts, and its lots with every stock detail the operator can set. */
export function planCapture(plan: EffectsPlan): CaptureSnapshotDto {
  const subjectOf = (key: string | null) =>
    plan.parts.find((part) => logicalEffectKey(part.subjectId, 'create_part') === key)?.subjectId
  return captureSnapshot({
    revision: '2',
    target_context_id: SCOPE.contextId,
    parts: [
      ...plan.parts.map(({ subjectId, spec }) => ({
        id: subjectId,
        label: spec.name,
        revision: '1',
        choice: { mode: 'create' as const, spec },
      })),
      {
        id: EXISTING_SUBJECT,
        label: 'Existing Part',
        revision: '1',
        choice: {
          mode: 'set' as const,
          value: {
            observation_id: id(910),
            target_context_id: SCOPE.contextId,
            model: 'part' as const,
            pk: EXISTING_PART,
          },
        },
      },
    ],
    lots: plan.operations.map((line, index) =>
      captureLot({
        ...OPERATOR_LOT,
        id: line.operationKey,
        label: `Lot ${index + 1}`,
        contribution_key: line.contributionKey,
        part_subject_id: subjectOf(line.partOperationKey) ?? EXISTING_SUBJECT,
        quantity: { mode: 'set', value: line.quantity },
      }),
    ),
    stock: {
      defaults: {},
      lots: plan.operations.map(({ operationKey }) => ({
        lot_id: operationKey,
        batch: { mode: 'set', value: '9402' },
        tags: { mode: 'set', value: ['NOS'] },
        packaging: { mode: 'set', value: { kind: 'tube', seal: 'opened' } },
        condition: { mode: 'set', value: 'ok' },
        notes: { mode: 'set', value: 'Bent' },
        price: { mode: 'set', value: { amount: '1.5', currency: 'AUD' } },
        approximate: { mode: 'set', value: true },
      })),
    },
    observations: [
      {
        id: id(910),
        model: 'part',
        pk: EXISTING_PART,
        target_context_id: SCOPE.contextId,
        label: 'Existing Part',
        observed_at: '2026-11-30T00:00:00.000Z',
      },
    ],
  })
}

/**
 * What the real projection says of the batch `plan` could be of. `credits` changes who gave some of
 * its fields, and `changes` adds to a record; naming one Records doesn't have is refused.
 */
export function planRecords(
  plan: EffectsPlan,
  credits: Credits = {},
  changes: Record<string, Partial<BatchRecordDto>> = {},
): BatchRecordsDto {
  const read = batchRecords(planCapture(plan), {
    stageEffects: true,
    stockDetails: true,
    catalogueCreation: true,
  })

  const found = (key: string) => {
    const record = read.records.find((item) => item.key === key)
    if (!record) {
      throw new Error(`Records has no ${key}`)
    }
    return record
  }

  for (const [key, origins] of Object.entries(credits)) {
    const { fields } = found(key)
    for (const [name, origin] of Object.entries(origins)) {
      const field = fields.find((item) => item.name === name)
      if (!field) {
        throw new Error(`Records has no ${name} on ${key}`)
      }
      field.origin = origin
    }
  }
  for (const [key, change] of Object.entries(changes)) {
    Object.assign(found(key), change)
  }
  validate('BatchRecords', read)
  return read
}
