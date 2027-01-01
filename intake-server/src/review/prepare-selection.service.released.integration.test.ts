import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'

import { snapshotOf } from '#test/support/batch-routes.ts'

useSystemClock()

const { tolerance, power, supplier } = PART_144
const CLAIMED = 'original_contribution_already_approved'

describe('preparing again what a settled round never made', () => {
  test('a refused lot is corrected, prepared and added in the next round', async (t) => {
    const { price, round, made, review } = await releasedBatch(t)
    await price(REFUSED_PRICE)
    const held = await made()

    const first = await round()
    assert.strictEqual(first.result.state, 'settled_incomplete')
    assert.isTrue(first.states.find((state) => state.kind === 'create_stock')!.rejected)

    await price(TAKEN_PRICE)
    const second = await round()
    assert.strictEqual(second.result.state, 'settled_complete', JSON.stringify(second.result))
    assert.strictEqual(await made(), held + 1)
    assert.strictEqual((await review()).value.code, CLAIMED)
  })

  test('a refused note on stock that was made can’t be prepared again', async (t) => {
    const { fixture, accepted, round, made, review, a } = await releasedBatch(t)
    const notes = { mode: 'set', value: 'Bent lead' }
    await accepted({ kind: 'lot', id: a, stock: { notes, base: { notes: { mode: 'inherit' } } } })
    const held = await made()

    await fixture.fake.fault('reject_stock_note')
    const { runId } = await round()
    await fixture.fake.fault('')

    assert.strictEqual(await made(), held + 1)
    const { value } = await fixture.http(`/runs/${runId}`)
    const effects = (value as ManualRunDto).supported_effects!
    const note = effects.find((effect) => effect.kind === 'stock_note')!
    assert.deepEqual([note.certainty, note.refused_fields], ['none', ['content']])
    assert.notProperty(note, 'may_prepare_again')
    assert.strictEqual((await review()).value.code, CLAIMED)
  })

  test('a lot released twice is claimed by its last round only', async (t) => {
    const { fixture, price, round, made, a } = await releasedBatch(t)
    await price(REFUSED_PRICE)
    const held = await made()
    const [one, two] = [await round(), await round()]
    await price(TAKEN_PRICE)
    const three = await round()

    assert.strictEqual(await made(), held + 1)
    const { rows } = await fixture.db.pool.query<{ run_id: string; replaces_run_id: string }>(
      'SELECT run_id, replaces_run_id FROM executor_operation WHERE operation_key = $1',
      [a],
    )
    assert.sameDeepMembers(rows, [
      { run_id: one.runId, replaces_run_id: null },
      { run_id: two.runId, replaces_run_id: one.runId },
      { run_id: three.runId, replaces_run_id: two.runId },
    ])
  })

  test('two preparations of a released lot: the first approved claims it', async (t) => {
    const { fixture, batchId, price, round, prepared, approve, approved, a } =
      await releasedBatch(t)
    await price(REFUSED_PRICE)
    await round()
    await price(TAKEN_PRICE)
    const one = await prepared()
    const { revision } = await snapshotOf(fixture, batchId)
    const again = await fixture.http(`/batches/${batchId}/preparations`, {
      expected_batch_revision: revision,
      selected_lot_ids: [a],
    })
    assert.strictEqual(again.value.status, 'prepared', JSON.stringify(again.value))

    await approved(one)
    const refused = await approve(again.value.preparation)

    assert.strictEqual(refused.status, 409)
    assert.strictEqual(refused.value.code, 'source_history_unsettled')
  })

  test('what the refused round changed on the Part counts as done, until it is undone', async (t) => {
    const batch = await releasedBatch(t)
    const { fake, accepted, valueChange, companyPart, company, price, round, planned } = batch
    const mouser = await company(supplier)
    const added = companyPart('supplier', { company: mouser, number: 'SKU-1' })
    await accepted(valueChange(tolerance, '1%'))
    await accepted(added)
    await price(REFUSED_PRICE)
    const first = await round()
    assert.deepEqual(
      first.states
        .filter(({ kind }) => kind === 'parameter_change' || kind === 'add_supplier_part')
        .map(({ certainty }) => certainty),
      ['confirmed', 'confirmed'],
    )

    await price(TAKEN_PRICE)
    const left = await planned()
    assert.notIncludeMembers(left, ['parameter_change'])
    assert.notIncludeMembers(left, ['add_supplier_part'])

    // Someone puts the old value back and takes the supplier part out.
    await batch.setValue(tolerance, '5%')
    const sku = first.states.find(({ kind }) => kind === 'add_supplier_part')!
    await fake.deleteOwnRecord('supplier', sku.remotePks[0]!)
    const undone = await batch.issues()
    assert.deepEqual(
      undone.map(({ code }) => code),
      ['made_change_undone', 'made_change_undone'],
    )
    assert.include(undone[0]!.message, 'Round 1')
    assert.include(undone[1]!.message, 'SKU-1')

    await accepted(valueChange(tolerance, '1%', { base: '1%' }))
    await accepted({ ...added, base: added.choice })
    assert.includeMembers(await planned(), ['parameter_change', 'add_supplier_part'])

    // Another value is confirmed over like any other.
    await batch.setValue(tolerance, '2%')
    assert.deepEqual(await batch.codes(), ['existing_value_changed'])
    await batch.setValue(tolerance, '5%')

    const second = await round()
    assert.strictEqual(second.result.state, 'settled_complete', JSON.stringify(second.result))
    assert.lengthOf(await fake.items(), 1)
  })

  test('a value the refused round filled counts as done, and one emptied since doesn’t', async (t) => {
    const batch = await releasedBatch(t, { option: 'fill_gaps_1' })
    const { fake, accepted, valueChange, price, round, planned } = batch
    const fill = {
      ...valueChange({ pk: 1, template: power, data: 'x' }, '0.1 W'),
      expected: undefined,
    }
    const match = async () => {
      const lots = { lot_ids: [batch.a] }
      const path = `/batches/${batch.batchId}/match/checks`
      assert.strictEqual((await batch.fixture.http(path, lots)).status, 202)
      await batch.decide(batch.a)
    }
    await accepted(fill)
    await price(REFUSED_PRICE)
    const first = await round()
    const filled = first.states.find(({ kind }) => kind === 'parameter_fill')!
    assert.strictEqual(filled.certainty, 'confirmed')

    await price(TAKEN_PRICE)
    assert.notInclude(await planned(), 'parameter_fill')

    await fake.changeOwnRecord('parameter', filled.remotePks[0]!)
    assert.deepEqual(await batch.codes(), ['parameter_fill_no_longer_missing'])

    // Match's search sees it filled, so only another offers it again.
    await match()
    await fake.deleteOwnRecord('parameter', filled.remotePks[0]!)
    assert.deepEqual(await batch.codes(), ['made_change_undone'])
    assert.include((await batch.issues())[0]!.message, 'check Match again')

    // The same value again, with nothing cleared, as Records sends it.
    const again = { ...fill, base: '0.1 W' }
    assert.strictEqual(await batch.refused(again), 'fill_template_not_missing')
    await match()
    await accepted(again)
    assert.include(await planned(), 'parameter_fill')
  })
})
