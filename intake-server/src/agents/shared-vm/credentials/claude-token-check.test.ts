import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { checkClaudeToken } from './claude-token-check.ts'

useSystemClock()

describe('claude-token-check', () => {
  const token = 'sk-ant-oat01-token-check-sentinel_value'

  // The answers below are the shapes task 1 recorded from Anthropic on 2026-12-10, with a setup
  // token, a revoked token and a malformed one (the change's notes.md, "Task 1"). Model entries keep
  // only the fields the normaliser reads.
  function modelsPage(ids: string[], more?: { last_id: string }) {
    return {
      data: ids.map((id) => ({ type: 'model', id, display_name: id })),
      has_more: Boolean(more),
      first_id: ids[0] ?? null,
      last_id: more?.last_id ?? ids.at(-1) ?? null,
    }
  }

  function refusal(message: string) {
    return { type: 'error', error: { type: 'authentication_error', message } }
  }

  interface Seen {
    url: string
    headers: Record<string, string>
  }

  function scriptedFetch(answers: Array<() => Response | Promise<Response>>) {
    const seen: Seen[] = []
    const fetcher: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      })
      const next = answers.shift()
      if (!next) {
        throw new Error('unexpected request')
      }
      return next()
    }
    return { fetcher, seen }
  }

  const json = (status: number, body: unknown) => () => Response.json(body, { status })

  test('a token is checked against the models endpoint with a Bearer header and no beta header', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => `claude-model-${i}`)
    const { fetcher, seen } = scriptedFetch([json(200, modelsPage(ids))])
    const result = await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(5000) })
    assert.deepEqual(result, { outcome: 'accepted', modelCount: 14, pages: [modelsPage(ids)] })
    assert.strictEqual(seen.length, 1)
    assert.strictEqual(seen[0]!.url, 'https://api.anthropic.com/v1/models?limit=1000')
    assert.deepEqual(seen[0]!.headers, {
      authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
    })
  })

  test('every page counts toward the model count', async () => {
    const { fetcher, seen } = scriptedFetch([
      json(200, modelsPage(['a', 'b'], { last_id: 'b' })),
      json(200, modelsPage(['c'])),
    ])
    const result = await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(5000) })
    assert.deepEqual(result, {
      outcome: 'accepted',
      modelCount: 3,
      pages: [modelsPage(['a', 'b'], { last_id: 'b' }), modelsPage(['c'])],
    })
    assert.strictEqual(seen[1]!.url, 'https://api.anthropic.com/v1/models?limit=1000&after_id=b')
  })

  test('a revoked, malformed or forbidden token is refused', async (t) => {
    const log = captureLogs(t)
    for (const answer of [
      json(401, refusal('OAuth access token has been revoked.')),
      json(401, refusal('Invalid bearer token')),
      json(403, { type: 'error', error: { type: 'permission_error', message: 'forbidden' } }),
    ]) {
      const { fetcher } = scriptedFetch([answer])
      assert.deepEqual(
        await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(5000) }),
        {
          outcome: 'refused',
        },
      )
    }
    // A refusal is the answer, not a failure.
    assert.strictEqual(log.records.length, 0)
  })

  test('with no OAuth refusal recorded, an OAuth-shaped 401 is a refusal too, never a shape-only hold', async () => {
    // Task 1 recorded no answer refusing OAuth on the models endpoint, so the fallback ships disabled.
    const { fetcher } = scriptedFetch([
      json(401, refusal('OAuth authentication is currently not supported.')),
    ])
    assert.deepEqual(
      await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(5000) }),
      {
        outcome: 'refused',
      },
    )
  })

  test('a provider that is unreachable, limiting or failing reads as unavailable', async (t) => {
    const answers: Array<() => Response | Promise<Response>> = [
      () => Promise.reject(new TypeError('fetch failed')),
      json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }),
      json(500, { type: 'error', error: { type: 'api_error', message: 'oops' } }),
      json(529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }),
      () => new Response('not json', { status: 200 }),
    ]
    const log = captureLogs(t)
    for (const answer of answers) {
      const { fetcher } = scriptedFetch([answer])
      assert.deepEqual(
        await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(5000) }),
        {
          outcome: 'unavailable',
        },
      )
    }
    // Each failure is kept with what caused it.
    const unavailable = [
      { event: 'claude_token_check_unavailable', error: { cause: { message: 'fetch failed' } } },
      { event: 'claude_token_check_unavailable', error: { context: { http_status: 429 } } },
      { event: 'claude_token_check_unavailable', error: { context: { http_status: 500 } } },
      { event: 'claude_token_check_unavailable', error: { context: { http_status: 529 } } },
      { event: 'claude_token_check_unavailable', error: { code: 'malformed' } },
    ]
    assert.strictEqual(log.records.length, unavailable.length)
    for (const [index, expected] of unavailable.entries()) {
      assert.containSubset(log.records[index], expected)
    }
    // A JSON page that isn't a models list is kept too.
    const { fetcher } = scriptedFetch([json(200, {})])
    assert.deepEqual(
      await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(5000) }),
      { outcome: 'unavailable' },
    )
    assert.containSubset(log.records[5], {
      event: 'claude_token_check_unavailable',
      error: { code: 'malformed', context: { models_page: 'no_data_list' } },
    })
  })

  test('a check past its deadline reads as unavailable', async () => {
    const fetcher: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
      })
    assert.deepEqual(await checkClaudeToken(token, { fetcher, signal: AbortSignal.timeout(50) }), {
      outcome: 'unavailable',
    })
  })

  test('a token of the wrong shape is refused without a request', async () => {
    const { fetcher, seen } = scriptedFetch([])
    for (const shape of ['sk-ant-api03-a-key-not-a-token', 'sk-ant-oat01-short', '']) {
      assert.deepEqual(
        await checkClaudeToken(shape, { fetcher, signal: AbortSignal.timeout(5000) }),
        {
          outcome: 'refused',
        },
      )
    }
    assert.strictEqual(seen.length, 0)
  })
})
