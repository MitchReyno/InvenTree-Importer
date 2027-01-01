import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { requireCurrentSources, type ReliedSources } from './current-reliance.service.ts'
import { ToolRefusal } from './refusal.ts'

const LOT = testId('a', 1)
const note = (n: number) => ({
  kind: 'note' as const,
  note_id: testId('b', n),
  text_sha256: 'a'.repeat(64),
})
const observation: ReliedSources[number] = {
  kind: 'evidence_observation',
  evidence_observation_id: testId('c', 1),
  revision: '3',
}
const set: ReliedSources[number] = { kind: 'observation_set', lot_id: LOT, version: '2' }

type Found = 'observation' | 'note' | 'moved' | 'retired'

/** A database where the checks find these sources changed. */
async function check(found: Found[], cited: Parameters<typeof requireCurrentSources>[2] = []) {
  const rows = (name: Found) => () => (found.includes(name) ? [{ now: null }] : [])
  const { pool, queries, unknown } = fakePool([
    { match: 'LEFT JOIN public.capture_evidence_observation', reply: rows('observation') },
    { match: 'observation_set_version <> cited.version', reply: rows('moved') },
    { match: /^SELECT 1 FROM unnest\(\$1::uuid\[\]\) AS cited\(id\)/, reply: rows('note') },
    { match: 'retire', reply: rows('retired') },
  ])
  const refused = await requireCurrentSources(
    await pool.connect(),
    [observation, set, note(1)],
    cited,
  ).then(
    () => 'accepted',
    (error: unknown) => {
      assert.instanceOf(error, ToolRefusal)
      assert.strictEqual(error.code, 'stale')
      return error.message
    },
  )
  assert.deepEqual(unknown, [])
  return { refused, queries }
}

describe('whether what a proposal relies on is current', () => {
  test('sources nothing changed are accepted', async () => {
    assert.strictEqual((await check([])).refused, 'accepted')
  })

  for (const [found, says] of [
    ['observation', /observation is not active at the revision cited/],
    ['note', /note was replaced/],
    ['retired', /lot was retired/],
    ['moved', /observations are not at the version cited/],
  ] as const) {
    test(`a changed source is refused as stale: ${found}`, async () => {
      assert.match((await check([found])).refused, says)
    })
  }

  test('a note the value cites is checked with those it relies on', async () => {
    const { queries } = await check([], [note(2)])
    const values = queries.map((query) => JSON.stringify(query))
    assert.isTrue(
      values.some((sent) => sent.includes(testId('b', 1)) && sent.includes(testId('b', 2))),
    )
  })
})
