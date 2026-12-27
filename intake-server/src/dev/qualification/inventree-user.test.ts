import { assert, describe, expect, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { basic, inventreeUser, record, rows, token } from './inventree-user.ts'

useSystemClock()

describe('inventree-user', () => {
  const answering = (body: string, status = 200) =>
    vi.fn<typeof fetch>(async () => new Response(body, { status }))

  test('a request goes to the local InvenTree as the account, and follows no redirect', async () => {
    const send = answering('{"pk":1}')
    const reply = await inventreeUser(token('abc'), send).send('PATCH', '/api/part/1/', { a: 1 })
    assert.deepEqual([reply.status, reply.body], [200, { pk: 1 }])
    const [url, init] = send.mock.calls[0]!
    assert.strictEqual(String(url), 'http://127.0.0.1:4320/api/part/1/')
    assert.deepInclude(init, { method: 'PATCH', redirect: 'manual', body: '{"a":1}' })
    assert.deepInclude(init!.headers, { authorization: 'Token abc' })
  })

  test('an address that isn’t the local InvenTree’s is refused before any request', async () => {
    const send = answering('{}')
    for (const path of [
      'https://inventory.example/api/',
      '//inventory.example/',
      'http://[::1]/',
    ]) {
      await expect(inventreeUser(basic('a', 'b'), send).get(path)).rejects.toThrow(
        'local_inventree_only',
      )
    }
    assert.strictEqual(send.mock.calls.length, 0)
  })

  test('a file is attached as JSON under its name', async () => {
    const send = answering('{}', 201)
    const fields = { model_type: 'part', model_id: '1' }
    await inventreeUser('x', send).attach(fields, 'a.json', Buffer.from('{}'))
    const form = send.mock.calls[0]![1]!.body as FormData
    const file = form.get('attachment') as File
    assert.deepEqual(
      [file.name, file.type, await file.text()],
      ['a.json', 'application/json', '{}'],
    )
    assert.strictEqual(form.get('model_type'), 'part')
  })

  test('a reply that isn’t the record or page expected names the status and the reply', async () => {
    const user = inventreeUser('x', answering('not JSON', 502))
    const reply = await user.send('DELETE', '/api/part/1/')
    assert.throws(() => record(reply, 200, 'the Part'), 'the Part answered 502: null')
    const page = { status: 200, body: { count: 1 }, bytes: Buffer.alloc(0) }
    assert.throws(() => rows(page, 'the Parts'), 'the Parts answered no list')
  })
})
