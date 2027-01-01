import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun, newRecordsRun } from '#test/support/effects-run.ts'
import { ownedProfile } from '#test/support/executor-run.ts'
import { ORIGIN, RUN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { executeRun, requireRunProfile, type ApplyDependencies } from './apply.service.ts'

useSystemClock()

/** Runs `started` with `changes`, each of which stops it before its first request. */
async function refused(
  { deps, tables }: Pick<Awaited<ReturnType<typeof effectsRun>>, 'deps' | 'tables'>,
  changes: Partial<ApplyDependencies>,
  code: string,
) {
  const profile = { ...deps.profile, origin: ORIGIN }
  await expect(executeRun({ ...deps, profile, ...changes }, RUN.runId)).rejects.toThrow(code)
  assert.lengthOf(tables.executor_supported_intent!, 0)
}

describe('apply.service', () => {
  test('a runner must be for the run’s own deployment', async () => {
    const run = await effectsRun(STOCK_PLAN)

    await refused(run, { profile: ownedProfile('http://127.0.0.1:1') }, 'apply_profile_mismatch')
    for (const change of [
      { targetId: testId('b', 9) },
      { contextId: testId('b', 9) },
      { kind: 'protected-read-only' as const },
      { kind: 'designated-inventree' as const },
    ]) {
      assert.throws(
        () => requireRunProfile({ ...ownedProfile(ORIGIN), ...change }, STOCK_PLAN, ORIGIN),
        'apply_profile_mismatch',
      )
    }
  })

  test('a designated server runs only a designated plan, and is the only one that does', () => {
    const owned = ownedProfile(ORIGIN)
    const designated = { ...owned, kind: 'designated-inventree' as const }
    const plan = { ...STOCK_PLAN, capability: 'inventree-effects/2' as const }

    requireRunProfile(designated, plan, ORIGIN)
    assert.throws(() => requireRunProfile(owned, plan, ORIGIN), 'apply_profile_mismatch')
  })

  test('nothing is asked while the runner stops, or has lost its claim, writer or gate', async () => {
    const run = await effectsRun(STOCK_PLAN)
    const fails = (code: string) => async () => {
      throw new Error(code)
    }

    await refused(run, { stopped: () => true }, 'apply_stopping')
    await refused(
      run,
      { gate: { ...run.deps.gate, requireClaim: fails('host_claim_missing') } },
      'host_claim_missing',
    )
    await refused(run, { writer: { check: fails('writer_lost') } }, 'writer_lost')
    await refused(
      run,
      { gate: { ...run.deps.gate, check: fails('apply_disabled') } },
      'apply_disabled',
    )
  })

  test('nothing is sent unless every approved file can be read', async () => {
    const run = await newRecordsRun({ makes: 'file' })
    const mediaStore = {
      read: async () => Buffer.from('another file'),
    } as unknown as ApplyDependencies['mediaStore']

    await refused(run, { mediaStore: undefined }, 'media_apply_capability_unavailable')
    await refused(run, { mediaStore }, 'approved_media_size_changed')
  })
})
