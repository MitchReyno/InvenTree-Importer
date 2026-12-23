import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256Hex, testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { previewImages, previewReply } from '#test/support/preview-replies.ts'
import { stagePreview } from './stage-evidence.ts'

describe('stage-evidence: previews', () => {
  test('a staged preview must match the trusted listing, at most five images, with no source', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'bench-preview-test-'))
    testCleanup(t).after(() => rm(dir, { recursive: true, force: true }))
    const directory = async () => dir

    const five = previewImages(5)
    const staged = JSON.parse(
      await stagePreview(3, previewReply(3, five), directory, 'file'),
    ).result
    assert.deepEqual(
      staged.structuredContent.local_files.map((file: { figure: number; sha256: string }) => [
        file.figure,
        file.sha256,
      ]),
      five.map((bytes, index) => [index + 1, sha256Hex(bytes)]),
    )
    assert.strictEqual(staged.content.length, 2, 'file delivery sends metadata and guidance only')
    assert.match(staged.content[1].text, /don't load it into a script/)
    assert.match(
      staged.content[1].text,
      /underlying evidence photo, call fetch_evidence with a region, or inspect_region/,
    )

    const refusals: [string, string][] = [
      ['six images', previewReply(4, previewImages(6))],
      [
        'a swapped digest',
        previewReply(4, previewImages(2), [
          sha256Hex(Buffer.from('other')),
          sha256Hex(previewImages(2)[1]!),
        ]),
      ],
      ['a missing listing', previewReply(4, previewImages(2), [sha256Hex(previewImages(2)[0]!)])],
      ['another call', previewReply(5, previewImages(1))],
    ]
    const before = (await readdir(dir)).length
    for (const [name, body] of refusals) {
      await expect(stagePreview(4, body, directory, 'inline'), name).rejects.toThrow(
        /invalid_preview_file/,
      )
    }
    const withSource = JSON.parse(previewReply(4, previewImages(1)))
    withSource.result.structuredContent.source = { kind: 'media_version', version_id: 'v' }
    await expect(stagePreview(4, JSON.stringify(withSource), directory, 'inline')).rejects.toThrow(
      /invalid_preview_file/,
    )
    assert.strictEqual(
      (await readdir(dir)).length,
      before,
      'a refusal stages no file before the bad image',
    )
  })
})
