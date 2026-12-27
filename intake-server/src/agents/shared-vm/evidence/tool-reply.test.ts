import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { evidenceFormatHeader, TurnEvidenceReleases } from './evidence-release.ts'
import { sendToolReply } from './tool-reply.ts'

const IMAGE_MAX_BYTES = 4 * 1024 * 1024

function call(name: string, args: object = {}) {
  const params = { name, arguments: args }
  return JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params })
}

/** A notification, which the tool server accepts without a body. */
const NOTIFICATION = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })

/** A fetched photo's reply, as the tool server sends one (`agents/tools/server.ts`). */
const FETCHED = JSON.stringify({
  jsonrpc: '2.0',
  id: 7,
  result: {
    isError: false,
    content: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    structuredContent: {
      ok: true,
      view_seq: '3',
      source: { kind: 'media_version', version_id: testId('1', 1) },
    },
  },
})

function answered(body: string | null, status = 200) {
  return new Response(body, { status, headers: { [evidenceFormatHeader]: 'current' } })
}

/** The one frame the guest is sent, and the limit it is sent under. */
async function reply(mcp: string, response: Response) {
  const sent: { reply: Record<string, unknown>; maxBytes: number | undefined }[] = []
  const frames = {
    send: async (frame: unknown, maxBytes?: number) => {
      sent.push({ reply: frame as Record<string, unknown>, maxBytes })
    },
  }
  await sendToolReply(frames, mcp, response, new TurnEvidenceReleases(), IMAGE_MAX_BYTES)
  assert.lengthOf(sent, 1)
  return sent[0]!
}

describe('tool-reply', () => {
  test('a fetched photo is sent with its release and the image limit', async () => {
    const { reply: sent, maxBytes } = await reply(call('fetch_evidence'), answered(FETCHED))
    assert.strictEqual(maxBytes, IMAGE_MAX_BYTES)
    assert.deepInclude(sent, { status: 200, body: FETCHED, evidenceFormat: 'current' })
    assert.property(sent, 'releaseId')
  })

  test('a preview and an image tool get the image limit but no release', async () => {
    // A fetch's body, which would earn a release if the call's kind went unchecked.
    for (const mcp of [call('ask', { preview: true }), call('inspect_region')]) {
      assert.deepEqual(await reply(mcp, answered(FETCHED)), {
        reply: { status: 200, body: FETCHED },
        maxBytes: IMAGE_MAX_BYTES,
      })
    }
  })

  test('any other call keeps the ordinary limit, and a failed fetch names no release', async () => {
    assert.deepEqual(await reply(call('read_guide'), answered('{}')), {
      reply: { status: 200, body: '{}' },
      maxBytes: undefined,
    })
    assert.deepEqual((await reply(call('fetch_evidence'), answered('busy', 503))).reply, {
      status: 503,
      body: 'busy',
    })
    assert.deepEqual((await reply(NOTIFICATION, answered(null, 202))).reply, {
      status: 202,
      body: '',
    })
  })

  test('a body over the limit its call allows is refused', async () => {
    const large = 'x'.repeat(IMAGE_MAX_BYTES)
    assert.strictEqual((await reply(call('inspect_region'), answered(large))).reply.body, large)
    await expect(reply(call('inspect_region'), answered(large + 'x'))).rejects.toThrow()
    await expect(reply(call('read_guide'), answered(large))).rejects.toThrow()
  })
})
