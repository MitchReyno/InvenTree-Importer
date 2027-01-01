import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { applyGrantPlan, requiredPrivileges, type GrantStatement } from './grant-plan.ts'

const plan: readonly GrantStatement[] = [
  { on: 'schema', privileges: ['USAGE'], objects: ['public'] },
  { on: 'table', privileges: ['SELECT', 'INSERT'], objects: ['batch', 'lot'] },
  { on: 'table', privileges: ['UPDATE'], objects: ['batch'], columns: ['title', 'revision'] },
  { on: 'sequence', privileges: ['USAGE'], objects: ['lot_seq'], ifRelation: 'lot_seq' },
]

function grantPool(existing: readonly string[]) {
  return fakePool([
    {
      match: 'SELECT to_regclass',
      reply: ([name]) => [{ relation: existing.includes(String(name)) ? name : null }],
    },
    { match: /^GRANT /, reply: () => [] },
  ])
}

const grants = (pool: ReturnType<typeof grantPool>) =>
  pool.queries.map((query) => query.text).filter((text) => text.startsWith('GRANT'))

describe('grant-plan', () => {
  test('each statement is granted in order, columns and object kinds spelled out', async () => {
    const pool = grantPool(['public.lot_seq'])
    await applyGrantPlan(pool.pool, 'intake_api', plan)

    assert.deepEqual(grants(pool), [
      'GRANT USAGE ON SCHEMA public TO intake_api',
      'GRANT SELECT, INSERT ON batch,lot TO intake_api',
      'GRANT UPDATE(title,revision) ON batch TO intake_api',
      'GRANT USAGE ON SEQUENCE lot_seq TO intake_api',
    ])
  })

  test('a statement for a relation not yet created is skipped, and later ones still run', async () => {
    const pool = grantPool([])
    await applyGrantPlan(pool.pool, 'intake_api', [plan[3]!, plan[0]!])

    assert.deepEqual(grants(pool), ['GRANT USAGE ON SCHEMA public TO intake_api'])
  })

  test('a role provisioning never names is refused before any statement', async () => {
    for (const role of [
      'postgres',
      'intake_',
      'intake_A',
      'intake_a; DROP ROLE x',
      `intake_${'a'.repeat(56)}`,
      'intake_a\n',
    ]) {
      const pool = grantPool([])
      await expect(applyGrantPlan(pool.pool, role, plan), role).rejects.toThrow(
        'invalid_runtime_role',
      )
      assert.deepEqual(pool.queries, [])
    }
    const longest = grantPool([])
    await applyGrantPlan(longest.pool, `intake_${'a'.repeat(55)}`, [plan[0]!])
    assert.lengthOf(longest.queries, 1)
  })

  test('the required privileges are one per object, column and privilege', () => {
    assert.deepEqual(requiredPrivileges(plan.slice(1)), [
      { on: 'table', object: 'batch', column: null, privilege: 'SELECT', ifRelation: null },
      { on: 'table', object: 'batch', column: null, privilege: 'INSERT', ifRelation: null },
      { on: 'table', object: 'lot', column: null, privilege: 'SELECT', ifRelation: null },
      { on: 'table', object: 'lot', column: null, privilege: 'INSERT', ifRelation: null },
      { on: 'table', object: 'batch', column: 'title', privilege: 'UPDATE', ifRelation: null },
      { on: 'table', object: 'batch', column: 'revision', privilege: 'UPDATE', ifRelation: null },
      {
        on: 'sequence',
        object: 'lot_seq',
        column: null,
        privilege: 'USAGE',
        ifRelation: 'lot_seq',
      },
    ])
    assert.deepEqual(requiredPrivileges([]), [])
  })
})
