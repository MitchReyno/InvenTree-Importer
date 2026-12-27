import { assert, describe, test } from 'vitest'
import type {
  BatchAttentionDto,
  BatchRecordsDto,
  ManualRunDto,
  ManualWorkspaceDto,
  OperatorReviewDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import type { manualFixture } from '#test/support/manual.ts'
import { importRounds, REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'

useSystemClock()

const { tolerance, supplier } = PART_144

/** What the pages read of the batch's rounds. */
function pages(fixture: Awaited<ReturnType<typeof manualFixture>>, batchId: string, lotId: string) {
  const read = async <T>(path: string) => {
    const { status, value } = await fixture.http(path)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as T
  }
  return {
    lot: async () => {
      const { lots } = await read<OperatorReviewDto>(`/batches/${batchId}/operator-review`)
      return lots.find(({ lot_id }) => lot_id === lotId)!
    },
    part: async () => {
      const { records } = await read<BatchRecordsDto>(`/batches/${batchId}/records`)
      return records.find((item) => item.match_target)!
    },
    /** The rounds that ask for somebody, in the batch's attention and in the header. */
    needing: async () => {
      const { items, changes } = await read<BatchAttentionDto>(`/batches/${batchId}/attention`)
      const config = fixture.config as unknown as HeaderReadConfig
      const { work } = await headerWork(fixture.api.pool, config, batchId)
      return {
        failed: changes.failed,
        uncertain: changes.uncertain,
        listed: items.filter(({ group }) => group === 'result').map(({ route }) => route),
        header: work
          .filter(({ kind, state }) => kind === 'import' && state !== 'settled_complete')
          .map(({ id }) => id),
      }
    },
    blocking: async () => {
      const { lots } = await read<ManualWorkspaceDto>(`/batches/${batchId}/manual`)
      return lots.find(({ lot_id }) => lot_id === lotId)!.issues.map(({ code }) => code)
    },
    effects: async (runId: string) =>
      (await read<ManualRunDto>(`/runs/${runId}`)).supported_effects!,
  }
}

describe('round-outcomes.service', () => {
  test('each page says what a refused round did, and which round took it up', async (t) => {
    const batch = await releasedBatch(t)
    const { accepted, companyPart, company, price, round, valueChange } = batch
    const { lot, part, effects, needing } = pages(batch.fixture, batch.batchId, batch.a)
    assert.notProperty(await lot(), 'last_round')
    await accepted(valueChange(tolerance, '1%'))
    const mouser = await company(supplier)
    await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))
    await price(REFUSED_PRICE)

    // The other lot is added, so the second round is all that is left of it.
    const first = await round([batch.a, batch.b])

    const one = { round_number: '1', run_id: first.runId }
    const refused = await lot()
    assert.isFalse(refused.approved)
    assert.deepEqual(refused.last_round, {
      ...one,
      outcome: 'not_made',
      rejected: true,
      refused_fields: ['purchase_price_currency'],
      live: false,
    })
    const changes = (await part()).part_changes!
    assert.deepEqual(
      changes.map(({ kind, last_planned, claimed_by }) => [kind, last_planned, claimed_by]),
      [
        ['parameter', { ...one, outcome: 'made', planned: '1%' }, undefined],
        ['supplier_part', { ...one, outcome: 'made', planned: 'SKU-1' }, undefined],
      ],
    )
    const ofOther = ({ operation_key: key, dependencies }: SupportedEffectResultDto) =>
      key === batch.b || dependencies.includes(batch.b)
    const again = new Map(
      (await effects(first.runId))
        .filter((effect) => !ofOther(effect))
        .map(({ kind, may_prepare_again }) => [kind, may_prepare_again]),
    )
    assert.isTrue(again.get('create_stock'))
    assert.isTrue(again.get('link_stock_barcode'))
    assert.isUndefined(again.get('parameter_change'))
    assert.deepEqual(await needing(), {
      failed: 1,
      uncertain: 0,
      listed: [`${batch.batchId}/changes/added/${first.runId}`],
      header: [first.runId],
    })

    await accepted(valueChange(tolerance, '2%', { base: '1%' }))
    assert.isTrue((await part()).part_changes![0]!.last_planned!.confirmed_since)
    await accepted(valueChange(tolerance, '1%', { base: '2%' }))
    await price(TAKEN_PRICE)
    await batch.setValue(tolerance, '5%')
    const runId = await batch.approved(await batch.prepared())
    // It has taken up what the first left, and nobody has queued it.
    assert.deepEqual(await needing(), {
      failed: 0,
      uncertain: 0,
      listed: [`${batch.batchId}/changes/added/${runId}`],
      header: [runId],
    })
    await batch.apply(runId)
    const second = { runId, states: await batch.states(runId) }

    const two = { round_number: '2', run_id: second.runId }
    const added = await lot()
    assert.isTrue(added.approved)
    const item = second.states.find(({ kind }) => kind === 'create_stock')!.remotePks[0]
    assert.deepEqual(added.last_round, { ...two, outcome: 'made', live: true, stock_item: item })
    const later = (await part()).part_changes!
    assert.deepEqual(later[0]!.last_planned, { ...two, outcome: 'made', planned: '1%' })
    // The second round left the supplier part out, since the first had added it.
    assert.deepEqual(later[1]!.last_planned, { ...one, outcome: 'made', planned: 'SKU-1' })
    assert.deepEqual(later[0]!.claimed_by, added.last_round)
    const earlier = await effects(first.runId)
    const stock = earlier.find(({ kind, rejected }) => kind === 'create_stock' && rejected)!
    assert.deepEqual(stock.prepared_again, two)
    assert.notProperty(stock, 'may_prepare_again')
    assert.isTrue((await effects(second.runId)).every((effect) => !effect.may_prepare_again))
    // All the first round fell short in is the second's.
    assert.deepEqual(await needing(), { failed: 0, uncertain: 0, listed: [], header: [] })
  })

  test('an added lot stays claimed once it can no longer be prepared as it is', async (t) => {
    const batch = await releasedBatch(t)
    const { blocking } = pages(batch.fixture, batch.batchId, batch.a)
    await batch.round()
    assert.include(await blocking(), 'original_contribution_already_approved')

    await batch.accepted({ kind: 'defaults', location: { mode: 'unset' } })

    const codes = await blocking()
    assert.include(codes, 'location_required')
    assert.include(codes, 'original_contribution_already_approved')
  })

  test('a lot never sent names the step that ruled it out', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a } = batch.capture
    const { lot, effects } = pages(batch.fixture, snapshot.id, a.id)
    const { runId } = await importRounds(batch.fixture, batch).saidNotMade('part_drop_response')

    assert.deepEqual((await lot()).last_round, {
      round_number: '1',
      run_id: runId,
      outcome: 'not_made',
      ruled_out_by: { kind: 'create_part', conflict: 'create_not_made' },
      live: false,
    })
    const results = await effects(runId)
    const again = (kind: string) =>
      results.filter((effect) => effect.kind === kind).map((effect) => effect.may_prepare_again)
    assert.deepEqual(again('create_part'), [true])
    assert.isTrue(again('parameter').every(Boolean))
    // InvenTree has the category, so a later round uses it.
    assert.deepEqual(again('create_category'), [undefined])
  })

  test('a lot whose new location lost its parent names that step, and all of it can go again', async (t) => {
    const batch = await releasedBatch(t)
    const { lot, effects } = pages(batch.fixture, batch.batchId, batch.a)
    await batch.inNewLocation('43')
    const runId = await batch.approved(await batch.prepared())
    await batch.fake.deleteOwnRecord('location', '43')
    await batch.apply(runId)

    assert.deepEqual((await lot()).last_round, {
      round_number: '1',
      run_id: runId,
      outcome: 'not_made',
      target_deleted: true,
      ruled_out_by: { kind: 'create_location', target_deleted: true },
      live: false,
    })
    const results = await effects(runId)
    const of = (kind: string) => results.find((effect) => effect.kind === kind)!
    assert.strictEqual(of('create_stock').deleted_need, of('create_location').operation_key)
    assert.notProperty(of('create_location'), 'deleted_need')
    // The barcode and the photo wait for the lot, and go with it.
    for (const { kind, may_prepare_again } of results) {
      assert.isTrue(may_prepare_again, kind)
    }
    assert.includeMembers(
      results.map(({ kind }) => String(kind)),
      ['link_stock_barcode'],
    )
  })
})
