import { assert, describe, test } from 'vitest'
import type { MediaSnapshotDto, SessionBriefDto } from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  checked,
  nextCapture,
  TEST_IDS,
  testId,
} from '@invimport/contracts/testing'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { BATCH_MEDIA_SCOPE, scopeMediaInputs } from '#/media/inputs.service.ts'
import { sha256 } from '#/db/authority.ts'
import { sealed } from '#/processing/model.ts'
import {
  decodeSessionInput,
  sessionLeadInputManifest,
  stageInputManifest,
} from '#/processing/session-input.ts'
import {
  decodedPhoto,
  linkedPhotos,
  NOTED_EVIDENCE_NOTE,
  NOTED_INSTRUCTION,
  NOTED_LOT_NOTE,
  notedMedia,
  withPhotoNotes,
} from '#test/support/noted-media.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

describe('session lead input manifest', () => {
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

  function batchMedia(batchId: string) {
    const manifest = canonicalMedia({
      version: 'media-inputs/3',
      context: { groups: [], evidenceNotes: [] },
      batchId,
      subjectIds: [],
      evidence: [],
      attachments: [],
      versions: [],
    })
    return { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }
  }

  test("a synthetic lead's /6 input seals both web settings off and no subject", () => {
    const capture = manualInputFixture()

    const manifest = sessionLeadInputManifest(capture, batchMedia(capture.id), SYNTHETIC)

    assert.strictEqual(manifest.schema_version, 'bench-intake-input/6')
    assert.strictEqual(manifest.stage, 'examine')
    assert.strictEqual(manifest.subject_id, null)
    assert.strictEqual(manifest.agent, null)
    assert.deepEqual(manifest.web, WEB_OFF)
    const input = sealed(manifest)
    assert.deepEqual<unknown>(decodeSessionInput(input.bytes, input.digest), manifest)
  })

  test("a synthetic lead's /7 input seals both web settings off and no Match state", () => {
    const capture = manualInputFixture()
    const base = sessionLeadInputManifest(capture, batchMedia(capture.id), SYNTHETIC)
    const brief = emptyBrief('examine', null, capture.revision)

    const manifest = stageInputManifest(base, digest('9'), brief, undefined)

    assert.strictEqual(manifest.schema_version, 'bench-intake-input/7')
    assert.deepEqual(manifest.web, WEB_OFF)
    assert.strictEqual('match' in manifest, false)
    const input = sealed(manifest)
    assert.deepEqual<unknown>(decodeSessionInput(input.bytes, input.digest), manifest)
  })

  test('notes on groups and evidence join the capture notes, without a blank photo note', () => {
    const { capture, descriptor } = notedMedia()

    const manifest = sessionLeadInputManifest(capture, descriptor, SYNTHETIC)

    assert.deepEqual(
      manifest.notes.map(({ id, subject_id, text }) => [id, subject_id, text]),
      [
        [capture.notes[0].id, null, 'Two bags from one order.'],
        [NOTED_LOT_NOTE, capture.lots[0].id, 'Counted 17 by hand.'],
        [NOTED_INSTRUCTION.id, null, NOTED_INSTRUCTION.text],
        [NOTED_EVIDENCE_NOTE, null, 'Blurred label.'],
      ],
    )
  })

  test('a batch whose photo notes alone pass the input limit is refused for its size', () => {
    const lot = captureLot()
    const added = captureSnapshot({
      revision: '2',
      lots: [lot],
      notes: [captureNote(), captureNote({ id: testId('4', 1), subject_id: lot.id })],
      cursor: { stream_id: TEST_IDS.stream, sequence: '2' },
    })
    // An event each for a photo's upload, preparation, link and note; all but the preparation
    // raise the media revision.
    const capture = nextCapture(added, { events: 29 * 4 })
    const notedWith = (length: number, character: string) => {
      const media = checked('MediaSnapshot', {
        batch_id: capture.id,
        revision: String(1 + 29 * 3),
        evidence: withPhotoNotes(linkedPhotos(29, lot.id), length, character),
        groups: [],
        attachments: [],
        derivations: [],
      } satisfies MediaSnapshotDto)
      const inputs = scopeMediaInputs(media, BATCH_MEDIA_SCOPE)
      const descriptor = {
        manifest: inputs.bytes.toString(),
        sha256: inputs.digest.toString('hex'),
      }
      return () => sessionLeadInputManifest(capture, descriptor, SYNTHETIC)
    }

    assert.throws(notedWith(8000, 'n'), /^processing_input_capacity$/)
    // As many bytes in half the characters.
    assert.throws(notedWith(4000, 'é'), /^processing_input_capacity$/)
  })

  test('the thousandth note fits and one more is refused for its size', () => {
    const created = captureSnapshot({ notes: [captureNote({ text: 'a' })] })
    // One `note` edit each, raising the batch and publishing an event, as saving automatic tags
    // does; a photo's upload, preparation and note publish one each.
    const noted = (total: number, { photos = 0, autoTags = false } = {}) => {
      const batch = total - 1 + Number(autoTags)
      return nextCapture(created, { events: batch + 3 * photos, batch }, (read) => ({
        ...read,
        ...(autoTags
          ? {
              settings_intent: {
                value: {
                  supplier: { absent: false, selection: { mode: 'unset' } },
                  order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
                  shared_tags: { manual: [], auto: true },
                },
                default_location_draft: null,
                version: String(total + 1),
                actor_id: TEST_IDS.actor,
                created_at: read.updated_at,
              },
            }
          : {}),
        notes: [
          ...read.notes,
          ...Array.from({ length: total - 1 }, (_, index) =>
            captureNote({ id: testId('4', index + 1), text: 'a' }),
          ),
        ],
      }))
    }
    const seal = (capture: ReturnType<typeof noted>, photos: MediaSnapshotDto['evidence'] = []) => {
      const media = checked('MediaSnapshot', {
        batch_id: capture.id,
        // A photo's upload and note each raise it.
        revision: String(1 + 2 * photos.length),
        evidence: photos,
        groups: [],
        attachments: [],
        derivations: [],
      } satisfies MediaSnapshotDto)
      const inputs = scopeMediaInputs(media, BATCH_MEDIA_SCOPE)
      const descriptor = {
        manifest: inputs.bytes.toString(),
        sha256: inputs.digest.toString('hex'),
      }
      return sessionLeadInputManifest(capture, descriptor, SYNTHETIC)
    }
    const [photo] = withPhotoNotes([decodedPhoto(1)], 1)

    assert.lengthOf(seal(noted(1000)).notes, 1000)
    assert.throws(() => seal(noted(1001)), /^processing_input_capacity$/)
    // A photo's note counts too, and so does the one asking for automatic tags.
    assert.lengthOf(seal(noted(999, { photos: 1 }), [photo]).notes, 1000)
    assert.throws(() => seal(noted(1000, { photos: 1 }), [photo]), /^processing_input_capacity$/)
    assert.lengthOf(seal(noted(999, { autoTags: true })).notes, 1000)
    assert.throws(() => seal(noted(1000, { autoTags: true })), /^processing_input_capacity$/)
  })

  test('media scoped to a lot is refused before anything is sealed', () => {
    const capture = manualInputFixture()
    const manifest = canonicalMedia({
      version: 'media-inputs/3',
      context: { groups: [], evidenceNotes: [] },
      batchId: capture.id,
      subjectIds: [capture.lots[0].id],
      evidence: [],
      attachments: [],
      versions: [],
    })
    const scoped = { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }

    assert.throws(
      () => sessionLeadInputManifest(capture, scoped, SYNTHETIC),
      /^processing_media_binding_invalid$/,
    )
  })
})
