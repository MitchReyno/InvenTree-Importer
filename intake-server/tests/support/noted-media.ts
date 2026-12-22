import { type CaptureSnapshotDto, type MediaSnapshotDto } from '@invimport/contracts'
import { captureSnapshot, checked, testId, TEST_IDS } from '@invimport/contracts/testing'
import { BATCH_MEDIA_SCOPE, scopeMediaInputs } from '#/media/inputs.service.ts'

const REVISION = '11'
const EDITED_AT = '2026-11-02T01:00:00.000Z'

/** The one instruction the batch holds; its group's media note is this same row. */
export const NOTED_INSTRUCTION = {
  id: testId('4', 1),
  groupId: testId('4', 2),
  text: 'All from one reel.',
}
export const NOTED_EVIDENCE = testId('5', 2)
export const NOTED_EVIDENCE_NOTE = testId('4', 3)

/**
 * A batch with no lots, its three photos and their notes, after eleven revisions: creation, three
 * uploads, two groups (`group`), two moves into them (`move`), the first group's instruction
 * (`recordInstruction` in `capture/operator-commands.service.ts`) and two photo notes, the second
 * of them blank (`evidence_note` in `media/edit.service.ts`). Each raises the revision by one, and
 * a note's version is the revision that saved it.
 */
export function notedMedia() {
  const capture: CaptureSnapshotDto = captureSnapshot({
    revision: REVISION,
    cursor: { stream_id: TEST_IDS.stream, sequence: REVISION },
    notes: [
      {
        id: TEST_IDS.note,
        subject_id: null,
        text: 'Two bags from one order.',
        actor_id: TEST_IDS.actor,
        created_at: '2026-11-02T00:00:00.000Z',
        producer: 'human',
      },
    ],
  })

  const note = (id: string, version: string, text: string) => ({
    id,
    version,
    text,
    actor_id: capture.actor_id,
    created_at: EDITED_AT,
  })

  /** A decoded one-page photo. */
  const photo = (n: number, groupId: string | null): MediaSnapshotDto['evidence'][number] => ({
    id: testId('5', n),
    label: `Photo ${n}`,
    group_id: groupId,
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
        decoder_build: 'media-decoder/1',
        recipe: null,
        pages: [{ page: 1, width: 640, height: 480, preview_id: testId('7', n) }],
      },
    ],
  })

  const quietGroup = testId('4', 4)
  const media = checked('MediaSnapshot', {
    batch_id: capture.id,
    revision: REVISION,
    evidence: [
      photo(1, NOTED_INSTRUCTION.groupId),
      { ...photo(2, null), note: note(NOTED_EVIDENCE_NOTE, '10', 'Blurred label.') },
      { ...photo(3, quietGroup), note: note(testId('4', 5), REVISION, '  ') },
    ],
    attachments: [],
    groups: [
      {
        id: NOTED_INSTRUCTION.groupId,
        label: 'Bag 1',
        note: note(NOTED_INSTRUCTION.id, '9', NOTED_INSTRUCTION.text),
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
