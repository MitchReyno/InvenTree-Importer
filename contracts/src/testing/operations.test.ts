import { assert, describe, test } from 'vitest'
import { clientOperation, clientRoutes, successStatus } from './operations.ts'

describe('operations', () => {
  test('a route’s contracts are found by its method, in either case, and template', () => {
    const template = '/api/v1/batches/{id}/bulk-edits'

    assert.deepInclude(clientOperation('post', template), {
      requestSchema: 'BulkEdit',
      responseSchema: 'BulkEditResult',
    })
    assert.isUndefined(clientOperation('GET', template))
  })

  test('every listed route has contracts of its own', () => {
    const routes = clientRoutes()

    assert.isNotEmpty(routes)
    assert.deepInclude(routes, { method: 'GET', template: '/api/v1/health' })
    for (const { method, template } of routes) {
      assert.isDefined(clientOperation(method, template), `${method} ${template}`)
    }
  })

  test('a route succeeds with 200 unless it creates or accepts work', () => {
    assert.strictEqual(successStatus('GET', '/api/v1/batches'), 200)
    assert.strictEqual(successStatus('post', '/api/v1/batches'), 201)
    assert.strictEqual(successStatus('POST', '/api/v1/batches/{id}/processing'), 202)
  })
})
