import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { requiredPrivileges } from '#/db/grant-plan.ts'
import { grantFoundation, grantProjection, projectionGrantPlan } from './grants.ts'

const granting = () => fakePool([{ match: /^GRANT /, reply: () => [] }])

describe('grants', () => {
  test('publishing a projection may append events and move the head, and no more', () => {
    const writes = requiredPrivileges(projectionGrantPlan())
      .filter(({ on, privilege }) => on === 'table' && privilege !== 'SELECT')
      .map(({ privilege, object, column }) => [privilege, object, column])

    assert.deepEqual(writes, [
      ['INSERT', 'ui_event', null],
      ['UPDATE', 'ui_stream', 'head'],
    ])
  })

  test('the projection role is given its whole plan', async () => {
    const { pool, queries } = granting()

    await grantProjection(pool, 'intake_projection')

    assert.lengthOf(queries, projectionGrantPlan().length)
    assert.isTrue(queries.every(({ text }) => text.endsWith(' TO intake_projection')))
  })

  test('the foundation never lets a role delete, or rewrite a command or an event', async () => {
    const { pool, queries } = granting()

    await grantFoundation(pool, 'intake_api')

    const statements = queries.flatMap(({ text }) => text.match(/GRANT [^;]+/g) ?? [])
    assert.isTrue(statements.every((statement) => statement.endsWith(' TO intake_api')))
    const updates = statements.filter((statement) =>
      /^GRANT [^;]*\b(UPDATE|DELETE|ALL)\b.* ON /s.test(statement),
    )
    assert.deepEqual(updates, [
      'GRANT UPDATE ON outbox TO intake_api',
      'GRANT UPDATE(head) ON ui_stream TO intake_api',
    ])
  })

  test('only a runtime role is granted anything', async () => {
    for (const role of ['postgres', 'intake_', 'intake_api; DROP TABLE target', 'INTAKE_API']) {
      const { pool, queries } = granting()

      await expect(grantFoundation(pool, role)).rejects.toThrow('invalid_runtime_role')
      await expect(grantProjection(pool, role)).rejects.toThrow('invalid_runtime_role')
      assert.lengthOf(queries, 0)
    }
  })
})
