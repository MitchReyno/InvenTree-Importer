import { assert, describe, expect, test } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageEvidence } from './stage-evidence.ts'

describe('stage-evidence', () => {
  const bytes = Buffer.from('a delivered image')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const otherSha256 = createHash('sha256').update('another image').digest('hex')
  const source = {
    kind: 'media_version',
    evidence_id: '11111111-1111-4111-8111-111111111111',
    version_id: '22222222-2222-4222-8222-222222222222',
    sha256: otherSha256,
  }
  const delivered = {
    page: 1,
    width: 1,
    height: 1,
    scale: 0.5,
    media_type: 'image/png',
    sha256,
  }

  function fetchReply(metadata: Record<string, unknown>) {
    return JSON.stringify({
      id: 1,
      result: {
        structuredContent: { ok: true, pending_inbox: 0, source, ...metadata },
        content: [{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }],
      },
    })
  }

  async function unused(): Promise<string> {
    throw new Error('unexpected write')
  }

  async function scratch(t: TestHooks) {
    const directory = await mkdtemp(join(tmpdir(), 'bench-stage-evidence-'))
    testCleanup(t).after(() => rm(directory, { recursive: true, force: true }))
    return directory
  }

  test('a current reply is staged with its own digest and still cites the original', async (t) => {
    const directory = await scratch(t)
    const reply = fetchReply({ delivered })
    const staged = await stageEvidence(1, reply, async () => directory, 'file', 'current')
    const metadata = JSON.parse(staged).result.structuredContent
    assert.strictEqual(metadata.local_file.sha256, sha256)
    assert.deepEqual(metadata.source, source)
    assert.deepEqual(await readFile(metadata.local_file.path), bytes)
  })

  for (const delivery of ['file', 'inline'] as const) {
    test(`a reply not labelled current is refused before anything is written, for ${delivery} delivery`, async () => {
      for (const format of ['legacy', 'unknown', '', null, undefined]) {
        await expect(
          stageEvidence(1, fetchReply({ delivered }), unused, delivery, format),
          String(format),
        ).rejects.toThrow(/invalid_evidence_format/)
      }
    })

    test(`a current reply must describe the image it carries, for ${delivery} delivery`, async () => {
      const refused = {
        'no delivered image': {},
        'page sizes instead of a digest': { pages: [{ page: 1, width: 1, height: 1 }] },
        'no digest': { delivered: { ...delivered, sha256: undefined } },
        "another image's digest": { delivered: { ...delivered, sha256: otherSha256 } },
        'no width': { delivered: { ...delivered, width: undefined } },
        'a negative height': { delivered: { ...delivered, height: -1 } },
        'no scale': { delivered: { ...delivered, scale: undefined } },
        'another type': { delivered: { ...delivered, media_type: 'image/jpeg' } },
      }
      for (const [name, metadata] of Object.entries(refused)) {
        await expect(
          stageEvidence(1, fetchReply(metadata), unused, delivery, 'current'),
          name,
        ).rejects.toThrow(/invalid_evidence_file/)
      }
    })
  }
})
