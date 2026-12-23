import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { CUTOVER, fenceTarget, journalCreate, RUN } from '#test/support/fake-executor.ts'
import { dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { requireVerifyOnlySwitched, switchManualEffectsDeployment } from './cutover.service.ts'

/** A finished run on a fenced target, whose dispatches are as given. */
async function fenced(t: TestHooks, dispatches: Parameters<typeof dispatchRow>[0][] = []) {
  const claimRoot = await realpath(await mkdtemp(join(tmpdir(), 'manual-cutover-')))
  testCleanup(t).after(() => rm(claimRoot, { recursive: true, force: true }))
  await writeFile(join(claimRoot, 'activation.json'), '{}', { mode: 0o600 })
  await mkdir(join(claimRoot, 'witnesses'), { mode: 0o700 })
  const run = fakeManualRun({
    claimRoot,
    dispatches: dispatches.map((given) => dispatchRow(given)),
  })
  journalCreate(run.tables, testId('c', 1), { id: testId('9', 1) })
  journalCreate(run.tables, testId('c', 2), { id: testId('9', 2), remotePk: '7102' })
  fenceTarget(run.tables)
  return { ...run, change: () => switchManualEffectsDeployment(run.pool, { cutoverId: CUTOVER }) }
}
const ACTIVE = { blockers: [{ runId: RUN.runId, reason: 'dispatch_active' }] }

describe('cutover.service', () => {
  test('a target switches once its dispatches are settled', async (t) => {
    const { change, tables } = await fenced(t, [{ state: 'finished' }])

    assert.deepEqual(await change(), { cutoverId: CUTOVER, retiredRunIds: [] })
    assert.lengthOf(tables.executor_effects_switch!, 1)
  })

  test('a dispatch that is running, or queued to write, holds the switch back', async (t) => {
    for (const state of ['running', 'queued']) {
      const { change, tables } = await fenced(t, [{ state }])

      await expect(change(), state).rejects.toMatchObject(ACTIVE)
      assert.lengthOf(tables.executor_effects_switch!, 0)
    }
  })

  test('a later dispatch decides, whatever the first one did', async (t) => {
    const settled = await fenced(t, [
      { state: 'interrupted', sequence: 1 },
      { state: 'finished', sequence: 2 },
    ])
    const active = await fenced(t, [
      { state: 'interrupted', sequence: 1 },
      { state: 'running', sequence: 2 },
    ])

    await settled.change()
    await expect(active.change()).rejects.toMatchObject(ACTIVE)
  })

  test('a queued dispatch whose selection cannot be trusted stops the switch', async (t) => {
    const altered = await fenced(t, [{ state: 'queued' }])
    altered.dispatches()[0]!.recovery_bytes = Buffer.from('["other"]')
    await expect(altered.change()).rejects.toThrow('retained_bytes_corrupt')

    const malformed = await fenced(t, [{ state: 'queued' }])
    const bytes = Buffer.from(canonical({ not: 'a list' }))
    Object.assign(malformed.dispatches()[0]!, {
      recovery_bytes: bytes,
      recovery_digest: sha256(bytes),
    })
    await expect(malformed.change()).rejects.toThrow('manual_dispatch_binding_mismatch')
  })

  test('a verify-only runner may serve only after its target has switched', async (t) => {
    const { change, plan, pool } = await fenced(t)
    const serve = (deploymentId: string) => requireVerifyOnlySwitched(pool, { deploymentId })
    const refused = 'verification_only_runner_not_switched'

    await expect(serve(plan.deploymentId)).rejects.toThrow(refused)
    await change()
    await serve(plan.deploymentId)
    await expect(serve(testId('b', 9))).rejects.toThrow(refused)
  })
})
