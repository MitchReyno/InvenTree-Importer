import type { ManualIssueDto } from '@invimport/contracts'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import {
  fakeManualBatch,
  LOTS,
  reviewedBatch,
  targetReads,
} from '#test/support/fake-manual-batch.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { planCapacityIssue, previewCapacityIssue } from './prepare-selection.service.ts'

useSystemClock()

describe('prepare-selection.service', () => {
  describe('a preparation', () => {
    test('is the plan of exactly the reviewed lots, after reading each target once', async () => {
      const { counting, events, prepare, seen, tables } = await reviewedBatch()

      const result = await prepare(counting())

      assert.strictEqual(result.status, 'prepared')
      assert(result.status === 'prepared')
      assert.sameMembers(seen, ['part:29', 'location:43'])
      assert.deepEqual(result.preparation.selected_lot_ids, LOTS)
      assert.deepEqual(result.preparation.remaining_lot_ids, [])
      const [row] = tables.manual_preparation!
      const [basis] = tables.manual_preparation_record_basis!
      assert.deepEqual(JSON.parse(String(row!.plan_bytes)), {
        ...STOCK_PLAN,
        // Its files are named for what this batch's basis holds.
        recordFiles: { basisDigest: sha256(basis!.basis_bytes as Buffer).toString('hex') },
      })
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
      const { counting, prepare, seen, tables } = await reviewedBatch()
      const first = await prepare(counting())
      seen.length = 0

      assert.deepEqual(await prepare(counting()), first)

      assert.lengthOf(seen, 0)
      assert.lengthOf(tables.manual_preparation!, 1)
    })

    test('of some lots says which are left', async () => {
      const { prepare, scope } = await reviewedBatch()

      const result = await prepare(targetReads(), 'one', {
        ...scope,
        selected_lot_ids: [LOTS[1]!],
      })

      assert(result.status === 'prepared')
      assert.deepEqual(result.preparation.remaining_lot_ids, [LOTS[0]])
      assert.lengthOf(result.preparation.effects, 1)
    })

    test('still being made, or stopped half way, is not made twice', async () => {
      const { counting, prepare, seen, tables } = await reviewedBatch()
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

  test('an answer kept with more reasons than are now shown at once is paged when read back', async () => {
    const pages = new Map<unknown, Buffer>()
    const damaged = new DecodeError('retained_bytes_corrupt')
    let broken = true
    const batch = fakeManualBatch({
      routes: [
        {
          match: 'INSERT INTO manual_preparation_issue_page',
          reply: ([id, , bytes]) => {
            if (broken) {
              throw damaged
            }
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

    // The preparation was kept, so this can't be answered as an attempt that saved nothing.
    await expect(batch.prepare()).rejects.toBe(damaged)
    broken = false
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
      const { prepare, tables } = await reviewedBatch()
      await prepare()
      Object.assign(tables.manual_preparation![0]!, change)

      await expect(prepare()).rejects.toMatchObject({ code: 'retained_preparation_corrupt' })
    }
  })

  test('a plan too large to approve is an issue naming what to choose fewer of', () => {
    const { plan } = newRecordsPlan({ lines: 1 })
    const many = <T>(item: T, length: number) => Array.from({ length }, () => item)
    const code = (changed: object) =>
      planCapacityIssue({ ...plan, ...changed } as EffectsPlan)?.code
    const evidence = (length: number, byteSize = '5') =>
      Array.from({ length }, (_, index) => ({
        ...plan.evidence[0]!,
        versionId: testId('d', index + 1),
        byteSize,
      }))

    assert.isNull(planCapacityIssue(STOCK_PLAN))
    assert.isNull(planCapacityIssue(plan as EffectsPlan))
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

  test('the effect limit is the plan version’s own, and the refusal names it', () => {
    const over = (version: 4 | 5, effects: number) => {
      const { plan } = newRecordsPlan({ version, lines: 1 })
      const [effect] = plan.effects
      return planCapacityIssue({
        ...plan,
        effects: Array.from({ length: effects }, () => effect),
      } as EffectsPlan)
    }

    assert.isNull(over(4, 100))
    assert.include(over(4, 101)!.message, ' 100 inventory effects')
    assert.isNull(over(5, 300))
    assert.include(over(5, 301)!.message, ' 300 inventory effects')
  })

  test('a preview larger than a preparation keeps is an issue, not a failed write', async () => {
    const { prepare } = await reviewedBatch()
    const result = await prepare()
    assert(result.status === 'prepared')
    assert.isNull(previewCapacityIssue(result))
    const [effect] = result.preparation.effects
    const effects = Array.from({ length: 31 }, () => ({
      ...effect!,
      stock_details: { notes: 'x'.repeat(8192) },
    }))

    const issue = previewCapacityIssue({
      ...result,
      preparation: { ...result.preparation, effects },
    })
    assert.strictEqual(issue?.code, 'preview_capacity')
  })

  test('another operator’s batch cannot be prepared', async () => {
    const { config, prepare } = await reviewedBatch()
    config.actorId = testId('a', 9)

    await expect(prepare()).rejects.toMatchObject({ code: 'not_found' })
  })
})
