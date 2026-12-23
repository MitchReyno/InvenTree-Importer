import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import {
  CUTOVER,
  fakeExecutor,
  fenceTarget,
  journalCreate,
  MEDIA_PLAN,
  RUN,
  type FakeExecutor,
} from '#test/support/fake-executor.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { earlierEffectsPlan } from '#test/support/new-records-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { CutoverBlockedError, switchEffectsDeployment } from './cutover.service.ts'

useSystemClock()

type Creates = Parameters<typeof journalCreate>[2][]

/** A gate holding an activation, as a switch must see it. */
async function gate(t: TestHooks) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cutover-gate-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'activation.json'), '{}', { mode: 0o600 })
  await mkdir(join(root, 'witnesses'), { mode: 0o700 })
  return root
}

/** A fenced target whose earlier deployment has one run, its lines as `creates` say. */
async function fenced(t: TestHooks, creates: Creates = [], state: FakeExecutor = {}) {
  const claimRoot = state.claimRoot === undefined ? await gate(t) : state.claimRoot
  const db = fakeExecutor({ ...state, claimRoot })
  const { tables } = db
  fenceTarget(tables)
  creates.forEach((create, index) => {
    journalCreate(tables, testId('c', index + 1), create)
  })
  const run = (input: Partial<Parameters<typeof switchEffectsDeployment>[1]> = {}) =>
    switchEffectsDeployment(db.pool, {
      cutoverId: CUTOVER,
      activeDispatches: async () => [],
      ...input,
    })
  const blockers = async (input?: Parameters<typeof run>[0]) => {
    const error = await run(input).then(
      () => assert.fail('switched'),
      (refusal: unknown) => refusal,
    )
    assert.instanceOf(error, CutoverBlockedError)
    assert.lengthOf(tables.executor_effects_switch!, 0)
    return error.blockers
  }
  return { ...db, claimRoot, run, blockers }
}
const DONE: Creates = [{ id: testId('9', 1) }, { id: testId('9', 2), remotePk: '7102' }]
const about = (reason: string, runId: string | null = RUN.runId) => [{ runId, reason }]

