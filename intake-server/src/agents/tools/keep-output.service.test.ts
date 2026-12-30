import type { OutputPatchDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { namingOperations, operationTouching } from './keep-output.service.ts'
import { ToolRefusal } from './refusal.ts'

const patch: OutputPatchDto = [
  { op: 'set', path: ['description', 'text'], value: 'a' },
  { op: 'set', path: ['parameters', 1], value: {} },
  { op: 'set', path: ['description', 'text'], value: 'b' },
]

describe('the patch operation behind a refused value', () => {
  for (const [pointer, operation] of [
    ['/proposal/description/text', 2],
    ['/proposal/description', 2],
    ['/proposal/parameters/1/value', 1],
    ['/proposal/parameters/10', -1],
    ['/proposal/name', -1],
  ] as const) {
    test(`${pointer}: ${operation < 0 ? 'none' : operation}`, () => {
      assert.strictEqual(operationTouching(patch, pointer), operation)
    })
  }

  const issue = (path: string, reason = 'Use the required value type.') => ({
    path,
    rule: 'type',
    reason,
  })
  const refusal = async (given: OutputPatchDto, issues: ReturnType<typeof issue>[]) => {
    try {
      await namingOperations(given, () =>
        Promise.reject(new ToolRefusal('validation_failed', 'No.', issues)),
      )
    } catch (error) {
      assert.instanceOf(error, ToolRefusal)
      return { code: error.code, message: error.message, issues: error.listIssues()! }
    }
    return assert.fail('nothing was refused')
  }

  test('each issue names its own, within the contract’s length', async () => {
    const { code, message, issues } = await refusal(patch, [
      issue('/proposal/description/text'),
      issue('/proposal/name'),
      issue('/proposal/parameters/1', 'x'.repeat(160)),
    ])
    assert.deepEqual([code, message], ['validation_failed', 'No.'])
    assert.deepEqual(
      issues.map(({ reason }) => /\(patch operation (\d)\)$/.exec(reason)?.[1]),
      ['2', undefined, '1'],
    )
    assert.strictEqual(issues[2].reason.length, 160)
  })

  test('an output kept whole is refused as it would be published', async () => {
    assert.deepEqual((await refusal([], [issue('/proposal/name')])).issues, [
      issue('/proposal/name'),
    ])
  })

  test('any other failure is left as it is', async () => {
    const failure = new Error('connection lost')
    const thrown = await namingOperations(patch, () => Promise.reject(failure)).catch(
      (error: unknown) => error,
    )
    assert.strictEqual(thrown, failure)
  })
})
