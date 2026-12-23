import type { ManualIssueDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import type { CaptureRead } from '#/capture/routes.ts'
import { sha256 } from '#/digest.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { MEDIA_PLAN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { fakeManualBatch, LOTS, targetReads } from '#test/support/fake-manual-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { planCapacityIssue } from './prepare-selection.service.ts'

useSystemClock()

type Result = Awaited<ReturnType<ReturnType<typeof fakeManualBatch>['prepare']>>
const codes = (result: Result) =>
  result.status === 'blocked' ? result.issues.map((found) => found.code) : []

/** A batch whose lots are reviewed, counting the target reads preparing it makes. */
async function reviewed() {
  const batch = fakeManualBatch()
  await batch.review()
  const seen: string[] = []
  const counting =
    (read: CaptureRead = targetReads()): CaptureRead =>
    (request) => {
      seen.push(`${request.model}:${request.pk}`)
      return read(request)
    }
  return { ...batch, counting, seen }
}

describe('prepare-selection.service', () => {
  describe('a preparation', () => {
    test('is the plan of exactly the reviewed lots, after reading each target once', async () => {
      const { counting, events, prepare, seen, tables } = await reviewed()

      const result = await prepare(counting())

      assert.strictEqual(result.status, 'prepared')
      assert(result.status === 'prepared')
      assert.sameMembers(seen, ['part:29', 'location:43'])
      assert.deepEqual(result.preparation.selected_lot_ids, LOTS)
      assert.deepEqual(result.preparation.remaining_lot_ids, [])
      const [row] = tables.manual_preparation!
      assert.deepEqual(JSON.parse(String(row!.plan_bytes)), STOCK_PLAN)
      assert.strictEqual(
        result.preparation.plan_sha256,
        sha256(row!.plan_bytes as Buffer).toString('hex'),
      )
      assert.lengthOf(tables.manual_preparation_lot!, 2)
      assert.lengthOf(tables.manual_preparation_review!, 3)
      assert.deepEqual(
        events().map(([kind]) => kind),
        ['manual_reviewed', 'manual_preparation_started', 'manual_prepared'],
      )
    })

    test('asked for again is read back, without reading the target', async () => {
      const { counting, prepare, seen, tables } = await reviewed()
      const first = await prepare(counting())
      seen.length = 0

      assert.deepEqual(await prepare(counting()), first)

      assert.lengthOf(seen, 0)
      assert.lengthOf(tables.manual_preparation!, 1)
    })

    test('of some lots says which are left', async () => {
      const { prepare, scope } = await reviewed()

      const result = await prepare(targetReads(), 'one', {
        ...scope,
        selected_lot_ids: [LOTS[1]!],
      })

      assert(result.status === 'prepared')
      assert.deepEqual(result.preparation.remaining_lot_ids, [LOTS[0]])
      assert.lengthOf(result.preparation.effects, 1)
    })

    test('still being made, or stopped half way, is not made twice', async () => {
      const { counting, prepare, seen, tables } = await reviewed()
      await prepare()
      // Its reads began, and the process ended before the outcome was kept.
      Object.assign(tables, {
        manual_prepare_outcome: [],
        manual_preparation: [],
        manual_preparation_review: [],
        manual_preparation_lot: [],
      })

      await expect(prepare(counting())).rejects.toMatchObject({ code: 'preparation_in_progress' })
      assert.lengthOf(seen, 0)
    })
  })

  describe('nothing is prepared', () => {
    test('until each lot is reviewed as it now stands', async () => {
      const { counting, prepare, recount, review, scope, seen, tables } = await reviewed()
      await recount(LOTS[0]!, '12')
      const now = { ...scope, expected_batch_revision: '2' }

      assert.deepEqual(codes(await prepare(counting(), 'key', now)), ['current_review_required'])
      assert.lengthOf(seen, 0, 'nothing is read for it')
      assert.lengthOf(tables.manual_prepare_command!, 0)

      await review('again', now)
      assert.strictEqual((await prepare(targetReads(), 'again', now)).status, 'prepared')
    })

    test('when a chosen record has another name now, and the answer is kept', async () => {
      const { counting, events, prepare, seen, tables } = await reviewed()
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
      const { prepare, tables } = await reviewed()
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
      const { prepare } = await reviewed()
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
        const world = await reviewed()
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

  test('an answer kept with more reasons than are now shown at once is paged when read back', async () => {
    const pages = new Map<unknown, Buffer>()
    const batch = fakeManualBatch({
      routes: [
        {
          match: 'INSERT INTO manual_preparation_issue_page',
          reply: ([id, , bytes]) => {
            pages.set(id, bytes as Buffer)
            return []
          },
        },
      ],
    })
    await batch.review()
    await batch.prepare(targetReads({ part: 'Other' }))
    const issues: ManualIssueDto[] = Array.from({ length: 101 }, () => ({
      code: 'target_choice_changed',
      message: 'Changed.',
      lot_id: null,
      run_id: null,
    }))
    const bytes = Buffer.from(canonical({ status: 'blocked', issues }))
    Object.assign(batch.tables.manual_prepare_outcome![0]!, {
      response_bytes: bytes,
      response_digest: sha256(bytes),
    })

    const result = await batch.prepare()

    assert(result.status === 'blocked')
    const groups = JSON.parse(String(pages.get(result.issue_groups)))
    assert.deepInclude(groups.groups[0], { code: 'target_choice_changed', count: 101 })
    const kept = pages.size
    assert.deepEqual(await batch.prepare(), result)
    assert.strictEqual(pages.size, kept, 'the pages are made once')
  })

  test('an answer kept for another batch or command is refused', async () => {
    for (const change of [{ batch_id: testId('7', 9) }, { prepare_command_id: testId('7', 9) }]) {
      const { prepare, tables } = await reviewed()
      await prepare()
      Object.assign(tables.manual_preparation![0]!, change)

      await expect(prepare()).rejects.toMatchObject({ code: 'retained_preparation_corrupt' })
    }
  })

  test('a plan too large to approve is an issue naming what to choose fewer of', () => {
    const { plan } = newRecordsPlan({ version: 3, lines: 1 })
    const many = <T>(item: T, length: number) => Array.from({ length }, () => item)
    const code = (changed: object) =>
      planCapacityIssue({ ...plan, ...changed } as ExecutablePlan)?.code
    const evidence = (length: number, byteSize = '5') =>
      Array.from({ length }, (_, index) => ({
        ...MEDIA_PLAN.evidence[0]!,
        versionId: testId('d', index + 1),
        byteSize,
      }))

    assert.isNull(planCapacityIssue(STOCK_PLAN))
    assert.isNull(planCapacityIssue(plan as ExecutablePlan))
    assert.strictEqual(code({ parts: many(plan.parts[0], 11) }), 'effects_capacity')
    assert.strictEqual(code({ operations: many(plan.operations[0], 11) }), 'effects_capacity')
    assert.strictEqual(code({ gapsFills: many({}, 33) }), 'gaps_fill_capacity')
    assert.strictEqual(code({ evidence: evidence(65) }), 'media_scope_limit')
    assert.strictEqual(
      code({ evidence: evidence(27, String(10 * 1024 * 1024)) }),
      'media_scope_limit',
    )
    assert.strictEqual(code({ note: 'x'.repeat(262_144) }), 'effects_capacity')
  })

  test('another operator’s batch cannot be prepared', async () => {
    const { config, prepare } = await reviewed()
    config.actorId = testId('a', 9)

    await expect(prepare()).rejects.toMatchObject({ code: 'not_found' })
  })
})
