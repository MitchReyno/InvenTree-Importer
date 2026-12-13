import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { routeIdContext } from '#/errors/foreign.ts'
import { describe } from 'node:test'

describe('route-id-context', () => {
  const NAMES: Record<string, string> = {
    batches: 'batch_id',
    preparations: 'preparation_id',
    'preparation-issue-pages': 'preparation_issue_page_id',
    runs: 'run_id',
  }

  /** Every `:id` route pattern a module writes, in single quotes or a template. */
  function idRoutes(file: string) {
    const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8')
    return [...source.matchAll(/['`](\/api\/v1\/[^'`]*:id[^'`]*)['`]/g)].map((match) => match[1]!)
  }

  /** The route modules whose error handlers add `routeIdContext`. */
  const WRAPPING_MODULES = [
    'capture/routes.ts',
    'review/routes.ts',
    'operator-review/routes.ts',
    'attention/routes.ts',
    'records/routes.ts',
  ]

  test("every wrapped route's :id is named for the entity its path segment names", () => {
    const routes = WRAPPING_MODULES.flatMap(idRoutes)
    assert.ok(routes.length >= 15, routes.join(', '))
    for (const url of routes) {
      const segment = url.match(/^\/api\/v1\/([a-z-]+)\/:id/)![1]!
      assert.ok(NAMES[segment], `no name for ${url}`)
      assert.deepEqual(routeIdContext({ params: { id: 'id-1' }, routeOptions: { url } }), {
        [NAMES[segment]!]: 'id-1',
      })
    }
  })

  test('a preparation, an issue page and a run are never recorded as a batch', () => {
    const context = (url: string, id: string) =>
      routeIdContext({ params: { id }, routeOptions: { url } })
    assert.deepEqual(context('/api/v1/batches/:id/reviews', 'b-1'), { batch_id: 'b-1' })
    assert.deepEqual(context('/api/v1/preparations/:id/tree', 'p-1'), { preparation_id: 'p-1' })
    assert.deepEqual(context('/api/v1/preparation-issue-pages/:id', 'i-1'), {
      preparation_issue_page_id: 'i-1',
    })
    assert.deepEqual(context('/api/v1/runs/:id', 'r-1'), { run_id: 'r-1' })
    assert.equal(context('/api/v1/unknown/:id', 'u-1'), undefined)
    assert.equal(context('/api/v1/inbox', 'x'), undefined)
  })
})
