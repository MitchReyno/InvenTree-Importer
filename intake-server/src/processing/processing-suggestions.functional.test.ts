import { useSystemClock } from '#test/support/clocks.ts'
import { assert, afterAll, beforeAll, test, describe, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, MediaReceiptDto } from '@invimport/contracts'
import { installHostDecoder } from '#test/support/host-decoder.ts'
import { formedBatch, photoWithNote, type Fixture } from '#test/support/lot-pipeline.ts'
import { processingMediaFixture } from '#test/support/processing-media.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { transaction } from '#/db/database.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'

useSystemClock()

describe('processing-suggestions', () => {
  let hostDecoder: Awaited<ReturnType<typeof installHostDecoder>>

  beforeAll(async () => {
    hostDecoder = await installHostDecoder()
  })

  afterAll(async () => {
    await hostDecoder.restore()
  })

  const LED = 'led 0603 red'
  const TIMEOUT = { timeout: 120_000 }

  /**
   * A batch whose Examine lead read two photos of one reel: the fixture's own, and one uploaded
   * and decoded through the real decoder. Its note scripts what the synthetic lead finds.
   */
  async function estimatedBatch(t: TestContext) {
    let decoded: MediaReceiptDto | undefined
    const batch = await formedBatch(t, {
      stageInputs: true,
      beforeExamine: async (fixture, batchId) => {
        const allocated = await processingMediaFixture(fixture, batchId)
        testCleanup(t).after(() => allocated.dispose())
        decoded = await uploadWithNote(
          fixture,
          allocated,
          batchId,
          'Reel label',
          'LED 0603 red ×500',
        )
        await allocated.decodeNext(hostDecoder.image)
      },
    })
    assert.ok(decoded)
    return { ...batch, decoded }
  }

  async function uploadWithNote(
    fixture: Fixture,
    media: Awaited<ReturnType<typeof processingMediaFixture>>,
    batchId: string,
    label: string,
    note: string,
  ) {
    const lots = ((await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto).lots
    const receipt = await media.upload(lots[0].id, label)
    await media.edit({
      kind: 'link',
      evidence_id: receipt.evidence_id,
      subject_id: lots[0].id,
      linked: false,
    })
    await fixture.db.pool.query(
      'INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id) VALUES($1,$2,$3,1,$4,$5)',
      [randomUUID(), batchId, receipt.evidence_id, note, fixture.identity.actor],
    )
    return receipt
  }

  async function setQuantity(batch: Awaited<ReturnType<typeof estimatedBatch>>, value: string) {
    const lot = await batch.lot(LED)
    const edited = await batch.fixture.http(`/batches/${batch.batchId}/edits`, {
      expected_revision: (await batch.read()).revision,
      change: { kind: 'lot', id: lot.id, quantity: { mode: 'set', value } },
    })
    assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
  }

  /** A third photo of the reel, with a different count on its label, examined by the lead. */
  async function examineLaterPhoto(batch: Awaited<ReturnType<typeof estimatedBatch>>) {
    const { fixture, batchId } = batch
    const later = await photoWithNote(fixture, batchId, 'Reel again', 'LED 0603 red ×800')
    const notified = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
    assert.deepEqual(notified.notified, [later.version])
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, batch.leadJob))
    const turn = await runSessionTurn(batch.deps, batch.leadAttempt, new AbortController().signal)
    assert.strictEqual(turn, 'finished')
  }

  test(
    'Examine’s estimate from a decoded photo reaches the lot as an estimate, and is the quantity only once the operator sets it',
    TIMEOUT,
    async (t) => {
      const batch = await estimatedBatch(t)

      const suggested = await batch.lot(LED)
      // The same reel in two photos is one count of 500.
      assert.deepEqual(
        [suggested.estimated_quantity, suggested.quantity_basis],
        ['500', 'label · same item in 2 photos'],
      )
      assert.deepEqual(suggested.quantity, { mode: 'inherit' })
      const observed = (await batch.read()).evidence_observations!.filter(
        (observation) => observation.evidence_version_id === batch.decoded.version.id,
      )
      assert.ok(
        observed.some((observation) =>
          suggested.evidence_observation_ids?.includes(observation.id),
        ),
        'the estimate rests on the decoded photo',
      )

      await examineLaterPhoto(batch)
      // With no count from the operator, the later photo joins the lot and it stays an estimate.
      const grown = await batch.lot(LED)
      assert.strictEqual(grown.evidence_observation_ids?.length, 3)
      assert.deepEqual(grown.quantity, { mode: 'inherit' })

      await setQuantity(batch, '500')

      const accepted = await batch.lot(LED)
      assert.deepEqual(accepted.quantity, { mode: 'set', value: '500' })
      assert.strictEqual(accepted.estimated_quantity, '500')
    },
  )

  test(
    'the lead leaves a lot the operator counted as it is, when it examines a later photo',
    TIMEOUT,
    async (t) => {
      const batch = await estimatedBatch(t)
      await setQuantity(batch, '37')

      await examineLaterPhoto(batch)

      const counted = await batch.lot(LED)
      assert.strictEqual(counted.evidence_observation_ids?.length, 2)
      assert.deepEqual(counted.quantity, { mode: 'set', value: '37' })
      assert.strictEqual(counted.estimated_quantity, '500')
    },
  )
})
