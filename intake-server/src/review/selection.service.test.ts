import { assert, describe, expect, test } from 'vitest'
import { fenceTarget, STAGE_DEPLOYMENT } from '#test/support/fake-executor.ts'
import { fakeManualBatch, LOTS, selection } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import type { ManualConfig } from './authority.service.ts'
import type { ManualMaterial } from './model.ts'
import {
  checkedSelection,
  commandScope,
  normalizedScope,
  warningIssues,
} from './selection.service.ts'

// TODO(#1169): the refusals of new records and media are covered only by the PostgreSQL tests.
describe('selection.service', () => {
  test('a command key belongs to one operator, action, target context and resource', () => {
    const config = { actorId: 'actor', targetId: 't', targetContextId: 'c' } as ManualConfig

    assert.deepEqual(commandScope(config, 'manual_review', 'batch', 'key'), {
      actorId: 'actor',
      action: 'manual_review',
      resourceKey: 't:c:batch',
      key: 'key',
    })
  })

  test('the same lots in another order are the same payload, and the request is kept', () => {
    const input = { expected_batch_revision: '4', selected_lot_ids: ['b', 'a'] }

    assert.deepEqual(normalizedScope(input), {
      expected_batch_revision: '4',
      selected_lot_ids: ['a', 'b'],
    })
    assert.deepEqual(input.selected_lot_ids, ['b', 'a'])
  })

  test('a warning blocks until it is dismissed', () => {
    const warning = { code: 'no_supporting_evidence', message: 'No note.', lotId: 'lot' }
    const material = {
      warnings: [
        { ...warning, disposition: null },
        { ...warning, lotId: 'dismissed', disposition: { reason: 'Known' } },
      ],
    } as unknown as ManualMaterial

    assert.deepEqual(warningIssues(material), [
      { code: 'warning_unresolved', message: 'No note.', lot_id: 'lot', run_id: null },
    ])
  })

  describe('a selection', () => {
    const check = ({ client, config, scope }: ReturnType<typeof fakeManualBatch>) =>
      checkedSelection(client, config, BATCH, scope)
    const codes = async (batch: ReturnType<typeof fakeManualBatch>) =>
      (await check(batch)).issues.map((found) => found.code)

    test('is ready when its deployment can write it', async () => {
      const batch = fakeManualBatch()
      const { binding, issues } = await check(batch)

      assert.deepEqual(issues, [])
      assert.strictEqual(binding!.deploymentId, batch.plan.deploymentId)
    })

    test('is refused without a deployment, or by one its target has not switched to', async () => {
      const none = fakeManualBatch()
      none.config.deploymentId = undefined
      assert.deepEqual(await codes(none), ['unsupported_capability'])

      const early = fakeManualBatch()
      fenceTarget(early.tables)
      early.config.deploymentId = STAGE_DEPLOYMENT
      assert.deepEqual(await codes(early), ['effects_cutover_pending'])

      const switched = fakeManualBatch()
      fenceTarget(switched.tables, { switched: true })
      switched.config.deploymentId = STAGE_DEPLOYMENT
      assert.deepEqual(await codes(switched), [])
    })

    test('is blocked by a stock detail its deployment cannot apply, naming the lot', async () => {
      const batch = fakeManualBatch()
      batch.tables.capture_selection!.push(
        selection(9, LOTS[1]!, 'stock_batch', { mode: 'set', value: '9402' }),
      )
      const { issues, material } = await check(batch)

      assert.deepEqual(
        issues.map(({ code, lot_id }) => [code, lot_id]),
        [['stock_details_unavailable', LOTS[1]]],
      )
      assert.deepEqual(material.stockDetails.get(LOTS[1]!)!.details, { batch: '9402' })

      // Without a deployment the refusal is that alone: which details it applies isn't known.
      batch.config.deploymentId = undefined
      assert.deepEqual(await codes(batch), ['unsupported_capability'])
    })

    test('must be of the batch as the operator saw it', async () => {
      const batch = fakeManualBatch()
      batch.tables.capture_batch![0]!.revision = '2'

      await expect(check(batch)).rejects.toMatchObject({ code: 'revision_conflict' })
    })
  })
})
