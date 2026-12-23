import { createHash } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import {
  requireReleasedView,
  TurnEvidenceReleases,
  type EvidenceRelease,
} from './evidence-release.ts'

describe('evidence-release', () => {
  const image = Buffer.from('an image')

  function fetchBody(id: number, structured: Record<string, unknown>) {
    return JSON.stringify({
      id,
      result: {
        content: [{ type: 'image', mimeType: 'image/png', data: image.toString('base64') }],
        structuredContent: {
          ok: true,
          pending_inbox: 0,
          source: {
            kind: 'media_version',
            evidence_id: '11111111-1111-4111-8111-111111111111',
            version_id: '22222222-2222-4222-8222-222222222222',
            sha256: '0'.repeat(64),
          },
          delivered: {
            page: 1,
            width: 1,
            height: 1,
            scale: 1,
            media_type: 'image/png',
            sha256: createHash('sha256').update(image).digest('hex'),
          },
          ...structured,
        },
      },
    })
  }

  function confirmed(releases: TurnEvidenceReleases, releaseId: unknown) {
    const granted: EvidenceRelease[] = []
    releases.confirm(releaseId, (release) => granted.push(release))
    return granted
  }

  test('a fetched image is released by the view its reply names, once', () => {
    const releases = new TurnEvidenceReleases()
    const { releaseId } = releases.prepare(3, fetchBody(3, { view_seq: '42' }), 'current')

    const granted = confirmed(releases, releaseId)
    assert.deepEqual(granted, [{ viewSeq: '42' }])
    requireReleasedView(granted[0]!)
    assert.strictEqual(granted[0]!.viewSeq, '42')
    // A repeated acknowledgement grants nothing more.
    assert.deepEqual(confirmed(releases, releaseId), [])
  })

  test('a release whose reply names no valid view is refused when granted', () => {
    const releases = new TurnEvidenceReleases()
    for (const structured of [{}, { view_seq: 'not-a-seq' }, { view_seq: 42 }]) {
      const { releaseId } = releases.prepare(4, fetchBody(4, structured), 'current')
      const [release] = confirmed(releases, releaseId)
      assert.deepEqual(release, {})
      assert.throws(() => requireReleasedView(release!), /unexpected_evidence_release/)
    }
  })

  test('a reply without an image prepares no release, and an unknown release is refused', () => {
    const releases = new TurnEvidenceReleases()
    const text = JSON.stringify({ id: 5, result: { content: [{ type: 'text', text: 'x' }] } })
    assert.deepEqual(releases.prepare(5, text, 'current'), {})
    assert.throws(() => confirmed(releases, 'unknown'), /unknown_evidence_release/)
  })

  test('only a reply labelled current is prepared for release', () => {
    const releases = new TurnEvidenceReleases()
    const body = fetchBody(6, { view_seq: '1' })
    for (const format of ['legacy', 'other', '', null]) {
      assert.throws(() => releases.prepare(6, body, format), /invalid_evidence_format/)
    }
    const prepared = releases.prepare(6, body, 'current')
    assert.strictEqual(prepared.evidenceFormat, 'current')
    assert.deepEqual(confirmed(releases, prepared.releaseId), [{ viewSeq: '1' }])
  })
})
