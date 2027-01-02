import { assert, describe, test } from 'vitest'
import { requiredPrivileges } from '#/db/grant-plan.ts'
import { manualGrantPlan } from './grants.ts'

/** Each privilege a purpose holds, as `PRIVILEGE object` or `PRIVILEGE object(column)`. */
function held(purpose: Parameters<typeof manualGrantPlan>[0]) {
  return new Set(
    requiredPrivileges(manualGrantPlan(purpose)).map(
      ({ privilege, object, column }) => `${privilege} ${object}${column ? `(${column})` : ''}`,
    ),
  )
}

const writes = (privileges: Set<string>, object: string) =>
  [...privileges].filter(
    (entry) => !entry.startsWith('SELECT') && entry.split(' ')[1]!.startsWith(object),
  )

describe('grants', () => {
  test('only the API records reviews, preparations, approvals and answers given by hand', () => {
    const tables = [
      'manual_review',
      'manual_preparation',
      'manual_approval',
      'manual_match',
      'manual_hand_record',
    ]

    for (const table of tables) {
      assert.isNotEmpty(writes(held('api'), table), table)
      assert.deepEqual(writes(held('runner'), table), [], table)
      assert.deepEqual(writes(held('apply'), table), [], table)
    }
  })

  test("the runner may change a dispatch's state and code, and nothing else of it", () => {
    assert.deepEqual(writes(held('runner'), 'manual_dispatch'), [
      'UPDATE manual_dispatch(state)',
      'UPDATE manual_dispatch(safe_code)',
    ])
    assert.deepEqual(writes(held('apply'), 'manual_dispatch'), [])
  })

  test('the runner takes up and ends requests for provenance files, and writes none', () => {
    assert.deepEqual(writes(held('runner'), 'executor_record_file'), [
      'INSERT executor_record_file_request',
      'UPDATE executor_record_file_request(dispatch_sequence)',
      'UPDATE executor_record_file_request(state)',
      'UPDATE executor_record_file_request(end_code)',
      'UPDATE executor_record_file_request(ended_at)',
      'UPDATE executor_record_file_request(wait_code)',
    ])
  })

  test('no purpose may delete, and each can read what was approved', () => {
    for (const purpose of ['api', 'runner', 'apply'] as const) {
      const privileges = held(purpose)

      assert.isFalse(
        [...privileges].some((entry) => entry.startsWith('DELETE')),
        purpose,
      )
      assert.isTrue(privileges.has('SELECT manual_approval'), purpose)
    }
  })
})
