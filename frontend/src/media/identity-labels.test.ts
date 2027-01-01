import { describe, expect, it } from 'vitest'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import { evidenceDisplayNames, mediaDisplayLabels, mediaIdentityLabels } from './identity-labels'

const names = (labels: ReadonlyMap<string, string>) => [...labels.values()]

const deleted = (n: number, label: string, position: number) => ({
  id: mediaId(n),
  label,
  position,
  removed_versions: [
    { id: mediaId(n * 100), kind: 'original' as const, media_type: 'image/jpeg' as const },
  ],
})

describe('evidenceDisplayNames', () => {
  it('numbers only files that share a name', () => {
    const files = [photoEvidence(1, 'a.jpg'), photoEvidence(2, 'b.jpg'), photoEvidence(3, 'a.jpg')]

    expect(names(evidenceDisplayNames(files))).toEqual(['a.jpg (1)', 'b.jpg', 'a.jpg (2)'])
  })

  it('keeps each number when a file is deleted', () => {
    const present = [photoEvidence(1, 'a.jpg'), photoEvidence(3, 'a.jpg')]
    const labels = evidenceDisplayNames(present, [deleted(2, 'a.jpg', 1)])

    expect(labels.get(mediaId(1))).toBe('a.jpg (1)')
    expect(labels.get(mediaId(2))).toBe('a.jpg (2)')
    expect(labels.get(mediaId(3))).toBe('a.jpg (3)')
  })

  it.each([
    ['past the end', [deleted(2, 'a.jpg', 5)]],
    ['below 0', [deleted(2, 'a.jpg', -1)]],
    ['between two', [deleted(2, 'a.jpg', 0.5)]],
    ['shared', [deleted(2, 'a.jpg', 0), deleted(4, 'b.jpg', 0)]],
  ])('names every file still when a place is %s', (_name, removed) => {
    const labels = evidenceDisplayNames([photoEvidence(1, 'a.jpg')], removed)

    expect(labels.get(mediaId(1))).toBe('a.jpg (1)')
    expect(labels.get(mediaId(2))).toBe('a.jpg (2)')
    expect(labels.size).toBe(removed.length + 1)
  })
})

describe('mediaDisplayLabels', () => {
  it('names each version by its file, crops counted, deleted ones too', () => {
    const crop = (n: number) => photoVersion(n, 1, { kind: 'derived' })

    const file = photoEvidence(1, 'a.jpg', { versions: [photoVersion(10, 1), crop(11), crop(12)] })
    const gone = {
      ...deleted(2, 'b.jpg', 1),
      removed_versions: [{ id: mediaId(20), kind: 'original', media_type: 'image/jpeg' } as const],
    }
    const { evidence, versions } = mediaDisplayLabels([file], [gone, deleted(3, 'c.jpg', 2)])

    expect(names(evidence)).toEqual(['a.jpg', 'b.jpg', 'c.jpg'])
    expect(names(versions)).toEqual([
      'a.jpg · original',
      'a.jpg · crop 1',
      'a.jpg · crop 2',
      'b.jpg · original',
      'c.jpg · original',
    ])
  })
})

describe('cut pages', () => {
  const pages = photoVersion(11, 1, {
    kind: 'derived',
    media_type: 'application/pdf',
    recipe: {
      version: 'pdf-page-extract/1',
      source_version_id: mediaId(10),
      source_digest: 'a'.repeat(64),
      first_page: 3,
      last_page: 5,
    },
  })

  it('are named by their range, or as cut pages once their file is deleted', () => {
    const versions = [photoVersion(10, 1, { media_type: 'application/pdf' }), pages]
    const file = photoEvidence(1, 'book.pdf', { versions })
    const { id, kind, media_type } = pages
    const gone = {
      ...deleted(2, 'b.pdf', 1),
      removed_versions: [{ id: `${id}x`, kind, media_type }],
    }

    expect(names(mediaDisplayLabels([file], [gone]).versions)).toEqual([
      'book.pdf · original',
      'book.pdf · pages 3–5',
      'b.pdf · cut pages',
    ])
    expect(mediaIdentityLabels([file]).versions.get(id)).toContain(' · pages 3–5 ')
  })
})

describe('mediaIdentityLabels', () => {
  it('shortens each ID only as far as it stays its own', () => {
    const near = photoEvidence(1, 'a.jpg', {
      versions: [photoVersion(2, 1), photoVersion(3, 1, { kind: 'derived' })],
    })
    const { evidence, versions } = mediaIdentityLabels([near])

    const short = (n: number) => mediaId(n).replaceAll('-', '')

    // These IDs differ in their last digit alone.
    expect(names(evidence)).toEqual([`a.jpg · evidence ${short(1)}`])
    expect(names(versions)).toEqual([
      `a.jpg · evidence ${short(1)} · original ${short(2)}`,
      `a.jpg · evidence ${short(1)} · crop ${short(3)}`,
    ])
  })

  it('shows at least eight characters of an ID like no other', () => {
    const alone = photoEvidence(1, 'a.jpg', { versions: [] })

    expect(names(mediaIdentityLabels([alone]).evidence)).toEqual(['a.jpg · evidence 20000000'])
  })
})
