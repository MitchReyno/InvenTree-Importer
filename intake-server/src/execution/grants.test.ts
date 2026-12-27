import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { requiredPrivileges } from '#/db/grant-plan.ts'
import { executorGrantPlan, grantExecutor } from './grants.ts'

type Purpose = Parameters<typeof executorGrantPlan>[0]
const PURPOSES: Purpose[] = ['approval', 'apply', 'delivery']

/** The tables a purpose may use `privilege` on, a column update named with its column. */
const tables = (purpose: Purpose, privilege: string) =>
  requiredPrivileges(executorGrantPlan(purpose))
    .filter((held) => held.on === 'table' && held.privilege === privilege)
    .map(({ object, column }) => (column ? `${object}.${column}` : object))

describe('grants', () => {
  test('approving and applying each write only their own side of the journal', () => {
    const approval = tables('approval', 'INSERT')
    const apply = tables('apply', 'INSERT')

    assert.includeMembers(approval, ['executor_approval', 'executor_run', 'executor_recovery'])
    assert.includeMembers(apply, ['executor_intent', 'executor_result', 'executor_effect'])
    assert.isEmpty(approval.filter((table) => apply.includes(table)))
  })

  test('delivery only acknowledges the outbox', () => {
    assert.deepEqual(tables('delivery', 'INSERT'), [])
    assert.deepEqual(tables('delivery', 'UPDATE'), [
      'outbox.delivery_attempts',
      'outbox.acked_at',
      'outbox.conflict_code',
    ])
  })

  test('no purpose deletes, updates a whole table, or fences, switches or designates a target', () => {
    for (const purpose of PURPOSES) {
      const held = requiredPrivileges(executorGrantPlan(purpose))
      assert.sameMembers(
        [...new Set(held.map(({ privilege }) => privilege))].filter(
          (privilege) => !['USAGE', 'SELECT', 'INSERT', 'UPDATE'].includes(privilege),
        ),
        [],
      )
      assert.isTrue(held.every(({ privilege, column }) => privilege !== 'UPDATE' || column))
      const writes = [...tables(purpose, 'INSERT'), ...tables(purpose, 'UPDATE')]
      assert.isEmpty(
        writes.filter((table) =>
          /^(executor_effects_cutover|executor_effects_switch|executor_run_retirement|deployment_designation|executor_deployment|executor_source)/.test(
            table,
          ),
        ),
      )
    }
  })

  test('the operator asks for provenance files and stops them; only apply writes one', () => {
    const files = (purpose: Purpose, privilege: string) =>
      tables(purpose, privilege).filter((table) => table.startsWith('executor_record_file'))

    assert.deepEqual(files('approval', 'INSERT'), ['executor_record_file_request'])
    assert.deepEqual(files('approval', 'UPDATE'), [
      'executor_record_file_request.stop_requested',
      'executor_record_file_request.dispatch_sequence',
      'executor_record_file_request.actor_id',
    ])
    assert.notInclude(files('apply', 'INSERT'), 'executor_record_file_request')
    assert.lengthOf(files('apply', 'INSERT'), 4)
    assert.deepEqual([...files('apply', 'UPDATE'), ...files('delivery', 'INSERT')], [])
  })

  test('only a runtime role is granted anything', async () => {
    const { pool, queries } = fakePool([
      { match: 'to_regclass', reply: () => [{ relation: 'present' }] },
      { match: /^GRANT /, reply: () => [] },
    ])

    await expect(grantExecutor(pool, 'postgres', 'apply')).rejects.toThrow('invalid_runtime_role')
    assert.lengthOf(queries, 0)
    await grantExecutor(pool, 'intake_apply', 'apply')
    const grants = queries.map((query) => query.text).filter((text) => text.startsWith('GRANT'))
    assert.lengthOf(grants, executorGrantPlan('apply').length)
    assert.isTrue(grants.every((text) => text.endsWith(' TO intake_apply')))
  })
})
