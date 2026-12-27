import { assert, describe, expect, test } from 'vitest'
import {
  anthropicModelPages,
  apiKeyGeneration,
  catalogRoute,
  hostClaudeApiReader,
  NO_API_KEY_GENERATION,
} from './readers.ts'

const never = new AbortController().signal

/** A models API that gives these replies in turn and keeps what it was asked. */
function api(...replies: Response[]) {
  const asked: { url: URL; headers: Headers }[] = []
  const fetcher = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    asked.push({ url: new URL(String(input)), headers: new Headers(init?.headers) })
    return replies.shift() ?? assert.fail('asked again')
  }) as typeof fetch
  return { fetcher, asked }
}

const pages = (...replies: Response[]) =>
  anthropicModelPages({ apiKey: 'synthetic-key' }, api(...replies).fetcher, never)
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

describe('readers', () => {
  test('pages are read in order, each after the last model of the one before', async () => {
    const first = { data: [], has_more: true, last_id: 'model-1' }
    const second = { data: [], has_more: false, last_id: 'model-2' }
    const { fetcher, asked } = api(json(first), json(second))

    assert.deepEqual(await anthropicModelPages({ apiKey: 'k' }, fetcher, never), [first, second])
    assert.deepEqual(
      asked.map(({ url }) => url.searchParams.get('after_id')),
      [null, 'model-1'],
    )
  })

  test('one credential header is sent: the key, or the subscription token', async () => {
    for (const [credential, header, value, other] of [
      [{ apiKey: 'k' }, 'x-api-key', 'k', 'authorization'],
      [{ oauthToken: 't' }, 'authorization', 'Bearer t', 'x-api-key'],
    ] as const) {
      const { fetcher, asked } = api(json({ data: [], has_more: false }))
      await anthropicModelPages(credential, fetcher, never)

      assert.strictEqual(asked[0]!.headers.get(header), value)
      assert.isFalse(asked[0]!.headers.has(other))
    }
  })

  test('a list that names no next page, or never ends, is malformed', async () => {
    const more = () => json({ data: [], has_more: true, last_id: 'model' })

    await expect(pages(json({ data: [], has_more: true }))).rejects.toMatchObject({
      code: 'malformed',
    })
    await expect(pages(...Array.from({ length: 10 }, more))).rejects.toMatchObject({
      code: 'malformed',
    })
  })

  test('a refused key is signed out, and any other failure is unavailable', async () => {
    for (const [reply, code] of [
      [json({}, 401), 'signed_out'],
      [json({}, 403), 'signed_out'],
      [json({}, 500), 'unavailable'],
      [new Response('{'), 'malformed'],
      [new Response(new Uint8Array([0xff])), 'malformed'],
    ] as const) {
      await expect(pages(reply)).rejects.toMatchObject({ code })
    }
    const failing = (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch
    await expect(anthropicModelPages({ apiKey: 'k' }, failing, never)).rejects.toMatchObject({
      code: 'unavailable',
    })
    await expect(
      anthropicModelPages({ apiKey: 'k' }, failing, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: 'timeout' })
  })

  test('an oversized reply is cancelled and refused, though the cancel never settles', async () => {
    const chunk = new Uint8Array(64 * 1024).fill(0x20)
    let cancelled = false
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(chunk),
      cancel: () => {
        cancelled = true
        return new Promise<void>(() => {})
      },
    })

    await expect(pages(new Response(endless))).rejects.toMatchObject({ code: 'malformed' })
    assert.isTrue(cancelled)
  })

  test('a key’s generation changes with it and never shows it', async () => {
    const generation = (key?: string) =>
      hostClaudeApiReader('secret', () => key, api().fetcher).generation(never)

    assert.strictEqual(await generation(), NO_API_KEY_GENERATION)
    assert.strictEqual(await generation(' '), NO_API_KEY_GENERATION)
    assert.strictEqual(await generation(' key '), await generation('key'))
    assert.notStrictEqual(await generation('key'), await generation('other'))
    assert.notStrictEqual(
      apiKeyGeneration('secret', 'claude', 'key'),
      apiKeyGeneration('secret', 'codex', 'key'),
    )
    assert.match((await generation('key'))!, /^[0-9a-f]{32}$/)
    await expect(
      hostClaudeApiReader('secret', () => undefined, api().fetcher).read(never),
    ).rejects.toMatchObject({ code: 'signed_out' })
  })

  test('shared-vm-agent/4 reads model lists in the guest', () => {
    assert.strictEqual(catalogRoute('shared-vm-agent/4'), 'guest')
  })

  test('a scripted profile reads no model list, so both providers keep the built-in ones', () => {
    assert.strictEqual(catalogRoute('synthetic-session/1'), undefined)
  })
})
