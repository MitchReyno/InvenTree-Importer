import { assert, describe, test } from 'vitest'
import { evidenceRequest, singleMessage } from './evidence-request.ts'

describe('evidence-request', () => {
  test('only an ask with preview: true is a preview request', () => {
    const call = (name: string, args: unknown) =>
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'p-9',
        method: 'tools/call',
        params: { name, arguments: args },
      })
    assert.deepEqual(evidenceRequest(call('ask', { preview: true })), {
      id: 'p-9',
      kind: 'preview',
    })
    assert.strictEqual(evidenceRequest(call('ask', { preview: 'true' })), undefined)
    assert.strictEqual(evidenceRequest(call('ask', {})), undefined)
    assert.deepEqual(evidenceRequest(call('fetch_evidence', {})), { id: 'p-9', kind: 'fetch' })
  })
  test('a call of an image tool is a tool image, and any other message is none', () => {
    const message = (values: object) =>
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {}, ...values })

    for (const name of ['inspect_region', 'preview_images', 'match_logo']) {
      assert.deepEqual(evidenceRequest(message({ params: { name } })), {
        id: 1,
        kind: 'tool_image',
      })
    }
    for (const other of [
      message({ params: { name: 'status' } }),
      message({ params: { name: 'fetch_evidence' }, id: null }),
      message({ params: { name: 'fetch_evidence' }, jsonrpc: '1.0' }),
      message({ params: { name: 'fetch_evidence' }, method: 'tools/list' }),
      'null',
      'not json',
      { method: 'tools/call' },
    ]) {
      assert.isUndefined(evidenceRequest(other))
    }
  })

  test('one readable message is written out again, and anything else is none', () => {
    assert.strictEqual(
      singleMessage('{ "id": 1,\n "method": "ping" }', 100),
      '{"id":1,"method":"ping"}',
    )
    for (const body of [
      '[{"id":1}]',
      'null',
      '"text"',
      '{"id":1,"id":2}',
      '{"id":1e400}',
      '{',
      '',
    ]) {
      assert.isUndefined(singleMessage(body, 100), body)
    }
    assert.isUndefined(singleMessage('{"id":1}', 7))
  })
})
