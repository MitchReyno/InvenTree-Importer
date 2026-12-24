import type { MatchReader } from '#/inventory/match-reads.ts'

const unavailable = async () => ({ kind: 'unavailable', reason: 'transport' }) as const

/** Every record read by PK failing, for a reader whose test only lists. */
export const unreadRecords: Omit<MatchReader, 'targetContextId' | 'list'> = {
  category: unavailable,
  part: unavailable,
  stock: unavailable,
  partFlags: unavailable,
  template: unavailable,
  company: unavailable,
}
