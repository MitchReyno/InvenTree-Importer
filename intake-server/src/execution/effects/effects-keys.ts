import { createHash } from 'node:crypto'

import { canonical } from '@invimport/contracts/json'

/** A stable UUID-shaped key for one logical effect of a subject. */
export function logicalEffectKey(subjectId: string, kind: string, discriminator = '') {
  const hex = createHash('sha256')
    .update(canonical({ subjectId, kind, discriminator }))
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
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
