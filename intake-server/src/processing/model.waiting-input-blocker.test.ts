import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  nextCapture,
  TEST_IDS,
  testId,
} from '@invimport/contracts/testing'
import { scopeMediaInputs } from '#/media/inputs.service.ts'
import { decodedPhoto } from '#test/support/noted-media.ts'
import { processingSubjectScope, waitingInputBlocker } from '#/processing/model.ts'

useSystemClock()

describe('waiting input blocker', () => {
  const PART = testId('3', 1)

  /** One lot linked to a Part, with the notes Capture writes for the batch and the lot. */
  function linkedLot(options: { attached: boolean; lotNote?: string }) {
    const lot = captureLot({ part_subject_id: PART })
    const snapshot = captureSnapshot({
      revision: '3',
      parts: [{ id: PART, label: 'Shared', revision: '1', choice: { mode: 'unset' } }],
      lots: [lot],
      notes: [
        captureNote(),
        captureNote({ id: testId('3', 2), subject_id: lot.id, text: options.lotNote ?? '17 pcs' }),
      ],
      cursor: { stream_id: TEST_IDS.stream, sequence: '3' },
    })
    return { snapshot, lotId: lot.id, media: mediaOf(snapshot, options.attached) }
  }

  function mediaOf(snapshot: CaptureSnapshotDto, attached: boolean) {
    const datasheet = decodedPhoto(1)
    const inputs = scopeMediaInputs(
      {
        batch_id: snapshot.id,
        revision: '2',
        evidence: [datasheet],
        groups: [],
        attachments: attached
          ? [
              {
                id: randomUUID(),
                subject_id: PART,
                mode: 'selected',
                version_id: datasheet.versions[0].id,
                destination: 'part_attachment',
              },
            ]
          : [],
        derivations: [],
      },
      processingSubjectScope(snapshot, snapshot.lots[0].id),
    )
    return { manifest: inputs.bytes.toString(), sha256: inputs.digest.toString('hex') }
  }

  test('a lot sessions can take has none', () => {
    const { snapshot, lotId, media } = linkedLot({ attached: false })
    assert.strictEqual(waitingInputBlocker(snapshot, lotId, media), undefined)
  })

  test('a selected Part attachment and a lot with nothing to work from each name their blocker', () => {
    const attached = linkedLot({ attached: true })
    assert.strictEqual(
      waitingInputBlocker(attached.snapshot, attached.lotId, attached.media),
      'unsupported_processing_input',
    )
    const bare = linkedLot({ attached: false, lotNote: '' })
    assert.strictEqual(
      waitingInputBlocker(bare.snapshot, bare.lotId, bare.media),
      'retained_evidence_required',
    )
  })

  test('an input over its limits is left to sealing, unless an attachment holds the lot anyway', () => {
    const { snapshot, lotId, media } = linkedLot({ attached: false })
    const batchNotes = Array.from({ length: 1000 }, () => captureNote({ id: randomUUID() }))
    // One `note` edit each, raising the batch and publishing an event.
    const crowded = nextCapture(snapshot, { events: 1000, batch: 1000 }, (read) => ({
      ...read,
      notes: [...read.notes, ...batchNotes],
    }))
    assert.strictEqual(waitingInputBlocker(crowded, lotId, media), undefined)
    assert.strictEqual(
      waitingInputBlocker(crowded, lotId, mediaOf(crowded, true)),
      'unsupported_processing_input',
    )
  })

  test('a broken descriptor is thrown', () => {
    const { snapshot, lotId, media } = linkedLot({ attached: false })
    assert.throws(() => waitingInputBlocker(snapshot, lotId, { ...media, sha256: '00'.repeat(32) }))
  })
})
