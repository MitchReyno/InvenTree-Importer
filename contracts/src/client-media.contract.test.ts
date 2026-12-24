import { assert, describe, expect, test } from 'vitest'
import { mediaClient } from './client-media.ts'
import { TEST_IDS } from './testing/ids.ts'

const { batch, evidence, version } = TEST_IDS

/** A client whose server would refuse everything, and what reached that server. */
function world() {
  const sent: { route: string; headers: Headers; body: unknown }[] = []
  const client = mediaClient('http://127.0.0.1:1', 'token', async (url, init) => {
    const { pathname, search } = new URL(String(url))
    sent.push({
      route: `${init?.method} ${pathname}${decodeURIComponent(search)}`,
      headers: new Headers(init?.headers),
      body: init?.body,
    })
    return Response.json(
      { code: 'busy', message: 'Busy', recovery: 'wait', correlation_id: 'req-1' },
      { status: 503 },
    )
  })
  return { client, sent }
}

const at = (path: string) => `/api/v1/batches/${batch}/${path}`

describe('client-media', () => {
  test('reads go to their own routes, and a removal’s impact names every photo', async () => {
    const { client, sent } = world()

    await expect(client.snapshot(batch)).rejects.toThrow('busy')
    await expect(client.removalImpact(batch, [evidence, version])).rejects.toThrow('busy')

    assert.deepEqual(
      sent.map(({ route }) => route),
      [
        `GET ${at('media')}`,
        `GET ${at('media/removal-impact')}?evidence_ids=${evidence},${version}`,
      ],
    )
  })

  test('an upload sends the bytes alone, with what they are in its headers', async () => {
    const { client, sent } = world()

    await expect(
      client.upload(batch, '9007199254740993', 'Étiquette 1', new Blob(['bytes']), 'key-1'),
    ).rejects.toThrow('busy')

    const [{ body, headers, route }] = sent
    assert.strictEqual(route, `POST ${at('media/originals')}`)
    assert.strictEqual(new TextDecoder().decode(body as ArrayBuffer), 'bytes')
    assert.deepInclude(Object.fromEntries(headers), {
      'content-type': 'application/octet-stream',
      'idempotency-key': 'key-1',
      'x-intake-media-revision': '9007199254740993',
      'x-intake-media-label': '%C3%89tiquette%201',
    })
  })

  test('an upload the server would refuse is never sent', async () => {
    const { client, sent } = world()
    const upload = ({ bytes = new Blob(['a']), label = 'Front', revision = '1' }) =>
      client.upload(batch, revision, label, bytes, 'key-1')

    await expect(upload({ bytes: new Blob([]) })).rejects.toThrow('invalid_upload_size')
    await expect(upload({ bytes: 'a' as unknown as Blob })).rejects.toThrow('invalid_upload_size')
    await expect(upload({ label: '' })).rejects.toThrow('invalid_upload_label')
    for (const revision of ['0', '01', '9223372036854775808', 1 as unknown as string]) {
      await expect(upload({ revision }), String(revision)).rejects.toThrow('invalid_contract')
    }
    assert.deepEqual(sent, [])

    await expect(upload({ revision: '9223372036854775807' })).rejects.toThrow('busy')
    assert.lengthOf(sent, 1)
  })
})
