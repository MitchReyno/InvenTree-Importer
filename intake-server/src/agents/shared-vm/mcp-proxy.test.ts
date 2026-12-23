import fs, { mkdtemp } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test, vi } from 'vitest'
import { previewImages, previewReply } from '#test/support/preview-replies.ts'
import type { EvidenceDelivery } from './evidence/stage-evidence.ts'
import { startMcpProxy } from './mcp-proxy.ts'

describe('mcp-proxy', () => {
  const evidenceId = '11111111-1111-4111-8111-111111111111'

  test('a duplicate argument cannot hide a reflected guest key from the proxy', async (t) => {
    let forwarded = false
    const proxy = await startMcpProxy(
      async () => {
        forwarded = true
        return { status: 200, body: '{}' }
      },
      true,
      'file',
      'fixture-key',
    )
    testCleanup(t).after(() => proxy.close())
    const response = await fetch(proxy.toolUrl, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + proxy.capability },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"status","arguments":{"text":"\\u0066ixture-key","text":"ok"}}}',
    })
    assert.strictEqual(forwarded, false)
    assert.strictEqual(response.status, 403)
    const ordinary = await fetch(proxy.toolUrl, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + proxy.capability },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'status', arguments: { text: 'Checking LTE bearer support' } },
      }),
    })
    assert.strictEqual(ordinary.status, 200)
    assert.strictEqual(forwarded, true)
  })

  const fetchCall = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'fetch_evidence', arguments: { evidence_id: evidenceId } },
  }

  /** Posts one provider request through a proxy that records what it forwards. */
  async function forwarded(t: TestHooks, body: string, delivery: EvidenceDelivery) {
    const requests: unknown[] = []
    const proxy = await startMcpProxy(
      async (request) => {
        requests.push(request.mcp)
        return { status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{"content":[]}}' }
      },
      true,
      delivery,
    )
    testCleanup(t).after(() => proxy.close())
    const response = await fetch(proxy.toolUrl, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + proxy.capability },
      body,
    })
    return { status: response.status, requests }
  }

  for (const delivery of ['file', 'inline'] as const) {
    test(`only one readable message is forwarded, for ${delivery} delivery`, async (t) => {
      const refused = {
        batch: JSON.stringify([fetchCall]),
        // The tool server's parser would drop the mark and accept this.
        'byte order mark': '\uFEFF' + JSON.stringify(fetchCall),
        'repeated key': JSON.stringify(fetchCall).replace('"id":1', '"id":2,"id":1'),
        // JSON.parse reads this as Infinity, which would be written out again as null.
        'number out of range': JSON.stringify(fetchCall).replace(
          JSON.stringify(evidenceId),
          '1e400',
        ),
        text: 'not json',
        empty: '',
        string: '"text"',
        null: 'null',
      }
      for (const [name, body] of Object.entries(refused)) {
        assert.deepEqual(await forwarded(t, body, delivery), { status: 400, requests: [] }, name)
      }
    })

    test(`a message is forwarded as the guest read it, for ${delivery} delivery`, async (t) => {
      const text = JSON.stringify(fetchCall)
      const spaced = JSON.stringify(fetchCall, null, 2)
      for (const body of [text, spaced]) {
        const { status, requests } = await forwarded(t, body, delivery)
        assert.deepEqual({ status, requests }, { status: 200, requests: [text] })
      }
    })
  }

  test('nested escapes in tool arguments are checked before forwarding', async (t) => {
    let forwarded = false
    const proxy = await startMcpProxy(
      async () => {
        forwarded = true
        return { status: 200, body: '{}' }
      },
      true,
      'file',
      'fixture-key',
    )
    testCleanup(t).after(() => proxy.close())
    const response = await fetch(proxy.toolUrl, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + proxy.capability },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'status', arguments: { text: '\\u0066ixture-key' } },
      }),
    })
    assert.strictEqual(forwarded, false)
    assert.strictEqual(response.status, 403)
  })

  test('the guest proxy refuses a preview reply that carries a release receipt', async (t) => {
    // The guest stages under its own temporary root. Keep the host fixture under ours.
    const create = mkdtemp
    const staging = vi
      .spyOn(fs, 'mkdtemp')
      .mockImplementation(() => create(join(tmpdir(), 'preview-')))
    syncBuiltinESMExports()
    testCleanup(t).after(() => {
      staging.mockRestore()
      syncBuiltinESMExports()
    })
    const mcp = JSON.stringify({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'ask', arguments: { preview: true } },
    })
    const requests: Record<string, unknown>[] = []
    const proxy = await startMcpProxy(
      async (message) => {
        requests.push(message)
        return {
          status: 200,
          body: previewReply(8, previewImages(1)),
          releaseId: 'not-for-previews',
        }
      },
      true,
      'inline',
    )
    try {
      const response = await fetch(proxy.toolUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + proxy.capability },
        body: mcp,
      })
      assert.strictEqual(response.status, 502)
      assert.strictEqual(requests.length, 1)
    } finally {
      await proxy.close()
    }
  })
})
