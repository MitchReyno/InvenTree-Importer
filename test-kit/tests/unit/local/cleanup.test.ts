import assert from 'node:assert/strict'
import { describe, test } from 'vitest'

import { cleanupScope, testStep } from '../../../src/index.ts'

describe('cleanupScope', () => {
  test('runs the cleanup in registration order once the work returns, and answers its result', async () => {
    const order: string[] = []

    const result = await cleanupScope(async (t) => {
      t.after(() => order.push('first'))
      t.after(async () => {
        await Promise.resolve()
        order.push('second')
      })
      order.push('work')
      return 7
    })

    assert.equal(result, 7)
    assert.deepEqual(order, ['work', 'first', 'second'])
  })

  test('runs the cleanup when the work throws, and throws what the work threw', async () => {
    const order: string[] = []

    const work = cleanupScope(async (t) => {
      t.after(() => order.push('cleaned'))
      throw new Error('work failed')
    })

    await assert.rejects(work, /work failed/)
    assert.deepEqual(order, ['cleaned'])
  })

  test('a cleanup that throws stops the rest, as a test end does', async () => {
    const order: string[] = []

    const work = cleanupScope(async (t) => {
      t.after(() => {
        throw new Error('cleanup failed')
      })
      t.after(() => order.push('never'))
    })

    await assert.rejects(work, /cleanup failed/)
    assert.deepEqual(order, [])
  })

  test('keeps both errors when the work and then its cleanup fail', async () => {
    const workFailure = new Error('work failed')
    const cleanupFailure = new Error('cleanup failed')

    const work = cleanupScope(async (t) => {
      t.after(() => {
        throw cleanupFailure
      })
      throw workFailure
    })

    await assert.rejects(work, (error: unknown) => {
      assert.ok(error instanceof AggregateError)
      assert.deepEqual(error.errors, [workFailure, cleanupFailure])
      assert.equal(error.cause, workFailure)
      return true
    })
  })

  test('each scope runs only its own cleanup, an inner one first', async () => {
    const order: string[] = []

    await cleanupScope(async (outer) => {
      outer.after(() => order.push('outer'))
      await cleanupScope(async (inner) => {
        inner.after(() => order.push('inner'))
      })
      order.push('between')
    })

    assert.deepEqual(order, ['inner', 'between', 'outer'])
  })

  test('a step answers its result and cleans up before the next step starts', async () => {
    const order: string[] = []

    const first = await testStep('first', async (t) => {
      t.after(() => order.push('first cleaned'))
      return 'done'
    })
    await testStep('second', async () => {
      order.push('second ran')
    })

    assert.equal(first, 'done')
    assert.deepEqual(order, ['first cleaned', 'second ran'])
  })

  test('a failed step is named, keeps its own error as the cause and still cleans up', async () => {
    const failure = new Error('refused')
    const order: string[] = []

    const step = testStep('the refusal', async (t) => {
      t.after(() => order.push('cleaned'))
      throw failure
    })

    await assert.rejects(step, (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, 'test_step_failed: the refusal')
      assert.equal(error.cause, failure)
      return true
    })
    assert.deepEqual(order, ['cleaned'])
  })
})
