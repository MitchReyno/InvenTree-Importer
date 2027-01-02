import { expect, test } from 'vitest'
import { imageSizes } from '@invimport/contracts/media'
import { photoEvidence, photoVersion } from '#/test/media-evidence'
import { photoPreview } from './PhotoTile'

const file = photoEvidence(1, 'Order sheet', {
  versions: [
    photoVersion(2, 1, {
      pages: [1, 2].map((page) => ({
        page,
        width: 800,
        height: 1000,
        sizes: imageSizes(800, 1000),
        preview_id: `70000000-0000-4000-8000-00000000000${page}`,
      })),
    }),
  ],
})
const link = {
  kind: 'capture_evidence' as const,
  evidence_id: file.id,
  version_id: file.versions[0].id,
  page: 1,
  label: 'Order sheet',
}

test('a link is pictured by the version and page it opens', () => {
  expect(photoPreview(link, [file])).toBe(file.versions[0].pages[0])
})

test.each([
  ['the files are not read yet', link, undefined],
  ['the file is gone', link, []],
  ['the version is gone', { ...link, version_id: '70000000-0000-4000-8000-000000000009' }, [file]],
  ['it names a later page, which Capture would not open at', { ...link, page: 2 }, [file]],
])('there is no picture when %s', (_why, target, evidence) => {
  expect(photoPreview(target, evidence)).toBeUndefined()
})
