/** Fixed IDs for fixtures, so a test's result never depends on random IDs or their order. */
export const TEST_IDS = {
  actor: '10000000-0000-4000-8000-000000000001',
  target: '10000000-0000-4000-8000-000000000002',
  targetContext: '10000000-0000-4000-8000-000000000003',
  history: '10000000-0000-4000-8000-000000000004',
  batch: '20000000-0000-4000-8000-000000000001',
  source: '20000000-0000-4000-8000-000000000002',
  stream: '20000000-0000-4000-8000-000000000003',
  lot: '20000000-0000-4000-8000-00000000000a',
  /** The default lot's contribution key (`captureLot`). */
  note: '20000000-0000-4000-8000-000000000011',
  evidence: '20000000-0000-4000-8000-000000000021',
  version: '20000000-0000-4000-8000-000000000022',
  observation: '20000000-0000-4000-8000-000000000023',
  contribution: 'dfffffff-ffff-4fff-8fff-fffffffffff5',
  job: '30000000-0000-4000-8000-000000000001',
  attempt: '30000000-0000-4000-8000-000000000002',
  /** The proposal that gave the default lot's values (`overrideChange`, `lotValues`). */
  proposal: '30000000-0000-4000-8000-000000000003',
} as const

/** The `n`th ID of a family, ordered as `n` is; `family` is one hex digit. */
export function testId(family: string, n: number): string {
  if (!/^[0-9a-f]$/.test(family) || !Number.isInteger(n) || n < 0 || n >= 2 ** 48) {
    throw new Error('test_id_invalid')
  }
  return `${family}0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
}
