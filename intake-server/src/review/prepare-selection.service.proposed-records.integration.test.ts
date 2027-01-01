import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { CaptureObservationDto } from '@invimport/contracts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { toldNow, valueItems } from '#test/support/relied-values.ts'
import { batchReaders, formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import {
  DIODE_3104,
  revisionOf,
  pipelineFixture,
  readyToPrepare,
  publishBatchCode,
  leadlessLot,
  records,
} from '#test/support/records-proposed.ts'
import { snapshotOf, matchOf, edit, approve, prepared } from '#test/support/batch-routes.ts'
import { requeueLot } from '#test/support/lot-jobs.ts'
import { REEL } from '#test/support/known-parts.ts'

useSystemClock()

type Pipeline = Awaited<ReturnType<typeof formedBatch>>

describe('the plan prepared from proposed records', () => {
  const COUNTED = [
    [
      'a quantity edit',
      'operator_correction',
      ({ fixture, batchId }: Pipeline, lotId: string) =>
        edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value: '25' } }),
    ],
    [
      'preparation, for a quantity no write told of',
      'source_superseded',
      ({ fixture, batchId }: Pipeline, lotId: string) =>
        fixture.db.pool.query(
          `INSERT INTO capture_selection(id,batch_id,subject_id,field,version,value,actor_id)
           VALUES($1,$2,$3,'quantity',1000,'{"mode":"set","value":"25"}',$4)`,
          [randomUUID(), batchId, lotId, fixture.identity.actor],
        ),
    ],
  ] as const

  for (const [by, reason, count] of COUNTED) {
    test(`a noted research/1 made stale by ${by} leaves the lot to prepare, without the values it gave`, async (t) => {
      const { manual, fixture: pipeline } = await pipelineFixture({
        ...DIODE_3104,
        categoryParameters: [{ pk: 311, category: 90, template: 201 }],
      })
      const batch = await formedBatch(t, {
        identify: true,
        note: REEL,
        fixture: pipeline,
        store: manual.store,
      })
      const { fixture, batchId } = batch
      const reel = (await snapshotOf(fixture, batchId)).lots.find(
        (item) => item.origin === 'agent',
      )!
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
        const preview = await prepared(fixture, batchId, [reel.id])
        const stored = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
          'SELECT plan_bytes FROM manual_preparation WHERE id=$1',
          [preview.id],
        )
        const text = stored.rows[0].plan_bytes.toString('utf8')
        const { gapsFills } = JSON.parse(text) as { gapsFills: { value: string }[] }
        return { fills: gapsFills.map((fill) => fill.value), named: text.includes('100 V') }
      }
      assert.deepEqual(await planned(), { fills: ['100 V'], named: true })

      await count(batch, reel.id)
      const after = await planned()
      const stale = await fixture.db.pool.query(
        'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
        [noted],
      )
      assert.deepEqual(stale.rows, [{ reason }])
      assert.deepEqual((await valueItems(batch, research.job_id)).map(toldNow), [['quantity: 25']])
      assert.deepEqual(revisionOf(await matchOf(fixture, batchId), reel.id).identity.notes, [noted])
      assert.deepEqual(after, { fills: [], named: false })
    })
  }

  test('in a batch with no Examine lead, the plan creates the Part with the values Records shows as accepted', async (t) => {
    const { manual, fixture, batchId, lotId } = await leadlessLot()
    testCleanup(t).after(() => manual.dispose())
    const description = '10k resistor, 0603, 1%'
    // A draft Part two lots share takes no value until the operator confirms it.
    const shared = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id !== lotId)!
    await edit(fixture, batchId, {
      kind: 'lot_exclusion',
      lot_id: shared.id,
      reason: 'Another day',
    })
    await publishBatchCode({ fixture, ...batchReaders(fixture, batchId) }, lotId, {
      values: (source) => ({
        match_notes: undefined,
        description: { text: description, sources: [source], confidence: 'high' },
      }),
    })

    const shown = (await records(fixture, batchId)).records
      .find((record) => record.type === 'part')
      ?.fields.find((field) => field.name === 'description')
    assert.ok(shown?.origin.kind === 'step', JSON.stringify(shown))
    assert.deepEqual([shown.value, shown.origin.used], [description, 'accepted'])
    const planned = async () => {
      const preview = await prepared(fixture, batchId, [lotId])
      const stored = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
        'SELECT plan_bytes FROM manual_preparation WHERE id=$1',
        [preview.id],
      )
      const { effects } = JSON.parse(stored.rows[0].plan_bytes.toString('utf8')) as {
        effects: { kind: string; input: { description?: string } }[]
      }
      const created = effects.filter((effect) => effect.kind === 'create_part')
      assert.deepEqual(
        created.map((effect) => effect.input.description),
        [description],
      )
      return preview
    }
    await planned()
    // The values still count while every lot waits for a session again.
    const jobs = await fixture.db.pool.query<{ id: string }>(
      'SELECT id FROM processing_job WHERE batch_id=$1 AND current_attempt_id IS NOT NULL',
      [batchId],
    )
    for (const { id } of jobs.rows) {
      await requeueLot(fixture, batchId, id)
    }
    const preview = await planned()
    // Approval works the plan out again, so it reads the values too.
    const approved = await approve(fixture, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })
})
