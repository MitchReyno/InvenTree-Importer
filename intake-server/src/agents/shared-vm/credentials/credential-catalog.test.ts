import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { CatalogReadError, claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import { CATALOG_FRAME_BYTES } from '#/agents/shared-vm/model-catalog.ts'
import { claudeCatalogReader, trimModelsPage } from './credential-catalog.ts'
import { VersionStore } from './credential-versions.ts'

useSystemClock()

describe('credential-catalog', () => {
  const token = 'sk-ant-oat01-claude-catalog-sentinel_value'

  // An entry with every key task 1 recorded from Anthropic's `GET /v1/models` for a setup token
  // (the change's notes.md, "Task 1"); the values beside `id`, `display_name` and
  // `capabilities.effort` are representative, since the reader drops them.
  function recordedEntry(id: string, displayName: string, efforts: string[]) {
    const effort: Record<string, unknown> = { supported: efforts.length > 0 }
    for (const level of efforts) {
      effort[level] = { supported: true }
    }
    return {
      type: 'model',
      id,
      display_name: displayName,
      created_at: '2026-10-01T00:00:00Z',
      capabilities: { effort, vision: { supported: true }, citations: { supported: true } },
      deprecated_at: null,
      lifecycle: 'active',
      line: 'claude',
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
      retires_at: null,
    }
  }

  function page(data: unknown[], lastId: string | null, hasMore = false) {
    return { data, has_more: hasMore, first_id: null, last_id: lastId }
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

  async function tokens(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'claude-catalog-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return new VersionStore(join(root, 'claude-versions', 'token'))
  }

  test('a Claude list is every page of the models endpoint, read with the named token version', async (t) => {
    const store = await tokens(t)
    const other = await store.createSecret({
      secret: token + 'other',
      checked: 'provider',
      modelCount: 1,
    })
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    // The default is another version: a read uses only the one it names.
    await store.setDefault(other)
    const first = page(
      [
        recordedEntry('claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high', 'max']),
        recordedEntry('claude-sonnet-5-5', 'Claude Sonnet 5.5', ['low', 'high']),
      ],
      'claude-sonnet-5-5',
      true,
    )
    const second = page(
      [recordedEntry('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', [])],
      'claude-haiku-4-5-20251001',
    )
    const { fetcher, seen } = scriptedFetch([json(200, first), json(200, second)])

    const read = await claudeCatalogReader(store, fetcher).read(
      AbortSignal.timeout(5000),
      versionId,
    )

    assert.deepEqual(
      seen.map((request) => request.url),
      [
        'https://api.anthropic.com/v1/models?limit=1000',
        'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-5-5',
      ],
    )
    for (const request of seen) {
      assert.deepEqual(request.headers, {
        authorization: `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
      })
    }
    assert.strictEqual(read.versionId, versionId)
    assert.strictEqual(read.source, 'api')
    assert.strictEqual(read.cliVersion, null)
    // Each entry is cut down to the fields the normaliser reads.
    assert.deepEqual(read.raw, [
      {
        data: [
          {
            id: 'claude-opus-5-5',
            display_name: 'Claude Opus 5.5',
            capabilities: {
              effort: {
                supported: true,
                low: { supported: true },
                medium: { supported: true },
                high: { supported: true },
                max: { supported: true },
              },
            },
          },
          {
            id: 'claude-sonnet-5-5',
            display_name: 'Claude Sonnet 5.5',
            capabilities: {
              effort: { supported: true, low: { supported: true }, high: { supported: true } },
            },
          },
        ],
      },
      {
        data: [
          {
            id: 'claude-haiku-4-5-20251001',
            display_name: 'Claude Haiku 4.5',
            capabilities: { effort: { supported: false } },
          },
        ],
      },
    ])
    // The cut-down pages normalise to exact IDs and efforts, not the setup-token state.
    assert.deepEqual(
      claudeApiModels(read.raw as unknown[]).map((model) => [model.id, model.efforts]),
      [
        ['claude-opus-5-5', ['low', 'medium', 'high', 'max']],
        ['claude-sonnet-5-5', ['low', 'high']],
        ['claude-haiku-4-5-20251001', []],
      ],
    )
    assert.ok(!JSON.stringify(read).includes(token))
  })

  test('a full recorded-size list fits the catalogue frame once cut down', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 60,
    })
    // Far more models than task 1's 14, each with every recorded key.
    const entries = Array.from({ length: 200 }, (_, i) =>
      recordedEntry(`claude-model-${i}`, `Claude Model ${i}`, ['low', 'medium', 'high', 'max']),
    )
    const answer = page(entries, 'claude-model-199')
    assert.ok(Buffer.byteLength(JSON.stringify(answer)) > CATALOG_FRAME_BYTES)
    const { fetcher } = scriptedFetch([json(200, answer)])
    const read = await claudeCatalogReader(store, fetcher).read(
      AbortSignal.timeout(5000),
      versionId,
    )
    const framed = {
      model_catalog: { version_id: versionId, source: 'api', cli_version: null, raw: read.raw },
    }
    assert.ok(Buffer.byteLength(JSON.stringify(framed)) < CATALOG_FRAME_BYTES - 4)
  })

  test('a missing version reads as signed out and asks Anthropic nothing', async (t) => {
    const store = await tokens(t)
    const { fetcher, seen } = scriptedFetch([])
    await expect(
      claudeCatalogReader(store, fetcher).read(AbortSignal.timeout(5000), 'c'.repeat(32)),
    ).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'signed_out')(value) ===
        true,
    )
    assert.strictEqual(seen.length, 0)
  })

  test('every 401 or 403 is signed out: the CLI fallback ships disabled', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    for (const answer of [
      json(401, refusal('OAuth access token has been revoked.')),
      json(401, refusal('OAuth authentication is currently not supported.')),
      json(403, { type: 'error', error: { type: 'permission_error', message: 'forbidden' } }),
    ]) {
      const { fetcher, seen } = scriptedFetch([answer])
      await expect(
        claudeCatalogReader(store, fetcher).read(AbortSignal.timeout(5000), versionId),
      ).rejects.toSatisfy(
        (value) =>
          ((error) => error instanceof CatalogReadError && error.code === 'signed_out')(value) ===
          true,
      )
      assert.strictEqual(seen.length, 1)
    }
  })

  test('an unreachable or failing models endpoint reads as unavailable', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    for (const answer of [
      () => Promise.reject(new TypeError('fetch failed')),
      json(500, { type: 'error', error: { type: 'api_error', message: 'oops' } }),
    ]) {
      const { fetcher } = scriptedFetch([answer])
      await expect(
        claudeCatalogReader(store, fetcher).read(AbortSignal.timeout(5000), versionId),
      ).rejects.toSatisfy(
        (value) =>
          ((error) => error instanceof CatalogReadError && error.code === 'unavailable')(value) ===
          true,
      )
    }
  })

  test('a list that repeats the token it was read with is refused, and the next one is served', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 1,
    })
    const escaped = token.replaceAll('a', '\\u0061')
    const half = Math.ceil(token.length / 2)
    const named = (...names: string[]) =>
      page(
        names.map((name, i) => recordedEntry(`claude-model-${i}`, name, ['low'])),
        null,
      )
    const reflected = [
      named(token),
      named(`Claude ${token}`),
      named(escaped),
      named('Claude Opus 5.5', token.slice(0, half), token.slice(half)),
      page([recordedEntry(token, 'Claude Opus 5.5', [])], null),
    ]
    const ordinary = named('Claude Opus 5.5')
    const { fetcher } = scriptedFetch([...reflected, ordinary].map((answer) => json(200, answer)))
    const reader = claudeCatalogReader(store, fetcher)
    for (const _answer of reflected) {
      const error: unknown = await reader
        .read(AbortSignal.timeout(5000), versionId)
        .catch((caught: unknown) => caught)
      assert.instanceOf(error, CatalogReadError)
      assert.strictEqual(error.code, 'malformed')
      assert.isUndefined(error.cause)
    }
    const read = await reader.read(AbortSignal.timeout(5000), versionId)
    assert.deepEqual(
      claudeApiModels(read.raw as unknown[]).map((model) => model.name),
      ['Opus 5.5'],
    )
  })

  test('a page or entry of another shape is passed on for the normaliser to refuse', () => {
    for (const page of [null, 'text', [], { data: 'x' }]) {
      assert.deepEqual(trimModelsPage(page), page)
    }
    assert.deepEqual(trimModelsPage({ data: [5, { id: 1, capabilities: 'x' }], extra: 1 }), {
      data: [5, { id: 1, display_name: undefined, capabilities: 'x' }],
    })
  })

  test('only supported effort levels are kept, and a malformed one stays to be refused', () => {
    const effort = (value: unknown) =>
      (
        trimModelsPage({ data: [{ id: 'm', capabilities: { effort: value } }] }) as {
          data: { capabilities: { effort: unknown } }[]
        }
      ).data[0]!.capabilities.effort

    assert.deepEqual(
      effort({ supported: true, low: { supported: true, note: 'x' }, max: { supported: false } }),
      { supported: true, low: { supported: true } },
    )
    assert.deepEqual(effort({ supported: true, low: 'yes' }), { supported: true, low: 'yes' })
    assert.deepEqual(effort({ supported: 'no', low: { supported: true } }), { supported: false })
    assert.strictEqual(effort('x'), 'x')
  })
})
