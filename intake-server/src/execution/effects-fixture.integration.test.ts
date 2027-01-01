import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  fifthEffectsFixture,
  fourthEffectsFixture,
  type FourthEffects,
} from '#test/support/fourth-effects.ts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

/** The tables with a row that holds `text`, in a text column or in stored bytes. */
async function tablesHolding(f: FourthEffects, text: string) {
  const { pool } = f.fixture.db
  const { rows } = await pool.query<{ name: string }>(
    `SELECT format('%I.%I', n.nspname, c.relname) AS name
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema')`,
  )
  const holding: string[] = []
  for (const { name } of rows) {
    const found = await pool.query(
      `SELECT 1 FROM ${name} AS r WHERE strpos(r::text, $1) > 0
         OR strpos(r::text, encode(convert_to($1, 'UTF8'), 'hex')) > 0 LIMIT 1`,
      [text],
    )
    if (found.rowCount) {
      holding.push(name)
    }
  }
  return holding.sort()
}

describe('effects fixtures', () => {
  for (const [version, open] of [
    [4, fourthEffectsFixture],
    [5, fifthEffectsFixture],
  ] as const) {
    test(`two /${version} fixtures start from one batch and share nothing they change`, async () => {
      const first = await open()
      let opened: FourthEffects | undefined
      try {
        const second = await open()
        opened = second
        assert.strictEqual(first.capture.batch.id, second.capture.batch.id)
        assert.notStrictEqual(first.fixture.fake.origin, second.fixture.fake.origin)
        assert.notStrictEqual(first.fixture.apply.name, second.fixture.apply.name)
        assert.notStrictEqual(first.fixture.gateRoot, second.fixture.gateRoot)

        await first.capture.edit({
          kind: 'lot',
          id: first.capture.a.id,
          quantity: { mode: 'set', value: '18' },
        })
        const evidence = await first.seedVersion('application/pdf', Buffer.from('%PDF-1.7\n'))
        const { runId } = await first.reserve()
        const seeded = (await second.requests()).length
        assert.strictEqual((await first.apply(runId)).state, 'settled_complete')

        assert.strictEqual((await first.requests('POST', '/api/stock/')).length, 1)
        assert.strictEqual((await second.requests()).length, seeded)
        const count = (f: FourthEffects, table: string) =>
          f.fixture.db.pool.query(`SELECT FROM ${table}`).then(({ rowCount }) => rowCount)
        assert.deepEqual(
          [await count(first, 'executor_run'), await count(second, 'executor_run')],
          [1, 0],
        )
        assert.deepEqual([await count(second, 'media_version'), evidence.byteSize], [0, '9'])

        // The second still edits from the seeded revision, and runs to the end on its own fake.
        await second.capture.edit({
          kind: 'lot',
          id: second.capture.b.id,
          quantity: { mode: 'set', value: '24' },
        })
        const later = await second.reserve()
        assert.strictEqual((await second.apply(later.runId)).state, 'settled_complete')
      } finally {
        await first.dispose()
        await opened?.dispose()
      }
    })
  }

  test('a clone names its own fake, and no other, wherever the database holds an address', async () => {
    const f = await fifthEffectsFixture()
    try {
      const { origin } = f.fixture.fake
      const named = ['public.executor_deployment', 'public.executor_origin_target']
      assert.deepEqual(await tablesHolding(f, origin), named)
      assert.deepEqual(await tablesHolding(f, 'http://127.0.0.1:'), named)
      const { rows } = await f.fixture.db.pool.query(
        'SELECT origin FROM executor_deployment UNION ALL SELECT listener FROM executor_origin_target',
      )
      assert.deepEqual(rows, [{ origin }, { origin }])
    } finally {
      await f.dispose()
    }
  })

  test('a fixture whose setup fails drops the database and roles it made', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'effects-fixture-'))
    t.onTestFinished(() => rm(root, { recursive: true, force: true }))
    const log = join(root, 'made.log')
    vi.stubEnv('INTAKE_TEST_DATABASE_LOG', log)
    t.onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    await expect(
      manualFixture({
        media: true,
        wrapMatchReader() {
          throw new Error('setup_stopped')
        },
      }),
    ).rejects.toThrow('setup_stopped')

    const made = (await readFile(log, 'utf8')).trim().split('\n')
    const roles = made.filter((entry) => entry.startsWith('role ')).map((entry) => entry.slice(5))
    const databases = made.filter((entry) => !entry.startsWith('role '))
    assert.deepEqual([databases.length, roles.length], [1, 4])
    const f = await fifthEffectsFixture()
    try {
      const left = await f.fixture.db.pool.query(
        `SELECT datname FROM pg_database WHERE datname = ANY($1)
         UNION ALL SELECT rolname FROM pg_roles WHERE rolname = ANY($2)`,
        [databases, roles],
      )
      assert.deepEqual(left.rows, [])
    } finally {
      await f.dispose()
    }
  })
})
