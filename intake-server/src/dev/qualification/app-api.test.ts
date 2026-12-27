import { assert, describe, expect, test, vi } from 'vitest'
import { READ_LEVEL, READ_LEVEL_HEADER, HISTORY_HEADER } from '@invimport/contracts'
import { appApi, AppRefusal, atRevision } from './app-api.ts'

describe('app-api', () => {
  const ORIGIN = 'http://127.0.0.1:5173'

  const OPEN = { mode: 'development-key', csrf_token: 'csrf', history_id: 'history' }

  const answering = (...replies: [number, unknown][]) => {
    const left = [[200, OPEN], ...replies]
    return vi.fn<typeof fetch>(async () => {
      const [status, body] = left.shift() as [number, unknown]
      return new Response(JSON.stringify(body), { status })
    })
  }

  test('requests carry what a current page sends', async () => {
    const send = answering([200, { id: 1 }], [200, { id: 2 }])
    const app = await appApi(ORIGIN, send)
    assert.deepEqual(await app.get('/runs/1'), { id: 1 })
    assert.deepEqual(await app.send('/runs/1/pause', { a: 1 }, 'PUT'), { id: 2 })
    const [url, init] = send.mock.calls[2]!
    assert.strictEqual(url, `${ORIGIN}/api/v1/runs/1/pause`)
    assert.deepInclude(init, { method: 'PUT', body: '{"a":1}' })
    assert.deepInclude(init!.headers, {
      origin: ORIGIN,
      'x-intake-csrf': 'csrf',
      [HISTORY_HEADER]: 'history',
      [READ_LEVEL_HEADER]: String(READ_LEVEL),
    })
    const keys = send.mock.calls.map(([, each]) => (each!.headers as never)['idempotency-key'])
    assert.strictEqual(new Set(keys).size, 3)
  })

  test('an original is uploaded as bytes, at the revision and label given', async () => {
    const send = answering([200, {}])
    await (await appApi(ORIGIN, send)).upload('b', '4', 'Photo 1', Buffer.from('png'))
    const [, init] = send.mock.calls[1]!
    assert.deepInclude(init!.headers, {
      'content-type': 'application/octet-stream',
      'x-intake-media-revision': '4',
      'x-intake-media-label': 'Photo%201',
    })
    assert.strictEqual(Buffer.from(init!.body as Uint8Array).toString(), 'png')
  })

  test('a refusal says what was asked and what the app answered', async () => {
    const app = await appApi(ORIGIN, answering([409, { code: 'stale' }]))
    await expect(app.send('/batches', {})).rejects.toThrow(
      'POST /batches answered 409: {"code":"stale"}',
    )
  })

  test('an app that asks people to sign in is refused before anything else is asked', async () => {
    const send = vi.fn<typeof fetch>(async () => {
      const signedOut = { mode: 'inventree-login', status: 'sign_in_required', csrf_token: null }
      return new Response(JSON.stringify(signedOut))
    })
    await expect(appApi(ORIGIN, send)).rejects.toThrow('qualification_needs_development_key')
    assert.strictEqual(send.mock.calls.length, 1)
  })

  test('only a moved revision has a request sent again', async () => {
    for (const [status, answer] of [
      [409, '{"code":"revision_conflict"}'],
      [412, '{"code":"stock_field_changed"}'],
      [412, 'null'],
      [502, 'Bad gateway'],
    ] as const) {
      const send = vi.fn(async () => {
        throw new AppRefusal('POST /edits', status, answer)
      })
      await expect(atRevision(async () => ({ revision: '1' }), send)).rejects.toThrow(answer)
      assert.strictEqual(send.mock.calls.length, 1)
    }
  })
})
