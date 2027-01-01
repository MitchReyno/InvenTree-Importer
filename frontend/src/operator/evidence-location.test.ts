import { describe, expect, it } from 'vitest'
import { evidenceFromHash, retainEvidenceQuery, withEvidence } from './evidence-location'

const id = (n: number) => `20000000-0000-4000-8000-${n.toString().padStart(12, '0')}`

const SELECTION = { evidenceId: id(1), versionId: id(2), page: 3, previewId: id(4) }
const LINK = `#/batch?source=${id(1)}&version=${id(2)}&page=3&preview=${id(4)}`

describe('evidence-location', () => {
  it('reads back the link it writes, beside the rest of the query', () => {
    expect(withEvidence('#/batch', SELECTION)).toBe(LINK)
    expect(evidenceFromHash(LINK)).toEqual(SELECTION)
    const filtered = withEvidence('#/batch?filter=low', SELECTION)
    expect(evidenceFromHash(filtered)).toEqual(SELECTION)
    expect(withEvidence(filtered, undefined)).toBe('#/batch?filter=low')
    expect(withEvidence(LINK, undefined)).toBe('#/batch')
  })

  it('has nothing to select without a link to evidence', () => {
    expect(evidenceFromHash('#/batch')).toBeUndefined()
    expect(evidenceFromHash('#/batch?filter=low')).toBeUndefined()
  })

  it.each([
    ['no version', LINK.replace(`&version=${id(2)}`, '')],
    ['no source', LINK.replace(`source=${id(1)}&`, '')],
    ['no preview', LINK.replace(`&preview=${id(4)}`, '')],
    ['no page', LINK.replace('&page=3', '')],
    ['a source that is no ID', LINK.replace(id(1), 'one')],
    ['a version that is no ID', LINK.replace(id(2), 'two')],
    ['a preview that is no ID', LINK.replace(id(4), 'four')],
    ['page 0', LINK.replace('page=3', 'page=0')],
    ['two pages', `${LINK}&page=4`],
  ])('marks a link with %s as broken rather than guess', (_name, link) => {
    expect(evidenceFromHash(link)).toBeNull()
  })

  it('keeps a pinned link, broken or not, through a change of view', () => {
    expect(retainEvidenceQuery('#/lots?filter=low', `${LINK}&other=1`)).toBe(
      `#/lots?filter=low&${LINK.split('?')[1]}`,
    )
    expect(retainEvidenceQuery('#/lots', '#/batch?page=0')).toBe('#/lots?page=0')
    expect(retainEvidenceQuery('#/lots', '#/batch')).toBe('#/lots')
  })
})