describe('cutover.service', () => {
  test('a target whose earlier runs are done is switched once', async (t) => {
    const { run, tables } = await fenced(t, DONE)

    const first = await run()
    const again = await run()

    assert.deepEqual(first, { cutoverId: CUTOVER, retiredRunIds: [] })
    assert.deepEqual(again, first)
    assert.lengthOf(tables.executor_effects_switch!, 1)
  })

  describe('a run holds the switch back', () => {
    test('while it is queued, dispatched or has a line still to send', async (t) => {
      const queued = await fenced(t)
      const active = await fenced(t, DONE)
      const partial = await fenced(t, DONE.slice(0, 1))

      assert.deepEqual(await queued.blockers(), about('queued'))
      assert.deepEqual(
        await active.blockers({ activeDispatches: async () => [RUN.runId] }),
        about('dispatch_active'),
      )
      assert.deepEqual(await partial.blockers(), about('write_recovery_offered'))
    })

    test('while its attachment can still be repaired', async (t) => {
      const { blockers } = await fenced(t, DONE.slice(0, 1), { plan: MEDIA_PLAN })

      assert.deepEqual(await blockers(), about('write_recovery_offered'))
    })
  })

  test('a run whose create nothing can settle is retired, naming why', async (t) => {
    const lost: Creates = [{ id: testId('9', 1), certainty: 'unknown' }]
    const named: Creates = [
      { id: testId('9', 1), certainty: 'unknown', outcome: 'response', remotePk: '7101' },
    ]

    for (const [creates, reason] of [
      [lost, 'unattributable_unknown'],
      [named, 'unverifiable_unknown'],
    ] as const) {
      const { run, tables } = await fenced(t, [...creates])

      assert.deepEqual((await run()).retiredRunIds, [RUN.runId])
      assert.deepInclude(tables.executor_run_retirement![0], { run_id: RUN.runId, reason })
      // A repeat names it again, though it is no longer looked at.
      assert.deepEqual((await run()).retiredRunIds, [RUN.runId])
    }
  })

  test('an effects run is held back or retired by what its lost creates can still prove', async (t) => {
    const plan = earlierEffectsPlan()
    const partial = { status: 201, body: { pk: '8101' } }
    for (const [kind, reply, expected] of [
      // One named record can be checked, but the writes behind it would then be offered.
      ['create_part', partial, 'recovery_required'],
      ['create_part', 'drop', 'unattributable_unknown'],
      // The last write has nothing behind it, so a check of it can wait until after the switch.
      ['create_stock', { status: 201, body: { pk: '7102' } }, null],
    ] as const) {
      const run = await effectsRun(
        plan,
        ([method, sent, body]) =>
          method === 'sendSupported' &&
          sent === kind &&
          (kind === 'create_part' || String(body).includes(`"part":"${EXISTING_PART}"`))
            ? reply
            : undefined,
        { claimRoot: await gate(t) },
      )
      await run.apply()
      fenceTarget(run.tables)
      const cutover = { cutoverId: CUTOVER, activeDispatches: async () => [] }
      const switched = switchEffectsDeployment(run.pool, cutover)

      if (expected === 'recovery_required') {
        await expect(switched).rejects.toMatchObject({ blockers: about(expected) })
        continue
      }
      assert.deepEqual((await switched).retiredRunIds, expected ? [RUN.runId] : [])
      assert.deepEqual(
        run.tables.executor_run_retirement!.map((row) => row.reason),
        expected ? [expected] : [],
      )
    }
  })

  describe('the writer’s claim', () => {
    test('holds the switch back while it is held, or its directory cannot be seen', async (t) => {
      const held = await fenced(t, DONE)
      await mkdir(join(held.claimRoot!, 'writer'))
      const missing = await fenced(t, DONE, { claimRoot: join(held.claimRoot!, 'elsewhere') })

      assert.deepEqual(await held.blockers(), about('writer_claim_held', null))
      assert.deepEqual(await missing.blockers(), about('claim_location_unavailable', null))
    })

    test('must be located for a deployment that never registered it', async (t) => {
      const retained = [MEDIA_PLAN.deploymentId]
      const unbound = await fenced(t, DONE, { claimRoot: null, retained })
      // A writer registers its directory before it sends, so this one never ran.
      const never = await fenced(t, [], {
        claimRoot: null,
        approved: false,
        activeRun: null,
      })

      assert.deepEqual(await unbound.blockers(), about('claim_location_unbound', null))
      assert.strictEqual((await never.run()).cutoverId, CUTOVER)
    })

    test('is in the gate the caller names, whose witnesses the journal must know', async (t) => {
      const { run, claimRoot, tables } = await fenced(t, DONE)
      const intentId = testId('9', 9)
      const stray = join(claimRoot!, 'witnesses', `${intentId}.json`)

      await expect(run({ claimRoot: await gate(t) })).rejects.toThrow('claim_location_changed')
      await writeFile(stray, canonical({ intentId }), { mode: 0o600 })
      await expect(run({ claimRoot: claimRoot! })).rejects.toThrow(
        'claim_location_witnesses_refused',
      )
      assert.lengthOf(tables.executor_effects_switch!, 0)
      await rm(stray)
      assert.strictEqual((await run({ claimRoot: claimRoot! })).cutoverId, CUTOVER)
    })
  })

  test('every blocker is named at once, and an unknown cutover is refused', async (t) => {
    const { blockers, claimRoot, run } = await fenced(t)
    await mkdir(join(claimRoot!, 'writer'))

    assert.deepEqual(await blockers(), [...about('queued'), ...about('writer_claim_held', null)])
    await expect(run({ cutoverId: testId('6', 2) })).rejects.toThrow('cutover_missing')
  })
})
