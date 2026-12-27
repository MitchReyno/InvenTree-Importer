import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { CaptureObservationDto } from '@invimport/contracts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import {
  DIODE_3104,
  REEL,
  snapshot,
  matchOf,
  revisionOf,
  edit,
  pipelineFixture,
  readyToPrepare,
  preparedLots,
  publishBatchCode,
} from '#test/support/records-proposed.ts'

useSystemClock()

describe('preparing a lot whose Research went stale', () => {
  test('a noted research/1 made stale by a quantity edit leaves the lot to prepare, without the values it gave', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({
      ...DIODE_3104,
      categoryParameters: [{ pk: 311, category: 90, template: 201 }],
    })
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = (await batch.successors(reel.id)).find((job) => job.stage === 'research')!
    await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await settleMatch(fixture, manual.matchReader)
    await readyToPrepare(fixture, manual, batchId, reel.id)

    const observed = await fixture.http(`/batches/${batchId}/observations`, {
      model: 'parameter_template',
      pk: '201',
    })
    assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
    const template = observed.value as CaptureObservationDto

    // Gaps-mode Research gives the missing parameter and a search key, naming the quantity.
    const noted = await publishBatchCode(batch, reel.id, {
      fields: ['identity', 'quantity'],
      values: (source) => ({
        parameters: [
          {
            name: 'Reverse voltage',
            value: '100 V',
            template: {
              observation_id: template.id,
              target_context_id: template.target_context_id,
              model: 'parameter_template',
              pk: template.pk,
            },
            category_mapping: null,
            sources: [source],
            confidence: 'high',
          },
        ],
      }),
    })
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, manual.matchReader), ['keep'])
    await edit(fixture, batchId, {
      kind: 'confirm_fill',
      lot_id: reel.id,
      part_pk: '3104',
      template_pk: '201',
      value: '100 V',
      source: { kind: 'proposal', proposal_id: noted },
      base: null,
    })
    /** The prepared plan's fills, and whether any of it names Research's value. */
    const planned = async () => {
      const preview = await preparedLots(fixture, batchId, [reel.id])
      const stored = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
        'SELECT plan_bytes FROM manual_preparation WHERE id=$1',
        [preview.id],
      )
      const text = stored.rows[0].plan_bytes.toString('utf8')
      const { gapsFills } = JSON.parse(text) as { gapsFills: { value: string }[] }
      return { fills: gapsFills.map((fill) => fill.value), named: text.includes('100 V') }
    }
    assert.deepEqual(await planned(), { fills: ['100 V'], named: true })

    await edit(fixture, batchId, {
      kind: 'lot',
      id: reel.id,
      quantity: { mode: 'set', value: '25' },
    })
    const stale = await fixture.db.pool.query(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [noted],
    )
    assert.deepEqual(stale.rows, [{ reason: 'operator_correction' }])
    assert.deepEqual(revisionOf(await matchOf(fixture, batchId), reel.id).identity.notes, [noted])
    assert.deepEqual(await planned(), { fills: [], named: false })
  })
})
