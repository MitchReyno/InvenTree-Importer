import type { ManualRunDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { journalCreate, RUN } from '#test/support/fake-executor.ts'
import { dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import type { Row, Tables } from '#test/support/fake-tables.ts'
import { manualRunSnapshot, retainedPreparation } from './runs.service.ts'

useSystemClock()

const [FIRST, SECOND] = [testId('c', 1), testId('c', 2)]
const resume = (client: PoolClient) =>
  selectSupportedRecovery(client, RUN.runId, SECOND, RUN.actorId, 'resume_effect')
const CORRUPT = 'retained_preparation_corrupt'

/** Rewrites a kept JSON document in place, with the digest beside it where it has one. */
function rewrite(row: Row, column: string, change: (value: any) => unknown) {
  const bytes = Buffer.from(canonical(change(JSON.parse(String(row[`${column}_bytes`])))))
  row[`${column}_bytes`] = bytes
  if (`${column}_digest` in row) {
    row[`${column}_digest`] = sha256(bytes)
  }
}

/** Changes the preparation the operator was shown, in both places it is kept. */
function show(tables: Tables, change: (preview: any) => object) {
  rewrite(tables.manual_preparation![0]!, 'preview', change)
  rewrite(tables.manual_prepare_outcome![0]!, 'response', (response) => ({
    ...response,
    preparation: change(response.preparation),
  }))
}
const firstEffect = (change: object) => (preview: any) => ({
  ...preview,
  effects: preview.effects.map((effect: object, index: number) =>
    index ? effect : { ...effect, ...change },
  ),
})

describe('runs.service', () => {
  describe('a retained preparation', () => {
    const read = ({ client, config }: ReturnType<typeof fakeManualRun>) =>
      retainedPreparation(client, config, RUN.preparationId)

    test('is read back with its plan and what the operator was shown', async () => {
      const run = fakeManualRun()

      const { plan, preview } = await read(run)

      assert.deepEqual(plan, run.plan)
      assert.deepEqual(
        preview.effects.map((effect) => effect.lot_id),
        [FIRST, SECOND],
      )
    })

    test('is another operator’s, or another target’s, as if it did not exist', async () => {
      const run = fakeManualRun()

      for (const change of [
        { actorId: testId('a', 9) },
        { targetId: testId('b', 9) },
        { targetContextId: testId('b', 9) },
      ]) {
        const other = { ...run, config: { ...run.config, ...change } }
        await expect(read(other), JSON.stringify(change)).rejects.toMatchObject({
          code: 'not_found',
        })
      }
    })

    test('is refused when what was shown is not what the plan does', async () => {
      for (const change of [
        { quantity: '11' },
        { part_id: '30' },
        { location_id: '44' },
        { barcode: 'other' },
        { contribution_key: testId('f', 9) },
      ]) {
        const run = fakeManualRun()
        show(run.tables, firstEffect(change))
        await expect(read(run), JSON.stringify(change)).rejects.toThrow(CORRUPT)
      }
      for (const change of [
        { target_revision: '2' },
        { selected_lot_ids: [FIRST] },
        { plan_sha256: '0'.repeat(64) },
        { review_fingerprint: '0'.repeat(64) },
        { capability: 'owned-fake-effects/4' },
        { batch_id: testId('7', 9) },
      ]) {
        const run = fakeManualRun()
        show(run.tables, (preview) => ({ ...preview, ...change }))
        await expect(read(run), JSON.stringify(change)).rejects.toThrow(CORRUPT)
      }
    })

    test('is refused when it said another number of provenance files', async () => {
      const run = await recordFilesRound()
      const retained = await retainedPreparation(run.client, run.config, RUN.preparationId)
      assert.deepEqual(retained.preview.record_file_counts, [{ model: 'stockitem', count: '2' }])

      show(run.tables, ({ record_file_counts: _counts, ...preview }) => preview)

      await expect(retainedPreparation(run.client, run.config, RUN.preparationId)).rejects.toThrow(
        CORRUPT,
      )
    })

    test('is refused when any row beside it is missing or differs', async () => {
      const changes: Record<string, (tables: Tables) => void> = {
        'the outcome is gone': (tables) => {
          tables.manual_prepare_outcome = []
        },
        'the outcome shows something else': (tables) =>
          rewrite(tables.manual_prepare_outcome![0]!, 'response', (response) => ({
            ...response,
            preparation: { ...response.preparation, remaining_lot_ids: [testId('c', 9)] },
          })),
        'a review is not indexed': (tables) => {
          tables.manual_preparation_review!.pop()
        },
        'a review is someone else’s': (tables) => {
          tables.manual_review![0]!.actor_id = testId('a', 9)
        },
        'a review was of other facts': (tables) =>
          rewrite(tables.manual_review![0]!, 'dependency', (value) => ({ ...value, extra: '1' })),
        'a lot is not indexed': (tables) => {
          tables.manual_preparation_lot!.pop()
        },
        'a lot has another contribution': (tables) => {
          tables.manual_preparation_lot![0]!.contribution_key = testId('f', 9)
        },
        'the command was for another deployment': (tables) => {
          tables.manual_prepare_command![0]!.deployment_id = testId('b', 9)
        },
        'the command had other dependencies': (tables) =>
          rewrite(tables.manual_prepare_command![0]!, 'dependency', () => ({ selected: [] })),
        'a target read is missing': (tables) => {
          tables.manual_read_intent!.pop()
        },
        'a target read was unavailable': (tables) => {
          tables.manual_read_result![0]!.outcome = 'unavailable'
        },
        'a target read never finished': (tables) => {
          tables.manual_read_result!.pop()
        },
        'a target had another name': (tables) =>
          rewrite(tables.manual_read_result![0]!, 'receipt', (value) => ({
            ...value,
            label: 'Capacitor',
          })),
      }
      for (const [name, change] of Object.entries(changes)) {
        const run = fakeManualRun()
        change(run.tables)
        await expect(read(run), name).rejects.toThrow(CORRUPT)
      }
    })

    test('is refused when its bytes no longer match their digest', async () => {
      for (const [table, column] of [
        ['manual_preparation', 'plan_bytes'],
        ['manual_preparation', 'review_bytes'],
        ['manual_preparation', 'dependency_bytes'],
        ['manual_prepare_outcome', 'response_bytes'],
        ['manual_read_result', 'receipt_bytes'],
        ['manual_review', 'dependency_bytes'],
      ] as const) {
        const run = fakeManualRun()
        run.tables[table]![0]![column] = Buffer.from('{}')
        await expect(read(run), `${table}.${column}`).rejects.toThrow('retained_bytes_corrupt')
      }
    })
  })

  describe('a run', () => {
    const offers = (run: ManualRunDto) =>
      [FIRST, SECOND].map(
        (key) =>
          run.supported_effects!.find((effect) => effect.operation_key === key)!.recovery_action,
      )
    const at = ({ client, config }: ReturnType<typeof fakeManualRun>) =>
      manualRunSnapshot(client, config, RUN.runId)

    test('is waiting to start until its lines are made', async () => {
      const run = fakeManualRun()
      assert.deepInclude(await at(run), {
        state: 'queued',
        dispatch_state: 'not_requested',
        effect_certainty: 'none',
        confirmed_stock_ids: [],
        cancellation_requested: false,
      })

      journalCreate(run.tables, FIRST, { id: testId('9', 1) })
      journalCreate(run.tables, SECOND, { id: testId('9', 2), remotePk: '7102' })

      const done = await at(run)
      assert.deepInclude(done, { state: 'settled_complete', effect_certainty: 'confirmed' })
      assert.sameMembers(done.confirmed_stock_ids, ['7101', '7102'])
      assert.deepEqual(
        done.operations.map((line) => [line.lot_label, line.remote_pk]),
        [
          ['Lot 1', '7101'],
          ['Lot 2', '7102'],
        ],
      )
    })

    test('offers a line never sent only when nothing is running or uncertain', async () => {
      const offered = async (run: ReturnType<typeof fakeManualRun>) => offers(await at(run))
      const partial = (state: string, certainty: 'confirmed' | 'unknown' = 'confirmed') => {
        const run = fakeManualRun({ dispatches: [dispatchRow({ state })] })
        journalCreate(run.tables, FIRST, { id: testId('9', 1), certainty })
        return run
      }

      assert.deepEqual(await offered(partial('interrupted')), ['verify_effect', 'resume_effect'])
      assert.deepEqual(await offered(partial('running')), [null, null])
      assert.deepEqual(await offered(partial('queued')), [null, null])
      assert.deepEqual(await offered(partial('interrupted', 'unknown')), [null, null])
      assert.strictEqual((await at(partial('interrupted'))).effect_certainty, 'mixed')
    })

    test('says why its dispatch is waiting, from the latest one', async () => {
      const run = fakeManualRun({ dispatches: [dispatchRow({ state: 'interrupted' })] })
      journalCreate(run.tables, FIRST, { id: testId('9', 1) })
      const recoveryIds = [await resume(run.client)]
      run
        .dispatches()
        .push(dispatchRow({ sequence: 2, safeCode: 'writer_identity_unreadable', recoveryIds }))

      assert.deepInclude(await at(run), {
        state: 'queued',
        dispatch_state: 'queued',
        dispatch_waiting: 'writer_identity_unreadable',
      })
    })

    test('shows its cancellation, and stops the start it revokes', async () => {
      const run = fakeManualRun({ dispatches: [dispatchRow()] })
      await cancelRun(run.client, RUN.runId, RUN.actorId)

      assert.deepInclude(await at(run), { state: 'stopping', cancellation_requested: true })
    })

    test('is running while its dispatch waits for a write’s answer, until a cancellation', async () => {
      const run = fakeManualRun({ dispatches: [dispatchRow({ state: 'running' })] })
      journalCreate(run.tables, FIRST, { id: testId('9', 1), certainty: 'unknown' })
      const sending = await at(run)
      assert.deepInclude(sending, { state: 'running', effect_certainty: 'mixed' })
      // What is offered still follows the journal.
      assert.deepEqual(offers(sending), [null, null])

      await cancelRun(run.client, RUN.runId, RUN.actorId)
      assert.deepInclude(await at(run), { state: 'stopping' })

      run.dispatches()[0].state = 'finished'
      assert.deepInclude(await at(run), { state: 'recovery_required' })
    })

    test('a request chosen after an old cancellation is running, not stopping', async () => {
      const run = fakeManualRun({ dispatches: [dispatchRow({ state: 'interrupted' })] })
      await cancelRun(run.client, RUN.runId, RUN.actorId)
      const recoveryIds = [await resume(run.client)]
      run.dispatches().push(dispatchRow({ sequence: 2, state: 'running', recoveryIds }))

      assert.deepInclude(await at(run), { state: 'running', cancellation_requested: true })
    })

    test('of another operator does not exist', async () => {
      const run = fakeManualRun()
      const config = { ...run.config, actorId: testId('a', 9) }

      await expect(manualRunSnapshot(run.client, config, RUN.runId)).rejects.toMatchObject({
        code: 'not_found',
      })
    })
  })
})
