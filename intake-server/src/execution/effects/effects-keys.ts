import { createHash } from 'node:crypto'
import { canonical } from '@invimport/contracts/json'
import { id, pk } from '#/execution/plan.ts'

/** A stable UUID-shaped key for one logical effect of a subject. */
export function logicalEffectKey(subjectId: string, kind: string, discriminator = '') {
  const hex = createHash('sha256')
    .update(canonical({ subjectId, kind, discriminator }))
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function companyCreateKey(draftId: string) {
  return logicalEffectKey(draftId, 'create_company')
}

/** A plan object with exactly these keys; anything else is not an effects plan. */
export function planRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== [...keys].sort().join(',')
  ) {
    throw new Error('invalid_effects_plan')
  }
  return value as Record<string, unknown>
}

/** The confirmed create of an earlier run of the source that made the record. */
export interface RecordPrior {
  runId: string
  intentId: string
  pk: string
}

export function recordPrior(value: unknown): RecordPrior | null {
  if (value === null) {
    return null
  }
  const prior = planRecord(value, ['runId', 'intentId', 'pk'])
  id(prior.runId)
  id(prior.intentId)
  pk(prior.pk)
  return prior as unknown as RecordPrior
}
