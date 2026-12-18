import { assert, describe, test } from 'vitest'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/db/authority.ts'
import { processingSubjectScope, sealed } from '#/processing/model.ts'
import { decodeSessionInput, sessionLotInputManifest } from '#/processing/session-input.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

describe('session lot input manifest', () => {
  function media(batchId: string, subjectIds: readonly string[]) {
    const manifest = canonicalMedia({
      version: 'media-inputs/1',
      batchId,
      subjectIds,
      evidence: [],
      attachments: [],
      versions: [],
    })
    return { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }
  }

  test("a lot's manifest seals its capture fields, stage and profile, and reads back as a session input", () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const scoped = media(capture.id, processingSubjectScope(capture, subjectId))

    const manifest = sessionLotInputManifest(capture, subjectId, 'images', scoped, {
      id: 'synthetic-session/1',
    })

    assert.strictEqual(manifest.schema_version, 'bench-intake-input/6')
    assert.strictEqual(manifest.batch_id, capture.id)
    assert.strictEqual(manifest.capture_revision, '12')
    assert.strictEqual(manifest.stage, 'images')
    assert.strictEqual(manifest.subject_id, subjectId)
    assert.deepEqual(
      manifest.notes.map((note) => note.text),
      ['Human counted 17.000001 units.'],
    )
    assert.strictEqual(manifest.profile_id, 'synthetic-session/1')
    assert.strictEqual(
      manifest.instruction_sha256,
      sessionProfiles['synthetic-session/1'].instructionDigest,
    )
    assert.strictEqual(manifest.agent, null)
    const input = sealed(manifest)
    assert.deepEqual<unknown>(decodeSessionInput(input.bytes, input.digest), manifest)
  })

  test('media scoped to another batch is refused before anything is sealed', () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const elsewhere = media(
      '6d0f9d0e-3f0b-4c57-9d53-2b1f1f0e6a11',
      processingSubjectScope(capture, subjectId),
    )

    assert.throws(
      () =>
        sessionLotInputManifest(capture, subjectId, 'research', elsewhere, {
          id: 'synthetic-session/1',
        }),
      /^processing_media_binding_invalid$/,
    )
  })
})
