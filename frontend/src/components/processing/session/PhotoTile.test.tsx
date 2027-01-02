import { expect, test } from 'vitest'
import { photoEvidence, photoVersion } from '#/test/media-evidence'
import { photoPreview } from './PhotoTile'

const file = photoEvidence(1, 'Order sheet', {
  versions: [
    photoVersion(2, 1, {
      pages: [1, 2].map((page) => ({
        page,
        width: 800,
        height: 1000,
        preview_id: `70000000-0000-4000-8000-00000000000${page}`,
      })),
    }),
  ],
})
const link = {
  kind: 'capture_evidence' as const,
  evidence_id: file.id,
  version_id: file.versions[0].id,
  page: 2,
  label: 'Order sheet',
}

test('a link is pictured by the page it names', () => {
  expect(photoPreview(link, [file])).toBe(file.versions[0].pages[1].preview_id)
})

test.each([
  ['the files are not read yet', link, undefined],
  ['the file is gone', link, []],
  ['the version is gone', { ...link, version_id: '70000000-0000-4000-8000-000000000009' }, [file]],
  ['the page was never decoded', { ...link, page: 3 }, [file]],
  [
    'it is not a photo',
    { kind: 'external_url' as const, url: 'https://a.example', label: 'A' },
    [file],
  ],
])('there is no picture when %s', (_why, target, evidence) => {
  expect(photoPreview(target, evidence)).toBeUndefined()
})
