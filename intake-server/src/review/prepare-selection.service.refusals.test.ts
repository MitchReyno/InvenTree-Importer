import { assert, describe, test } from 'vitest'
import type { CaptureRead } from '#/capture/routes.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  fakeManualBatch,
  LOTS,
  reviewedBatch,
  targetReads,
} from '#test/support/fake-manual-batch.ts'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

type Result = Awaited<ReturnType<ReturnType<typeof fakeManualBatch>['prepare']>>
const codes = (result: Result) =>
  result.status === 'blocked' ? result.issues.map((found) => found.code) : []

describe('prepare-selection.service', () => {
  describe('nothing is prepared', () => {
    test('until each lot is reviewed as it now stands', async () => {
      const { counting, prepare, recount, review, scope, seen, tables } = await reviewedBatch()
      await recount(LOTS[0]!, '12')
      const now = { ...scope, expected_batch_revision: '2' }

      assert.deepEqual(codes(await prepare(counting(), 'key', now)), ['current_review_required'])
      assert.lengthOf(seen, 0, 'nothing is read for it')
      assert.lengthOf(tables.manual_prepare_command!, 0)

      await review('again', now)
      assert.strictEqual((await prepare(targetReads(), 'again', now)).status, 'prepared')
    })

    test('when a chosen record has another name now, and the answer is kept', async () => {
      const { counting, events, prepare, seen, tables } = await reviewedBatch()
      const read = counting(targetReads({ location: 'Drawer' }))

      const result = await prepare(read)

      assert.deepEqual(codes(result), ['target_choice_changed'])
      assert.lengthOf(tables.manual_preparation!, 0)
      assert.strictEqual(events().at(-1)![0], 'manual_preparation_blocked')
      seen.length = 0
      assert.deepEqual(await prepare(read), result)
      assert.lengthOf(seen, 0)
    })

    test('when a record cannot be read, saying only that and logging why', async (t) => {
      const logs = captureLogs(t)
      const { prepare, tables } = await reviewedBatch()
      const failing: CaptureRead = async (request) => {
        if (request.model === 'part') {
          throw new Error('refused')
        }
        return targetReads()(request)
      }

      assert.deepEqual(codes(await prepare(failing)), ['inventory_read_unavailable'])

      assert.sameMembers(
        tables.manual_read_result!.map((row) => row.outcome),
        ['unavailable', 'found'],
      )
      assert.lengthOf(
        logs.records.filter((line) => line.event === 'prepare_target_read_failed'),
        1,
      )
    })

    test('when a read does not come back in time', async (t) => {
      const { prepare } = await reviewedBatch()
      const time = manualClock()
      useClock(t, time.clock)
      let asked = () => {}
      const both = new Promise<void>((resolve) => {
        let count = 0
        asked = () => {
          count += 1
          if (count === 2) {
            resolve()
          }
        }
      })
      const hanging: CaptureRead = () => {
        asked()
        return new Promise(() => {})
      }

      const result = prepare(hanging)
      await both
      time.advance(10_000)

      assert.deepEqual(codes(await result), [
        'inventory_read_unavailable',
        'inventory_read_unavailable',
      ])
      assert.lengthOf(time.pendingTimers(), 0)
    })

    test('when the batch or the target’s deployment changed while it was read', async () => {
      type World = ReturnType<typeof fakeManualBatch>
      const changes: Record<string, (world: World) => unknown> = {
        'another quantity': ({ recount }) => recount(LOTS[0]!, '12'),
        'another target revision': ({ tables }) => {
          tables.target![0]!.revision = '2'
        },
      }
      for (const [name, change] of Object.entries(changes)) {
        const world = await reviewedBatch()
        const { prepare, tables } = world
        const read: CaptureRead = async (request) => {
          if (request.model === 'part') {
            await change(world)
          }
          return targetReads()(request)
        }

        assert.include(codes(await prepare(read)), 'stale_preparation', name)
        assert.lengthOf(tables.manual_preparation!, 0, name)
      }
    })

    test('for lots an earlier run was approved to make, naming that run', async () => {
      const { prepare, prepared, tables } = fakeManualBatch()
      const { approve } = await prepared()
      const { run_id } = (await approve()) as { run_id: string }

      const result = await prepare(targetReads(), 'more')

      assert(result.status === 'blocked')
      assert.deepEqual(
        result.issues.map((found) => [found.code, found.lot_id, found.run_id]),
        [
          ['source_history_unsettled', null, run_id],
          ['original_contribution_already_approved', LOTS[0], run_id],
          ['original_contribution_already_approved', LOTS[1], run_id],
        ],
      )
      assert.lengthOf(tables.manual_prepare_command!, 1, 'only the first was started')
    })
  })
})
