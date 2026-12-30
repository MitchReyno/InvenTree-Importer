import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { journalCreate, RUN } from '#test/support/fake-executor.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { manualRunSnapshot } from './runs.service.ts'
import { requirePresentPreparationEvidence } from './approve-preparation.service.ts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { RecordBasis } from '#/execution/record-files/basis.ts'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { basisFile, recordBasis } from '#test/support/record-files.ts'

useSystemClock()

type Accepted = { run_id: string; approval_id: string; preparation_id: string }
type World = ReturnType<typeof fakeManualBatch>

const nothingApproved = ({ tables }: World) => {
  assert.lengthOf(tables.manual_approval!, 0)
  assert.lengthOf(tables.manual_run!, 0)
  assert.lengthOf(tables.executor_run!, 0)
  assert.lengthOf(tables.command!, 0)
}

describe('approve-preparation.service', () => {
  test('approving what was shown makes one run of exactly that plan, holding its source', async () => {
    const batch = fakeManualBatch()
    const { approve, preparation } = await batch.prepared()

    const accepted = (await approve()) as Accepted

    assert.strictEqual(accepted.preparation_id, preparation.id)
    const { tables } = batch
    assert.deepInclude(tables.executor_approval![0], {
      id: accepted.approval_id,
      preparation_id: preparation.id,
      actor_id: RUN.actorId,
      plan_bytes: tables.manual_preparation![0]!.plan_bytes,
    })
    assert.lengthOf(tables.executor_operation!, 2)
    assert.strictEqual(tables.executor_guard![0]!.active_run, accepted.run_id)
    assert.deepEqual(batch.events().at(-1), [
      'manual_approved',
      { batch_id: BATCH, run_id: accepted.run_id, approval_id: accepted.approval_id },
    ])
    assert.deepInclude(await manualRunSnapshot(batch.client, batch.config, accepted.run_id), {
      round_number: '1',
      state: 'queued',
      dispatch_state: 'not_requested',
    })
  })

  test('approving it again, under the same key or another, is the same run', async () => {
    const batch = fakeManualBatch()
    const { approve } = await batch.prepared()
    const accepted = await approve()

    assert.deepEqual(await approve(), accepted)
    assert.deepEqual(await approve('another key'), accepted)

    assert.lengthOf(batch.tables.manual_run!, 1)
    assert.lengthOf(batch.tables.executor_run!, 1)
    assert.lengthOf(
      batch.events().filter(([kind]) => kind === 'manual_approved'),
      1,
    )
  })

  test('an approval of anything but what was shown is refused', async () => {
    const batch = fakeManualBatch()
    const { approve } = await batch.prepared()

    for (const [index, change] of [
      { expected_plan_sha256: '0'.repeat(64) },
      { expected_review_fingerprint: '0'.repeat(64) },
      { expected_target_revision: '2' },
      { selected_lot_ids: [LOTS[0]!] },
    ].entries()) {
      await expect(approve(`key ${index}`, change), JSON.stringify(change)).rejects.toMatchObject({
        code: 'approval_binding_mismatch',
      })
    }
    nothingApproved(batch)
    // The order the lots are named in is not part of what was shown.
    await approve('key', { selected_lot_ids: [...LOTS].reverse() })
  })

  test('nothing is approved once what was prepared has changed', async () => {
    const changes: Record<string, [(world: World) => unknown, string]> = {
      'another quantity': [({ recount }) => recount(LOTS[0]!, '12'), 'stale_preparation'],
      'another target revision': [
        ({ tables }) => {
          tables.target![0]!.revision = '2'
        },
        'stale_preparation',
      ],
      'no deployment to write with': [
        ({ config }) => {
          config.deploymentId = undefined
        },
        'stale_preparation',
      ],
      'another run holds the source': [
        ({ tables }) => {
          tables.executor_guard![0]!.active_run = testId('a', 9)
        },
        'source_history_unsettled',
      ],
    }
    for (const [name, [change, code]] of Object.entries(changes)) {
      const batch = fakeManualBatch()
      const { approve } = await batch.prepared()
      await change(batch)

      await expect(approve(), name).rejects.toMatchObject({ code })
      nothingApproved(batch)
    }
  })

  test('a stage effects deployment takes the same lots as an effects plan', async () => {
    const batch = fakeManualBatch()
    Object.assign(batch.tables.executor_deployment![0]!, {
      build: STAGE_EFFECTS_BUILD,
      capability: STAGE_EFFECTS_CAPABILITY,
    })
    const { approve, preparation } = await batch.prepared()

    const { run_id } = (await approve()) as Accepted

    assert.strictEqual(preparation.capability, STAGE_EFFECTS_CAPABILITY)
    assert.deepEqual(preparation.supported_effects, [])
    const run = await manualRunSnapshot(batch.client, batch.config, run_id)
    assert.deepEqual(
      run.operations.map((line) => [line.lot_label, line.certainty]),
      [
        ['Lot 1', 'none'],
        ['Lot 2', 'none'],
      ],
    )
  })

  test('the lots left over are the batch’s next round, once the first is settled', async () => {
    const batch = fakeManualBatch()
    const { scope, tables } = batch
    const first = await batch.prepared({ ...scope, selected_lot_ids: [LOTS[0]!] })
    const { run_id } = (await first.approve()) as Accepted
    journalCreate(tables, LOTS[0]!, { id: testId('9', 1) })
    for (const name of ['executor_intent', 'executor_effect']) {
      tables[name]![0]!.run_id = run_id
    }
    // The apply process lets the source go once its run is settled (`releaseSettledSource`).
    tables.executor_guard![0]!.active_run = null

    await batch.review('rest', { ...scope, selected_lot_ids: [LOTS[1]!] })
    const second = await batch.prepare(undefined, 'rest', {
      ...scope,
      selected_lot_ids: [LOTS[1]!],
    })
    assert(second.status === 'prepared', JSON.stringify(second))
    const accepted = (await first.approve('rest', {
      preparation_id: second.preparation.id,
      expected_plan_sha256: second.preparation.plan_sha256,
      expected_review_fingerprint: second.preparation.review_fingerprint,
      selected_lot_ids: second.preparation.selected_lot_ids,
    })) as Accepted

    assert.notStrictEqual(accepted.run_id, run_id)
    assert.deepInclude(await manualRunSnapshot(batch.client, batch.config, accepted.run_id), {
      round_number: '2',
    })
  })

  test('a photo only a provenance file names stops approval once it is removed', async () => {
    const { plan } = everyEffectPlan()
    const cited = basisFile(701)
    let removed: string[] = []
    const { pool } = fakePool([
      { match: /advisory/, reply: () => [] },
      {
        match: /media_/,
        reply: (values) =>
          removed.filter((id) => JSON.stringify(values).includes(id)).map((id) => ({ id })),
      },
    ])
    const client = await pool.connect()
    const check = (basis: RecordBasis | null) =>
      requirePresentPreparationEvidence(client, BATCH, plan, basis)

    await check(recordBasis(plan, { files: [cited] }))
    removed = [cited.version_id]
    await check(null)
    await expect(check(recordBasis(plan, { files: [cited] }))).rejects.toMatchObject({
      code: 'approval_evidence_removed',
    })
  })
})
