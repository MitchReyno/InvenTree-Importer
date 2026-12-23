import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { fakeExecutor, RUN, STOCK_PLAN, type FakeExecutor } from '#test/support/fake-executor.ts'
import type { Row, Tables } from '#test/support/fake-tables.ts'
import { selectRecovery } from './authority.service.ts'
import {
  claimLocationVisible,
  cutoverWriterRefusal,
  fenceEffectsCutover,
  requireApprovalBuild,
  requireEarlierWriteOpen,
  requireWriterClaimLocation,
  writerClaimHeld,
} from './cutover-policy.service.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from './effects/effects-plan.ts'
import type { ExecutablePlan } from './media-plan.ts'

const STAGE = testId('b', 6)
const CUTOVER = testId('6', 1)
const { targetId, contextId } = STOCK_PLAN

const earlier: Row = {
  id: STOCK_PLAN.deploymentId,
  epoch: STOCK_PLAN.epoch,
  target_id: targetId,
  context_id: contextId,
  origin: 'http://127.0.0.1:4310',
  continuity: STOCK_PLAN.continuity,
  build: STOCK_PLAN.build,
  capability: STOCK_PLAN.capability,
}
const stage: Row = {
  ...earlier,
  id: STAGE,
  epoch: testId('b', 7),
  build: STAGE_EFFECTS_BUILD,
  capability: STAGE_EFFECTS_CAPABILITY,
}
/** What the policy reads of a plan for the stage deployment. */
const stagePlan = { targetId, build: STAGE_EFFECTS_BUILD, deploymentId: STAGE } as ExecutablePlan

const cutover = {
  id: CUTOVER,
  target_id: targetId,
  deployment_id: STAGE,
  build: STAGE_EFFECTS_BUILD,
  actor_id: RUN.actorId,
}
const switched = { cutover_id: CUTOVER, switched_at: '2026-01-01T00:00:00.000Z' }

/** A target with an earlier and a stage deployment, `fenced` or also `switched`. */
function target(step: 'open' | 'fenced' | 'switched', more: Tables = {}, state: FakeExecutor = {}) {
  return fakeExecutor({
    ...state,
    tables: {
      executor_deployment: [earlier, stage],
      executor_effects_cutover: step === 'open' ? [] : [cutover],
      executor_effects_switch: step === 'switched' ? [switched] : [],
      ...more,
    },
  })
}
const fence = { cutoverId: CUTOVER, targetId, deploymentId: STAGE, actorId: RUN.actorId }

