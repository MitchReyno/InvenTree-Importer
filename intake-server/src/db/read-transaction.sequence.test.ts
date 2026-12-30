import { fakePool } from '@invimport/test-kit/fake-pool'
import { check, fc } from '@invimport/test-kit/sequence'
import { assert, describe, test } from 'vitest'
import { readTransaction } from './read-transaction.ts'

/**
 * What PostgreSQL answers in one read-only transaction, as far as `search_path` decides it:
 * https://www.postgresql.org/docs/17/sql-set.html (a rollback to a savepoint undoes `SET LOCAL`),
 * sql-savepoint.html, sql-rollback-to.html (the savepoint stays, later ones go) and
 * sql-release-savepoint.html. After an error everything fails until a rollback to a savepoint.
 */
function databaseSession() {
  let path = 'public'
  let failed = false
  let savepoints: { name: string; path: string }[] = []

  const one = (text: string) => {
    const [, back] = /^ROLLBACK TO SAVEPOINT (\w+)$/.exec(text) ?? []
    if (failed && !back) {
      throw new Error('in_failed_sql_transaction')
    }
    const [, set] = /search_path(?: = |', ')(\w+)/.exec(text) ?? []
    const [, mark] = /^SAVEPOINT (\w+)$/.exec(text) ?? []
    const [, drop] = /^RELEASE SAVEPOINT (\w+)$/.exec(text) ?? []
    const at = savepoints.findLastIndex((savepoint) => savepoint.name === (back ?? drop))
    if (text.includes('fails') || ((back ?? drop) && at < 0)) {
      failed = true
      throw new Error('statement_failed')
    }
    if (set) {
      path = set
    } else if (mark) {
      savepoints.push({ name: mark, path })
    } else if (drop) {
      savepoints = savepoints.slice(0, at)
    } else if (back) {
      failed = false
      path = savepoints[at].path
      savepoints = savepoints.slice(0, at + 1)
    }
    return [{ text, path }]
  }

  return {
    /** The rows a read gets here, were the transaction not failed. */
    rows: (text: string) => [{ text, path }],
    run: (text: string) => text.split('; ').map(one).at(-1) ?? [],
  }
}

const statement = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.constantFrom('SELECT a', 'WITH c AS (SELECT 1) SELECT * FROM c'),
  },
  {
    weight: 6,
    arbitrary: fc.constantFrom(
      'SET LOCAL search_path = public',
      'SET LOCAL search_path = other',
      "SELECT set_config('search_path', 'other', true)",
      'SAVEPOINT one; SET LOCAL search_path = other',
      'SELECT a; SET LOCAL search_path = other',
    ),
  },
  {
    weight: 4,
    arbitrary: fc.constantFrom(
      'SAVEPOINT one',
      'ROLLBACK TO SAVEPOINT one',
      'ROLLBACK TO SAVEPOINT two',
    ),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom(
      'RELEASE SAVEPOINT one',
      'SELECT pg_advisory_xact_lock(1)',
      'SELECT fails',
      'SET LOCAL fails = 1',
    ),
  },
)
/** Each group is sent together, before any of its answers arrives. */
const groups = fc.array(fc.array(statement, { minLength: 1, maxLength: 3 }), { maxLength: 20 })

const settled = (asked: () => Promise<unknown>) => asked().catch(() => 'failed' as const)

/** Checks every answer against a session sent everything; returns how many were kept ones. */
async function kept(sequence: readonly string[][]) {
  const server = databaseSession()
  const everything = databaseSession()
  const { pool, queries } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK$|SET TRANSACTION)/, reply: () => [] },
    { match: /./, reply: (_values, text) => server.run(text) },
  ])

  return readTransaction(pool, async (client) => {
    const before = queries.length
    const ask = async (text: string) => {
      const wanted = settled(async () => everything.run(text))
      const alive = everything.rows(text)
      const got = await settled(async () => (await client.query(text)).rows)
      // A kept answer is still given after an error, which its reader has already had.
      const expected = (await wanted) === 'failed' && got !== 'failed' ? alive : await wanted
      // A repeated setting is answered with the first one's result, which nothing reads.
      if (!/^SET/.test(text) || expected === 'failed') {
        assert.deepEqual(got, expected, text)
      }
    }
    for (const group of sequence) {
      await Promise.all(group.map(ask))
    }
    return sequence.flat().length - (queries.length - before)
  })
}

describe('readTransaction in any order of statements', () => {
  test('every answer is the one a session sent every statement would give', async () => {
    let answers = 0
    await check('intake/kept-reads', 'statements', [groups], async (sequence) => {
      answers += await kept([['SAVEPOINT two'], ['SAVEPOINT one'], ...sequence])
    })
    assert.isAbove(answers, 0)
  })
})
