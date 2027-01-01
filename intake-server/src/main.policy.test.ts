import { readFile } from 'node:fs/promises'
import { assert, describe, test } from 'vitest'

describe('main', () => {
  test('registers only through registerWeb and the built assets, which every route test covers', async () => {
    const source = await readFile(new URL('./main.ts', import.meta.url), 'utf8')
    const calls = [...source.matchAll(/\b(register[A-Z]\w*)[<(]/g)].map(([, name]) => name)
    assert.deepEqual(calls, ['registerWeb', 'registerFrontendAssets'])
    const routes = /\bserver!?\??\.(all|delete|get|head|options|patch|post|put|register|route)[<(]/
    assert.notMatch(source, routes)
  })
})
