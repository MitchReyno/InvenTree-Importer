import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { recordPhotoRelease, releasedPages } from './photo-release.service.ts'

useSystemClock()

describe('releasing a photo view', () => {
  const ATTEMPT = '40000000-0000-4000-8000-000000000001'

  /** An outbox whose view 3 stands as given: `undefined` for no such view. */
  function outbox(view: { released: boolean } | undefined) {
    return fakePool([
      { match: /^(BEGIN|COMMIT|ROLLBACK)/i, reply: () => [] },
      { match: /FOR UPDATE|for update/, reply: () => [[ATTEMPT]] },
      { match: "kind='photo_view'", reply: () => (view ? [view] : []) },
      { match: 'order by', reply: () => [['3']] },
      { match: 'insert into "agent_session_outbox"', reply: () => [] },
    ])
  }

  const statements = ({ queries }: ReturnType<typeof outbox>) => queries.map(({ text }) => text)
  const inserts = (database: ReturnType<typeof outbox>) =>
    database.queries.filter(({ text }) => text.startsWith('insert into'))

  test('a view handed over is recorded once the session is locked and the view checked', async () => {
    const database = outbox({ released: false })
    await recordPhotoRelease(database.pool, ATTEMPT, '3')
    assert.isEmpty(database.unknown)
    const [insert] = inserts(database)
    assert.includeMembers([...insert.values], [ATTEMPT, 'photo_release'])
    assert.isTrue(insert.values.some((value) => value === '{"view_seq":"3"}'))
    assert.isTrue(insert.values.some((value) => String(value) === '4'))
    const sent = statements(database)
    const locked = sent.findIndex((text) => text.includes('FOR UPDATE'))
    const checked = sent.findIndex((text) => text.includes("kind='photo_view'"))
    assert.isAbove(locked, -1)
    assert.isBelow(locked, checked)
  })

  test('recording a view again keeps its first release', async () => {
    const database = outbox({ released: true })
    await recordPhotoRelease(database.pool, ATTEMPT, '3')
    assert.isEmpty(inserts(database))
  })

  test('a view the session never had can’t be released', async () => {
    const database = outbox(undefined)
    const refused = await recordPhotoRelease(database.pool, ATTEMPT, '3').catch(
      (error: Error) => error,
    )
    assert.propertyVal(refused, 'message', 'photo_view_not_found')
    assert.isEmpty(inserts(database))
    assert.match(statements(database).at(-1)!, /^ROLLBACK/i)
  })

  test('released pages are grouped by the version they are of', async () => {
    const rows = [
      { version_id: 'a', page: 1 },
      { version_id: 'b', page: 1 },
      { version_id: 'a', page: 3 },
    ]
    const { pool } = fakePool([{ match: "kind='photo_release'", reply: () => rows }])
    assert.deepEqual(
      await releasedPages(await pool.connect(), ATTEMPT),
      new Map([
        ['a', new Set([1, 3])],
        ['b', new Set([1])],
      ]),
    )
  })
})
