import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { scopeMediaInputs } from '#/media/inputs.service.ts'
import { decodedPhoto } from '#test/support/noted-media.ts'
import { processingSubjectScope, waitingInputBlocker } from '#/processing/model.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

useSystemClock()

describe('waiting input blocker', () => {
  const PART = randomUUID()

  /** One lot linked to a Part, and its media with the Part's attachment when one is selected. */
  function linkedLot(options: { attached: boolean }) {
    const base = manualInputFixture()
    const snapshot: CaptureSnapshotDto = {
      ...base,
      parts: [{ id: PART, label: 'Shared', revision: '1', choice: { mode: 'unset' } }],
      lots: base.lots.map((lot) => ({ ...lot, part_subject_id: PART })),
    }
    return { snapshot, lotId: base.lots[0].id, media: mediaOf(snapshot, options.attached) }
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
    const { snapshot, lotId, media } = linkedLot({ attached: false })
    const blank = snapshot.notes.map((note) => ({ ...note, text: '' }))
    assert.strictEqual(
      waitingInputBlocker({ ...snapshot, notes: blank }, lotId, media),
      'retained_evidence_required',
    )
  })

  test('an input over its limits is left to sealing, and a broken descriptor is thrown', () => {
    const { snapshot, lotId, media } = linkedLot({ attached: false })
    const notes = Array.from({ length: 1001 }, () => ({
      ...snapshot.notes[0],
      id: randomUUID(),
      subject_id: null,
    }))
    assert.strictEqual(waitingInputBlocker({ ...snapshot, notes }, lotId, media), undefined)
    assert.throws(() => waitingInputBlocker(snapshot, lotId, { ...media, sha256: '00'.repeat(32) }))
  })
})