async function gate(t: TestHooks) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cutover-gate-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('cutover-policy.service', () => {
  describe('fencing a target', () => {
    test('records its one cutover, and repeating it changes nothing', async () => {
      const { client, tables } = target('open')

      await fenceEffectsCutover(client, fence)
      assert.deepEqual(await fenceEffectsCutover(client, fence), { cutoverId: CUTOVER })

      assert.lengthOf(tables.executor_effects_cutover!, 1)
      assert.deepInclude(tables.executor_effects_cutover![0], {
        target_id: targetId,
        deployment_id: STAGE,
      })
      await expect(
        fenceEffectsCutover(client, { ...fence, cutoverId: testId('6', 2) }),
      ).rejects.toThrow('cutover_conflict')
    })

    test('needs a stage deployment on the target’s own context', async () => {
      for (const change of [
        { build: STOCK_PLAN.build },
        { capability: STOCK_PLAN.capability },
        { context_id: testId('b', 9) },
        { target_id: testId('b', 9) },
      ]) {
        const { client } = target('open', {
          executor_deployment: [earlier, { ...stage, ...change }],
        })
        await expect(fenceEffectsCutover(client, fence), JSON.stringify(change)).rejects.toThrow(
          'cutover_deployment_invalid',
        )
      }
      await expect(
        fenceEffectsCutover(target('open', { target: [] }).client, fence),
      ).rejects.toThrow('cutover_target_missing')
    })

    test('never moves the target to another inventory', async () => {
      const moved = { ...stage, origin: 'http://127.0.0.1:4311' }
      const { client, tables } = target('open', { executor_deployment: [earlier, moved] })

      await expect(fenceEffectsCutover(client, fence)).rejects.toThrow('cutover_inventory_mismatch')
      assert.lengthOf(tables.executor_effects_cutover!, 0)
    })
  })

  test('exactly one build may write, and the switch hands it over', async () => {
    const refusals = async (step: Parameters<typeof target>[0]) => {
      const { client } = target(step)
      return [
        await cutoverWriterRefusal(client, STOCK_PLAN),
        await cutoverWriterRefusal(client, stagePlan),
      ]
    }

    assert.deepEqual(await refusals('open'), [null, 'cutover_not_switched'])
    assert.deepEqual(await refusals('fenced'), [null, 'cutover_not_switched'])
    assert.deepEqual(await refusals('switched'), ['earlier_build_fenced', null])
  })

  test('a target with one deployment needs no cutover', async () => {
    const { client } = target('open', { executor_deployment: [stage] })

    assert.isNull(await cutoverWriterRefusal(client, stagePlan))
  })

  test('a switch to one stage deployment does not open another', async () => {
    const { client } = target('switched')

    assert.strictEqual(
      await cutoverWriterRefusal(client, { ...stagePlan, deploymentId: testId('b', 8) }),
      'cutover_not_switched',
    )
  })

  test('approvals stop for the earlier build at the fence, writes only at the switch', async () => {
    const [open, fenced, moved] = [target('open'), target('fenced'), target('switched')]

    await requireApprovalBuild(open.client, STOCK_PLAN)
    await expect(requireApprovalBuild(fenced.client, STOCK_PLAN)).rejects.toThrow(
      'earlier_build_fenced',
    )
    await expect(requireApprovalBuild(fenced.client, stagePlan)).rejects.toThrow(
      'cutover_not_switched',
    )
    await requireApprovalBuild(moved.client, stagePlan)

    await requireEarlierWriteOpen(fenced.client, STOCK_PLAN)
    await expect(requireEarlierWriteOpen(moved.client, STOCK_PLAN)).rejects.toThrow(
      'earlier_build_fenced',
    )
    await expect(
      selectRecovery(moved.client, RUN.runId, testId('c', 1), RUN.actorId),
    ).rejects.toThrow('earlier_build_fenced')
  })

  describe('the writers’ claim directory', () => {
    test('is the first writer’s gate, and no other is accepted after it', async (t) => {
      const [first, second] = [await gate(t), await gate(t)]
      const { client, tables } = target('open')

      await requireWriterClaimLocation(client, STOCK_PLAN, first)
      await requireWriterClaimLocation(client, STOCK_PLAN, first)

      assert.deepEqual(tables.executor_target_claim, [{ target_id: targetId, claim_root: first }])
      await expect(requireWriterClaimLocation(client, STOCK_PLAN, second)).rejects.toThrow(
        'writer_claim_location_mismatch',
      )
    })

    test('is never bound by writing while the target has a retained deployment', async (t) => {
      const root = await gate(t)
      const { client, tables } = target('open', {}, { retained: [STOCK_PLAN.deploymentId] })

      await expect(requireWriterClaimLocation(client, STOCK_PLAN, root)).rejects.toThrow(
        'claim_location_unbound',
      )
      assert.lengthOf(tables.executor_target_claim!, 0)
    })

    test('is visible only as itself, with an activation', async (t) => {
      const root = await gate(t)

      assert.isFalse(await claimLocationVisible(root))
      await writeFile(join(root, 'activation.json'), '{}')
      assert.isTrue(await claimLocationVisible(root))
      await symlink(root, join(root, 'alias'))
      assert.isFalse(await claimLocationVisible(join(root, 'alias')))
      assert.isFalse(await claimLocationVisible(join(root, 'missing')))
    })

    test('is held while its writer directory is there', async (t) => {
      const root = await gate(t)

      assert.isFalse(await writerClaimHeld(root))
      await mkdir(join(root, 'writer'))
      assert.isTrue(await writerClaimHeld(root))
    })

    test('is not taken as absent when it cannot be looked at', async (t) => {
      const root = await gate(t)
      const file = join(root, 'activation.json')
      await writeFile(file, '{}')

      await expect(writerClaimHeld(file)).rejects.toMatchObject({ code: 'ENOTDIR' })
      await expect(claimLocationVisible(join(file, 'gate'))).rejects.toMatchObject({
        code: 'ENOTDIR',
      })
    })
  })
})
