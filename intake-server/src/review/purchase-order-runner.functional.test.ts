import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  attemptDispatch,
  newestDispatch,
  readRun,
  startRun,
  writer,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { importRounds } from '#test/support/rounds.ts'

useSystemClock()

// Each attempt launches the writer as a child process, as the runner does.
describe('a purchase order from the runner’s own process', () => {
  test('a round that stops at its order’s note goes on once asked, and a second round completes the order', async (t) => {
    const batch = await orderedBatch(t)
    const { a, b, fixture, fake } = batch
    await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
    const { approved } = importRounds(fixture, batch)
    const write = async (dispatch: StartedDispatch) => {
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      return readRun(fixture, dispatch.runId)
    }

    await batch.accepted(await batch.ordered({}, { notes: { batch: null, order: 'Two bags' } }))
    await fake.fault('order_note_malformed')
    let run = await write(await startRun(fixture, await approved(await batch.prepared([a]))))
    await fake.fault('')
    assert.strictEqual(run.state, 'recovery_required')
    const note = run.supported_effects!.find(({ kind }) => kind === 'order_note')!
    assert.deepInclude(note, { certainty: 'unknown', recovery_action: 'verify_effect' })
    const recovered = await fixture.http(`/runs/${run.run_id}/recover`, {
      expected_run_revision: run.revision,
      assessment_keys: [note.operation_key],
    })
    assert.strictEqual(recovered.status, 200, JSON.stringify(recovered.value))
    run = await write(await newestDispatch(fixture, run.run_id))
    const found = run.supported_effects!.find(({ kind }) => kind === 'order_note')!
    assert.strictEqual(found.certainty, 'confirmed')
    // What comes after the note is sent only once it is asked for.
    for (let left = run.supported_effects!.length; left > 0; left -= 1) {
      const unsent = run.supported_effects!.find(
        ({ recovery_action: action }) => action === 'resume_effect',
      )
      if (!unsent) {
        break
      }
      const resumed = await fixture.http(`/runs/${run.run_id}/recover`, {
        expected_run_revision: run.revision,
        effect_keys: [unsent.operation_key],
      })
      assert.strictEqual(resumed.status, 200, JSON.stringify(resumed.value))
      run = await write(await newestDispatch(fixture, run.run_id))
    }
    assert.strictEqual(run.state, 'settled_complete')

    await batch.prepared([b])
    const last = await batch.finishing(true, [b])
    run = await write(await startRun(fixture, await approved(last)))
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))

    const [order, ...others] = await fake.orders()
    assert.isEmpty(others)
    assert.strictEqual(order!.status_text, 'Complete')
    assert.lengthOf(order!.lines as unknown[], 2)
    assert.lengthOf(await fake.items(), 2)
  })
})
