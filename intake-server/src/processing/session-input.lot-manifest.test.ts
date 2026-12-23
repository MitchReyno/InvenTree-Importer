import { assert, describe, test } from 'vitest'
import type { SessionBriefDto } from '@invimport/contracts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/db/authority.ts'
import { processingSubjectScope, sealed } from '#/processing/model.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import {
  decodeSessionInput,
  sessionLotInputManifest,
  stageInputManifest,
} from '#/processing/session-input.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

describe('session lot input manifest', () => {
  const WEB_OFF = { public_pages: false, prefer_datasheets: false }
  const SYNTHETIC = { id: 'synthetic-session/1', web: WEB_OFF } as const
  const digest = (character: string) => character.repeat(64)

  /** A brief with no entries, sealed as the attempt writer seals one. */
  function emptyBrief(stage: 'examine' | 'research', lotId: string | null, revision: string) {
    const brief: SessionBriefDto = {
      schema_version: 'bench-intake-brief/1',
      stage,
      lot_id: lotId,
      revision,
      sections: [{ name: 'batch', count: 0 }],
      entries: [],
    }
    const pages = briefPages(brief)
    return sealBrief(brief, pages, pages.length)
  }

  function media(batchId: string, subjectIds: readonly string[]) {
    const manifest = canonicalMedia({
      version: 'media-inputs/3',
      context: { groups: [], evidenceNotes: [] },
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

    const manifest = sessionLotInputManifest(capture, subjectId, 'images', scoped, SYNTHETIC)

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
    assert.deepEqual(manifest.web, { public_pages: false, prefer_datasheets: false })
    const input = sealed(manifest)
    assert.deepEqual<unknown>(decodeSessionInput(input.bytes, input.digest), manifest)
  })

  test("a synthetic lot's /7 input seals both web settings off and the lot's Match state", () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const scoped = media(capture.id, processingSubjectScope(capture, subjectId))
    const base = sessionLotInputManifest(capture, subjectId, 'research', scoped, SYNTHETIC)
    const brief = emptyBrief('research', subjectId, capture.revision)

    const manifest = stageInputManifest(base, digest('9'), brief, sealedMatchFor(null, 'research'))

    assert.deepEqual(manifest.web, WEB_OFF)
    assert.deepEqual('match' in manifest && manifest.match, {
      outcome: null,
      mode: { stage: 'research', mode: 'full' },
    })
    const input = sealed(manifest)
    assert.deepEqual<unknown>(decodeSessionInput(input.bytes, input.digest), manifest)
    // A lot's `/7` input is refused without its Match state.
    assert.throws(
      () => stageInputManifest(base, digest('9'), brief, undefined),
      /^invalid_contract$/,
    )
  })

  test('media scoped to another batch is refused before anything is sealed', () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const elsewhere = media(
      '6d0f9d0e-3f0b-4c57-9d53-2b1f1f0e6a11',
      processingSubjectScope(capture, subjectId),
    )

    assert.throws(
      () => sessionLotInputManifest(capture, subjectId, 'research', elsewhere, SYNTHETIC),
      /^processing_media_binding_invalid$/,
    )
  })
})
