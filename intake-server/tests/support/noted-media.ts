import type { MediaSnapshotDto } from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  checked,
  nextCapture,
  testId,
  TEST_IDS,
} from '@invimport/contracts/testing'
import { imageSizes } from '@invimport/contracts/media'
import { MEDIA_TOOLCHAIN } from '@invimport/media-decoder/protocol'
import { DECODER_BUILD } from '#/media/media.service.ts'
import { BATCH_MEDIA_SCOPE, scopeMediaInputs } from '#/media/inputs.service.ts'

const LOT_ADDED_AT = '2026-11-02T01:00:00.000Z'
const INSTRUCTED_AT = '2026-11-02T02:00:00.000Z'
const NOTED_AT = '2026-11-02T03:00:00.000Z'

/** The one instruction the batch holds; its group's media note is this same row. */
export const NOTED_INSTRUCTION = {
  id: testId('4', 1),
  groupId: testId('4', 2),
  text: 'All from one reel.',
}
export const NOTED_LOT_NOTE = testId('4', 6)
export const NOTED_EVIDENCE = testId('5', 2)
export const NOTED_EVIDENCE_NOTE = testId('4', 3)

type Evidence = MediaSnapshotDto['evidence'][number]

/** Evidence holding one uploaded and decoded single-page photo. */
export function decodedPhoto(n: number, placed: Partial<Evidence> = {}): Evidence {
  return {
    id: testId('5', n),
    label: `Photo ${n}`,
    group_id: null,
    linked_subject_ids: [],
    versions: [
      {
        id: testId('6', n),
        evidence_id: testId('5', n),
        kind: 'original',
        digest: String(n).repeat(64),
        byte_size: '2048',
        media_type: 'image/png',
        state: 'ready',
        decoder_build: `${DECODER_BUILD};${MEDIA_TOOLCHAIN};sha256:${'0'.repeat(64)}`,
        recipe: null,
        pages: [
          {
            page: 1,
            width: 640,
            height: 480,
            preview_id: testId('7', n),
            sizes: imageSizes(640, 480),
          },
        ],
      },
    ],
    ...placed,
  }
}

/** `count` decoded photos linked to the subject, each with its own IDs. */
export function linkedPhotos(count: number, subjectId: string): Evidence[] {
  return Array.from({ length: count }, (_, index) => {
    const id = testId('5', index + 1)
    const photo = decodedPhoto(1, { id, linked_subject_ids: [subjectId] })
    return {
      ...photo,
      versions: photo.versions.map((version) => ({
        ...version,
        id: testId('6', index + 1),
        evidence_id: id,
        pages: version.pages.map((page) => ({ ...page, preview_id: testId('7', index + 1) })),
      })),
    }
  })
}

/**
 * The photos with a note of `length` characters on each. Each upload, link and note raises the
 * media revision, so the notes' versions follow the first two.
 */
export function withPhotoNotes(
  photos: readonly Evidence[],
  length: number,
  character = 'n',
): Evidence[] {
  return photos.map((photo, index) => ({
    ...photo,
    note: {
      id: testId('4', 100 + index),
      version: String(1 + 2 * photos.length + index + 1),
      text: character.repeat(length),
      actor_id: TEST_IDS.actor,
      created_at: NOTED_AT,
    },
  }))
}

/**
 * An operator's batch with one noted lot and three photos, two of them in groups. The steps, in
 * order, with the counters each raises:
 * - Capture creates the batch and adds the lot (Capture revision 2).
 * - Media takes three uploads, two groups and two moves (media revision 1 to 8), each with an
 *   event, and each photo's decode adds another (`media_prepared` in `media/worker.service.ts`).
 * - The first group's instruction is a Capture edit, so its version is Capture revision 3
 *   (`recordInstruction` in `capture/operator-commands.service.ts`).
 * - Two photo notes, the second blank, are media edits, so their versions are media revisions 9
 *   and 10 (`retainEvidenceNote` in `media/context.service.ts`).
 */
export function notedMedia() {
  const created = captureSnapshot({ notes: [captureNote({ text: 'Two bags from one order.' })] })
  const withLot = nextCapture(created, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: LOT_ADDED_AT,
    lots: [captureLot({ formed_at: LOT_ADDED_AT })],
    notes: [
      ...read.notes,
      captureNote({
        id: NOTED_LOT_NOTE,
        subject_id: TEST_IDS.lot,
        text: 'Counted 17 by hand.',
        created_at: LOT_ADDED_AT,
      }),
    ],
  }))
  const withPhotos = nextCapture(withLot, { events: 10 })
  const instructed = nextCapture(withPhotos, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: INSTRUCTED_AT,
  }))
  const capture = nextCapture(instructed, { events: 2 })

  const photoNote = (id: string, version: string, text: string) => ({
    id,
    version,
    text,
    actor_id: capture.actor_id,
    created_at: NOTED_AT,
  })

  const quietGroup = testId('4', 4)
  const media = checked('MediaSnapshot', {
    batch_id: capture.id,
    revision: '10',
    evidence: [
      decodedPhoto(1, { group_id: NOTED_INSTRUCTION.groupId }),
      decodedPhoto(2, { note: photoNote(NOTED_EVIDENCE_NOTE, '9', 'Blurred label.') }),
      decodedPhoto(3, { group_id: quietGroup, note: photoNote(testId('4', 5), '10', '  ') }),
    ],
    attachments: [],
    groups: [
      {
        id: NOTED_INSTRUCTION.groupId,
        label: 'Bag 1',
        note: {
          id: NOTED_INSTRUCTION.id,
          version: instructed.revision,
          text: NOTED_INSTRUCTION.text,
          actor_id: capture.actor_id,
          created_at: INSTRUCTED_AT,
        },
      },
      { id: quietGroup, label: 'Bag 2' },
    ],
    derivations: [],
  } satisfies MediaSnapshotDto)

  const inputs = scopeMediaInputs(media, BATCH_MEDIA_SCOPE)
  return {
    capture,
    media,
    descriptor: {
      manifest: inputs.bytes.toString('utf8'),
      sha256: inputs.digest.toString('hex'),
    },
  }
}
