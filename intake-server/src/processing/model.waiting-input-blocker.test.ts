import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, MediaSnapshotDto } from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  nextCapture,
  TEST_IDS,
  testId,
} from '@invimport/contracts/testing'
import { scopeMediaInputs } from '#/media/inputs.service.ts'
import { decodedPhoto, linkedPhotos, withPhotoNotes } from '#test/support/noted-media.ts'
import {
  processingSubjectScope,
  sessionCaptureFields,
  waitingInputBlocker,
} from '#/processing/model.ts'

useSystemClock()

describe('waiting input blocker', () => {
  const PART = testId('3', 1)

  /** One lot linked to a Part, with the notes Capture writes for the batch and the lot, and no media. */
  function linkedLot(lotNote = '17 pcs') {
    const lot = captureLot({ part_subject_id: PART })
    const snapshot = captureSnapshot({
      revision: '3',
      parts: [{ id: PART, label: 'Shared', revision: '1', choice: { mode: 'unset' } }],
      lots: [lot],
      notes: [
        captureNote(),
        captureNote({ id: testId('3', 2), subject_id: lot.id, text: lotNote }),
      ],
      cursor: { stream_id: TEST_IDS.stream, sequence: '3' },
    })
    return { snapshot, lotId: lot.id, media: mediaOf(snapshot, '1') }
  }

  /** The batch once a photo is uploaded, prepared and selected as the Part's attachment. */
  function attached(batch: CaptureSnapshotDto) {
    const photo = decodedPhoto(1)
    // An event each; the upload and the selection raise the media revision.
    const snapshot = nextCapture(batch, { events: 3 })
    const media = mediaOf(snapshot, '3', {
      evidence: [photo],
      attachments: [selected(photo.versions[0].id)],
    })
    return { snapshot, media }
  }

  function selected(versionId: string) {
    return {
      id: randomUUID(),
      subject_id: PART,
      mode: 'selected' as const,
      version_id: versionId,
      destination: 'part_attachment' as const,
    }
  }

  function mediaOf(
    snapshot: CaptureSnapshotDto,
    revision: string,
    held: Partial<Pick<MediaSnapshotDto, 'evidence' | 'attachments'>> = {},
  ) {
    const inputs = scopeMediaInputs(
      {
        batch_id: snapshot.id,
        revision,
        evidence: [],
        groups: [],
        attachments: [],
        derivations: [],
        ...held,
      },
      processingSubjectScope(snapshot, snapshot.lots[0].id),
    )
    return { manifest: inputs.bytes.toString(), sha256: inputs.digest.toString('hex') }
  }

  test('a lot sessions can take has none', () => {
    const { snapshot, lotId, media } = linkedLot()
    assert.strictEqual(waitingInputBlocker(snapshot, lotId, media), undefined)
  })

  test('a selected Part attachment and a lot with nothing to work from each name their blocker', () => {
    const { snapshot, lotId } = linkedLot()
    const held = attached(snapshot)
    assert.strictEqual(
      waitingInputBlocker(held.snapshot, lotId, held.media),
      'unsupported_processing_input',
    )
    // The lot's own attachment is one a session can take.
    const own = mediaOf(held.snapshot, '3', {
      evidence: [decodedPhoto(1)],
      attachments: [
        {
          ...selected(decodedPhoto(1).versions[0].id),
          subject_id: lotId,
          destination: 'lot_attachment',
        },
      ],
    })
    assert.strictEqual(waitingInputBlocker(held.snapshot, lotId, own), undefined)
    const bare = linkedLot('')
    assert.strictEqual(
      waitingInputBlocker(bare.snapshot, bare.lotId, bare.media),
      'retained_evidence_required',
    )
  })

  test('an input over its limits is left to sealing, unless an attachment holds the lot anyway', () => {
    const { snapshot, lotId, media } = linkedLot()
    const batchNotes = Array.from({ length: 1000 }, () => captureNote({ id: randomUUID() }))
    // One `note` edit each, raising the batch and publishing an event.
    const crowded = nextCapture(snapshot, { events: 1000, batch: 1000 }, (read) => ({
      ...read,
      notes: [...read.notes, ...batchNotes],
    }))
    assert.strictEqual(waitingInputBlocker(crowded, lotId, media), undefined)
    const held = attached(crowded)
    assert.strictEqual(
      waitingInputBlocker(held.snapshot, lotId, held.media),
      'unsupported_processing_input',
    )
  })

  test('media notes too long for a session input are left to sealing, which refuses them for their size', () => {
    const { snapshot: linked, lotId } = linkedLot()
    // An event each for a photo's upload, preparation, link and note.
    const snapshot = nextCapture(linked, { events: 29 * 4 })
    const photos = withPhotoNotes(linkedPhotos(29, lotId), 8000)
    const media = mediaOf(snapshot, '88', { evidence: photos })
    assert.strictEqual(waitingInputBlocker(snapshot, lotId, media), undefined)
    assert.throws(() => sessionCaptureFields(snapshot, lotId, media), /^processing_input_capacity$/)

    // The attachment is named first here too.
    const chosen = nextCapture(snapshot, { events: 1 })
    const held = mediaOf(chosen, '89', {
      evidence: photos,
      attachments: [selected(photos[0].versions[0].id)],
    })
    assert.strictEqual(waitingInputBlocker(chosen, lotId, held), 'unsupported_processing_input')
  })

  test('a broken descriptor is thrown', () => {
    const { snapshot, lotId, media } = linkedLot()
    assert.throws(() => waitingInputBlocker(snapshot, lotId, { ...media, sha256: '00'.repeat(32) }))
  })
})
