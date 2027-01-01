import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchBindingDto, MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { EMPTY_CAPTURE, OPERATOR_LOT, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, UNBOUND } from '#test/support/match-results.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'

const STRONG: MatchKeyDto = { kind: 'mpn', mpn: 'LM358', manufacturer: 'Texas Instruments' }
const NAME: MatchKeyDto = { kind: 'mpn', mpn: 'Op-amp' }
const NEW = testId('d', 1)
const identity = { kind: 'operator', revision: '2' } as const

/** What the lot keeps on a Part with this choice, when Match holds `held` under `binding`. */
function kept(
  choice: object,
  {
    held = STRONG,
    given = {},
    binding = { part_subject_id: NEW },
  }: {
    held?: MatchKeyDto
    given?: { name?: boolean; identifier?: boolean }
    binding?: Partial<MatchBindingDto>
  } = {},
) {
  const snapshot = {
    ...EMPTY_CAPTURE,
    lots: [{ ...OPERATOR_LOT, id: LOT, part_subject_id: NEW }],
    parts: [{ id: NEW, choice }],
  } as unknown as CaptureSnapshotDto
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
      reply: () => [{ name: false, identifier: false, ...given }],
    },
    {
      match: 'SELECT request_bytes',
      reply: () => [{ request_bytes: Buffer.from(canonicalRecord(request)) }],
    },
  ])
  const row = matchRow(identity, { binding: { ...UNBOUND, operator: true, ...binding } })
  return keptIdentifiers(pool as unknown as PoolClient, snapshot, snapshot.lots[0]!, row)
}
const named = { mode: 'create', spec: { name: 'Another' } }

describe('kept-identifiers.service', () => {
  test('an empty draft a decision made keeps what Match holds, until it is given an identifier', async () => {
    assert.deepEqual(await kept({ mode: 'unset' }), [STRONG])
    assert.deepEqual(await kept(named, { given: { name: true } }), [STRONG])
    assert.isUndefined(await kept(named, { given: { name: true, identifier: true } }))
  })

  test('a draft’s name, cleared since or not, replaces a name, which is all Match holds', async () => {
    assert.deepEqual(await kept({ mode: 'unset' }, { held: NAME }), [NAME])
    const given = { name: true }
    assert.isUndefined(await kept(named, { held: NAME, given }))
    assert.isUndefined(await kept({ mode: 'unset' }, { held: NAME, given }))
  })

  test('a Part the operator moved the lot to, or chose, decides itself', async () => {
    const moved = { part_subject_id: testId('d', 2) }
    assert.isUndefined(await kept({ mode: 'unset' }, { binding: moved }))
    // The same Part, no longer the existing one it was set to.
    assert.isUndefined(
      await kept({ mode: 'unset' }, { binding: { part_subject_id: NEW, part_pk: '144' } }),
    )
    assert.isUndefined(await kept({ mode: 'set', value: { pk: '144' } }))
  })
})
