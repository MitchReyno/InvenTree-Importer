import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchBindingDto, MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { captureLot, captureSnapshot, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, UNBOUND } from '#test/support/match-results.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'

type Choice = CaptureSnapshotDto['parts'][number]['choice']

const STRONG: MatchKeyDto = { kind: 'mpn', mpn: 'LM358', manufacturer: 'Texas Instruments' }
const NAME: MatchKeyDto = { kind: 'mpn', mpn: 'Op-amp' }
const NEW = testId('d', 1)
const observed = <M extends 'category' | 'part'>(at: number, model: M, pk: string) => ({
  ...{ observation_id: testId('8', at), target_context_id: testId('7', 1) },
  ...{ model, pk },
})
const seen = <T extends ReturnType<typeof observed>>({ observation_id: id, ...record }: T) => ({
  ...{ id, observed_at: '2026-11-02T00:00:00.000Z', label: 'Observed' },
  ...record,
})
const [CATEGORY, PART] = [observed(1, 'category', '81'), observed(2, 'part', '144')]
const identity = { kind: 'operator', revision: '2' } as const

/** What the lot keeps on a Part with this choice, when Match holds `held` under `binding`. */
function kept(
  choice: Choice,
  {
    held = STRONG,
    given = [],
    binding = { part_subject_id: NEW },
    examined = false,
  }: {
    held?: MatchKeyDto
    given?: { name?: string; mpn?: string; sku?: string }[]
    binding?: Partial<MatchBindingDto>
    examined?: boolean
  } = {},
) {
  const snapshot = captureSnapshot({
    revision: '2',
    lots: [captureLot({ id: LOT, part_subject_id: NEW })],
    parts: [{ id: NEW, label: 'A part', revision: '1', choice }],
    observations: [{ ...seen(CATEGORY), mapping: { kind: 'category' } }, { ...seen(PART) }],
  })
  const request = {
    schema_version: 'bench-intake-match-request/1',
    batch_id: testId('c', 2),
    lot_id: LOT,
    generation: '1',
    identity,
    keys: [held],
    reason: 'operator',
  }
  const { pool } = fakePool([
    {
      match: 'FROM public.capture_selection',
      reply: () => given.map((version) => ({ name: null, mpn: null, sku: null, ...version })),
    },
    {
      match: 'SELECT 1 FROM public.processing_match_search',
      reply: () => (examined ? [{}] : []),
    },
    {
      match: 'SELECT request_bytes',
      reply: () => [{ request_bytes: Buffer.from(canonicalRecord(request)) }],
    },
  ])
  const row = matchRow(identity, { binding: { ...UNBOUND, operator: true, ...binding } })
  return keptIdentifiers(pool as unknown as PoolClient, snapshot, snapshot.lots[0]!, row)
}
const named: Choice = {
  mode: 'create',
  spec: {
    ...{ name: 'Another', category: CATEGORY, parameters: [], tags: [] },
    ...{ manufacturer: null, supplier: null },
  },
}
const name = { name: 'Another' }

describe('kept-identifiers.service', () => {
  test('an empty draft a decision made keeps what Match holds, until it is given an identifier', async () => {
    assert.deepEqual(await kept({ mode: 'unset' }), [STRONG])
    assert.deepEqual(await kept(named, { given: [name] }), [STRONG])
    for (const version of [
      { ...name, mpn: 'LM324' },
      { ...name, sku: '296-1014' },
    ]) {
      assert.isUndefined(await kept(named, { given: [version] }))
      assert.isUndefined(await kept({ mode: 'unset' }, { given: [name, version] }))
    }
  })

  test('a lot Examine once identified keeps none, as they could be Examine’s', async () => {
    assert.isUndefined(await kept({ mode: 'unset' }, { examined: true }))
  })

  test('a number that can’t be searched with gives the draft none, now or since cleared', async () => {
    for (const number of ['NO-SKU-1A2B3C4D', ' no-sku-1a2b3c4d ', '  ', 'X'.repeat(257)]) {
      for (const version of [
        { ...name, sku: number },
        { ...name, mpn: number },
      ]) {
        assert.deepEqual(await kept(named, { given: [name, version] }), [STRONG], number)
      }
    }
  })

  test('a draft’s name, cleared since or not, replaces a name, which is all Match holds', async () => {
    assert.deepEqual(await kept({ mode: 'unset' }, { held: NAME }), [NAME])
    assert.isUndefined(await kept(named, { held: NAME, given: [name] }))
    assert.isUndefined(await kept({ mode: 'unset' }, { held: NAME, given: [name] }))
  })

  test('a Part the operator moved the lot to, or chose, decides itself', async () => {
    const moved = { part_subject_id: testId('d', 2) }
    assert.isUndefined(await kept({ mode: 'unset' }, { binding: moved }))
    // The same Part, no longer the existing one it was set to.
    assert.isUndefined(
      await kept({ mode: 'unset' }, { binding: { part_subject_id: NEW, part_pk: '144' } }),
    )
    assert.isUndefined(await kept({ mode: 'set', value: PART }))
  })
})
