import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  attemptDispatch,
  chooseEffect,
  guardHolder,
  readRun,
  requestCancel,
  sentSince,
  startRun,
  writer,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import { snapshot } from '#test/support/stage-preparation.ts'

useSystemClock()

const UPGRADED = 'server_version_unsupported'
const WAITING = { kind: 'waiting', reason: UPGRADED } as const

/** Why the lot can't be prepared: the whole request is refused while a round holds the source. */
async function whyNotPrepared({ fixture, batchId, a }: Awaited<ReturnType<typeof releasedBatch>>) {
  const { revision } = await snapshot(fixture, batchId)
  const scope = { expected_batch_revision: revision, selected_lot_ids: [a] }
  const { value } = await fixture.http(`/batches/${batchId}/preparations`, scope)
  return (value.code ?? value.issues?.[0]?.code) as string
}

// What a round claims while InvenTree runs a version it wasn't tested on.
describe('a round held by the check of the server’s version', () => {
  test('keeps its lot while it waits and once stopped, and is then resumed, not prepared again', async (t) => {
    const batch = await releasedBatch(t)
    const { a, apply, approved, fixture, prepared, refused } = batch
    const lot = async (runId: string) =>
      (await readRun(fixture, runId)).supported_effects!.find(
        ({ kind }) => kind === 'create_stock',
      )!
    const taken = async (code: string) => {
      assert.strictEqual(await whyNotPrepared(batch), code)
      assert.strictEqual(
        await refused({ kind: 'lot_exclusion', lot_id: a, reason: 'Not now' }),
        'lot_already_approved',
      )
    }
    const runId = await approved(await prepared())
    const start = await startRun(fixture, runId)
    assert.deepEqual(await attemptDispatch(fixture, start, writer(UPGRADED)), WAITING)
    await taken('source_history_unsettled')

    await requestCancel(fixture, runId)
    assert.strictEqual((await attemptDispatch(fixture, start, writer(UPGRADED))).kind, 'decided')
    assert.strictEqual(await guardHolder(fixture, runId), 0)
    await taken('original_contribution_already_approved')
    const stopped = await lot(runId)
    assert.notProperty(stopped, 'may_prepare_again')
    assert.strictEqual(stopped.recovery_action, 'resume_effect')

    const resumed = await chooseEffect(fixture, runId, stopped)
    assert.deepEqual(await attemptDispatch(fixture, resumed, writer(UPGRADED)), WAITING)
    assert.deepEqual(await sentSince(fixture, start), [])
    const { recoveryIds } = resumed.payload as { recoveryIds: string[] }
    await apply(runId, { recoveryIds })
    assert.strictEqual((await lot(runId)).certainty, 'confirmed')
  })

  test('holds a lot it had released only until its own wait is stopped', async (t) => {
    const batch = await releasedBatch(t)
    const { accepted, approve, approved, fixture, prepared, price, round } = batch
    await accepted(batch.valueChange(PART_144.tolerance, '1%'))
    await price(REFUSED_PRICE)
    const { runId } = await round()
    await price(TAKEN_PRICE)
    const early = await prepared()
    const made = (await readRun(fixture, runId)).supported_effects!.find(
      ({ kind }) => kind === 'parameter_change',
    )!
    const check: StartedDispatch = await chooseEffect(fixture, runId, made)
    assert.deepEqual(await attemptDispatch(fixture, check, writer(UPGRADED)), WAITING)

    assert.strictEqual(await whyNotPrepared(batch), 'source_history_unsettled')
    assert.strictEqual((await approve(early)).status, 409)

    await requestCancel(fixture, runId)
    assert.strictEqual((await attemptDispatch(fixture, check, writer(UPGRADED))).kind, 'decided')
    await approved(await prepared())
  })
})
