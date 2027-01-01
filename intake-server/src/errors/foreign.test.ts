import { assert, describe, test } from 'vitest'
import { routeIdContext, wrapForeign } from './foreign.ts'
import { IntakeError } from './intake-error.ts'

class Ours extends IntakeError {
  readonly code = 'ours'
}

const wrap = (cause: unknown) => new Ours('wrapped', { cause })

describe('foreign', () => {
  test('our own errors and client errors pass through unchanged', () => {
    const ours = new Ours()
    const rejected = Object.assign(new Error('bad'), { statusCode: 400 })
    const last = { statusCode: 499 }

    assert.strictEqual(wrapForeign(ours, wrap), ours)
    assert.strictEqual(wrapForeign(rejected, wrap), rejected)
    assert.strictEqual(wrapForeign(last, wrap), last)
  })

  test('anything else is wrapped with the original as its cause', () => {
    const statuses = [399, 500, '400'].map((statusCode) => ({ statusCode }))
    for (const foreign of [new Error('disk'), null, undefined, 'text', ...statuses]) {
      const wrapped = wrapForeign(foreign, wrap)
      assert.instanceOf(wrapped, Ours)
      assert.strictEqual(wrapped.cause, foreign)
    }
  })

  test('a route ID is named for the entity its route holds', () => {
    const named = (url: string | undefined, params: unknown = { id: 'x1' }) =>
      routeIdContext({ params, routeOptions: { url } })

    assert.deepEqual(named('/api/v1/batches/:id'), { batch_id: 'x1' })
    assert.deepEqual(named('/api/v1/runs/:id/cancel'), { run_id: 'x1' })
    assert.deepEqual(named('/api/v1/preparations/:id'), { preparation_id: 'x1' })
    assert.deepEqual(named('/api/v1/preparation-issue-pages/:id'), {
      preparation_issue_page_id: 'x1',
    })
  })

  test('an unlisted route, another parameter or a missing ID names nothing', () => {
    const named = (url: string | undefined, params: unknown = { id: 'x1' }) =>
      routeIdContext({ params, routeOptions: { url } })

    assert.isUndefined(named('/api/v1/media/:id'))
    assert.isUndefined(named('/api/v1/batches/:idx'))
    assert.isUndefined(named('/api/v1/batches'))
    assert.isUndefined(named(undefined))
    assert.isUndefined(named('/api/v1/batches/:id', {}))
    assert.isUndefined(named('/api/v1/batches/:id', { id: 7 }))
    assert.isUndefined(named('/api/v1/batches/:id', null))
  })
})
