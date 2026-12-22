import { assert, describe, test } from 'vitest'
import type { SessionBriefDto } from '@invimport/contracts'
import type { MediaInputContextDto } from '@invimport/contracts/media'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/db/authority.ts'
import { sealed } from '#/processing/model.ts'
import {
  decodeSessionInput,
  sessionLeadInputManifest,
  stageInputManifest,
} from '#/processing/session-input.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

describe('session lead input manifest', () => {
  const WEB_OFF = { public_pages: false, prefer_datasheets: false }
  const SYNTHETIC = { id: 'synthetic-session/1', web: WEB_OFF } as const
  const digest = (character: string) => character.repeat(64)
  const fixedId = (character: string) => `${character.repeat(8)}-0000-4000-8000-000000000000`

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

  function batchMedia(
    batchId: string,
    context: MediaInputContextDto = { groups: [], evidenceNotes: [] },
  ) {
    const manifest = canonicalMedia({
      version: 'media-inputs/3',
      context,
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

  test('notes on groups and evidence join the capture notes, without the blank ones', () => {
    const capture = manualInputFixture()
    const note = (id: string, text: string) => ({
      id,
      version: '1',
      text,
      actor_id: capture.actor_id,
      created_at: '2026-11-01T00:00:00Z',
    })
    const groupNote = '00000000-0000-4000-8000-000000000001'
    const evidenceNote = '00000000-0000-4000-8000-000000000002'
    const media = batchMedia(capture.id, {
      groups: [
        { id: fixedId('a'), label: 'Bag 1', note: note(groupNote, 'All from one reel.') },
        { id: fixedId('b'), label: 'Bag 2', note: note(fixedId('c'), '  ') },
        { id: fixedId('d'), label: 'Bag 3' },
      ],
      evidenceNotes: [{ evidenceId: fixedId('e'), note: note(evidenceNote, 'Blurred label.') }],
    })

    const manifest = sessionLeadInputManifest(capture, media, SYNTHETIC)

    assert.deepEqual(
      manifest.notes.map(({ id, subject_id, text }) => [id, subject_id, text]),
      [
        [capture.notes[0].id, capture.lots[0].id, 'Human counted 17.000001 units.'],
        [groupNote, null, 'All from one reel.'],
        [evidenceNote, null, 'Blurred label.'],
      ],
    )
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
