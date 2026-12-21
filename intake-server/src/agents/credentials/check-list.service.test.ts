import { assert, describe, test } from 'vitest'
import type { Pool } from 'pg'
import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { storeCheckList } from './check-list.service.ts'

useSystemClock()

describe('credential-check-list', () => {
  const versionId = 'b'.repeat(32)
  const pages = [{ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] }]

  function pool(fail = false) {
    const queries: unknown[][] = []
    const fake = {
      query: async (_text: string, values: unknown[]) => {
        if (fail) {
          throw new Error('connection lost')
        }
        queries.push(values)
        return { rows: [] }
      },
    } as unknown as Pool
    return { fake, queries }
  }

  const key = {
    provider: 'claude',
    kind: 'key',
    outcome: 'held',
    version_id: versionId,
    model_count: 1,
    checked_at: '2026-12-21T04:00:00.000Z',
    checked: 'provider',
  } as const
  const token = {
    provider: 'claude',
    outcome: 'held',
    version_id: versionId,
    model_count: 1,
    checked: 'provider',
  } as const

  test('a listed check is stored by version and kind, and the reply says only that it was', async () => {
    for (const [held, authentication] of [
      [key, 'api_key'],
      [token, 'subscription'],
    ] as const) {
      const { fake, queries } = pool()
      assert.deepEqual(await storeCheckList(fake, { ...held, models_pages: pages }), {
        ...held,
        listed: true,
      })
      assert.strictEqual(queries.length, 1)
      const [id, provider, method, models] = queries[0]!
      assert.deepEqual([id, provider, method], [versionId, 'claude', authentication])
      assert.deepEqual(
        JSON.parse(models as string).map((model: { id: string }) => model.id),
        ['claude-opus-5-5'],
      )
    }
  })

  test('no pages, pages it cannot normalise, or a Codex key store nothing and say so', async () => {
    const codex = { ...key, provider: 'codex' } as const
    for (const answer of [
      { ...key, models_pages: null },
      { ...key, models_pages: [{ data: [{ id: 'not a model id' }] }] },
      { ...codex, models_pages: pages },
    ]) {
      const { fake, queries } = pool()
      const { models_pages: _pages, ...held } = answer
      assert.deepEqual(await storeCheckList(fake, answer), { ...held, listed: false })
      assert.strictEqual(queries.length, 0)
    }
  })

  test('a list that cannot be stored leaves the check held without one', async (t) => {
    const logs = captureLogs(t)
    const { fake } = pool(true)
    assert.deepEqual(await storeCheckList(fake, { ...key, models_pages: pages }), {
      ...key,
      listed: false,
    })
    assert.ok(logs.records.some((record) => record.event === 'credential_check_list_unstored'))
  })

  test('other answers pass through untouched', async () => {
    const { fake, queries } = pool()
    const refused = { provider: 'claude', kind: 'key', outcome: 'refused' } as const
    assert.strictEqual(await storeCheckList(fake, refused), refused)
    const marked = { ...key, listed: true }
    assert.strictEqual(await storeCheckList(fake, marked), marked)
    assert.strictEqual(queries.length, 0)
  })
})
