import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import type { SessionFlagArgsDto } from '@invimport/contracts'
import { flagCall } from './flag-call.ts'
import { ToolRefusal } from './refusal.ts'

describe('a flag call', () => {
  const whole: SessionFlagArgsDto = {
    kind: 'problem',
    lot_id: randomUUID(),
    fields: ['quantity', 'identity'],
    text: 'The count is too high.',
  }

  function refusal(args: SessionFlagArgsDto) {
    try {
      flagCall(args)
    } catch (error) {
      assert.instanceOf(error, ToolRefusal)
      const [issue] = error.listIssues()!
      return [error.code, issue.path, issue.rule]
    }
    return undefined
  }

  test('a whole flag is raised, its fields in one order', () => {
    assert.deepEqual(flagCall(whole), {
      kind: 'problem',
      lotId: whole.lot_id,
      fields: ['identity', 'quantity'],
      text: whole.text,
    } as never)
  })

  test('withdraw stands alone', () => {
    const withdraw = randomUUID()
    assert.deepEqual(flagCall({ withdraw }), { withdraw })
    for (const name of ['kind', 'lot_id', 'fields', 'text'] as const) {
      const mixed = { withdraw, [name]: whole[name] }
      assert.deepEqual(refusal(mixed), ['validation_failed', `/${name}`, 'not_allowed'])
    }
  })

  test('a flag missing any part names it', () => {
    for (const name of ['kind', 'lot_id', 'fields', 'text'] as const) {
      const { [name]: _left, ...rest } = whole
      assert.deepEqual(refusal(rest), ['validation_failed', `/${name}`, 'required'])
    }
    assert.deepEqual(refusal({}), ['validation_failed', '/kind', 'required'])
  })

  test('text the database can’t hold is refused', () => {
    assert.deepEqual(refusal({ ...whole, text: 'a\u0000b' }), [
      'validation_failed',
      '/text',
      'schema',
    ])
  })
})
