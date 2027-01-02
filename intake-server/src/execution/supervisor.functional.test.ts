import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { hostClaimed, readRun, sentSince, startedDispatch } from '#test/support/manual-dispatch.ts'
import { appliedRound, sendFiles } from '#test/support/record-files-pass.ts'
import { APPLY_NOT_STARTED, startApply, startRecordFiles } from './supervisor.ts'

useSystemClock()

/** The runner's pass with the real apply child. */
const CHILD = { start: startRecordFiles }

describe('supervisor', () => {
  test('a child sends a settled round’s provenance files, then gives the claim back', async () => {
    const fixture = await manualFixture()
    onTestFinished(() => fixture.dispose())
    const { runId } = await appliedRound(fixture, { lots: ['a', 'b'] })

    await sendFiles(fixture, CHILD)

    const { record_files, state } = await readRun(fixture, runId)
    assert.deepInclude(record_files, { ended: 'done', attached: 2 })
    assert.strictEqual(state, 'settled_complete')
    assert.isFalse(hostClaimed(fixture))
  })

  test('a child told to stop gives way, and one that has ended can be told too', async () => {
    const fixture = await manualFixture()
    onTestFinished(() => fixture.dispose())
    const { runId } = await appliedRound(fixture, { lots: ['a', 'b'] })
    let child: Awaited<ReturnType<typeof startRecordFiles>> | undefined
    const start = async (input: Parameters<typeof startRecordFiles>[0]) => {
      // Queued first, so the pass's first look finds it while the child is still starting.
      await startedDispatch(fixture)
      child = await startRecordFiles(input)
      return child
    }

    await sendFiles(fixture, { start })

    assert.deepEqual(await child!.stop(), { ended: 'gave_way' })
    assert.strictEqual((await readRun(fixture, runId)).record_files!.state, 'queued')
    assert.isFalse(hostClaimed(fixture))
  })

  test('a child whose dispatch was settled before it had the writer sends nothing', async () => {
    const fixture = await manualFixture()
    onTestFinished(() => fixture.dispose())
    const dispatch = await startedDispatch(fixture)
    const { dispatchId } = dispatch
    const { applyDatabaseUrl: databaseUrl, gateRoot, profile } = fixture.runnerConfig

    const child = await startApply({
      databaseUrl,
      gateRoot,
      profile,
      runId: dispatch.runId,
      recoveryIds: [],
      dispatchId,
    })

    await expect(child.completed).rejects.toThrow('apply_')
    assert.deepEqual(await sentSince(fixture, dispatch), [])
    assert.isFalse(hostClaimed(fixture))
  })

  test('a start called off before its child is forked gives the claim back', async () => {
    const fixture = await manualFixture()
    onTestFinished(() => fixture.dispose())
    const { runId } = await startedDispatch(fixture)
    const { applyDatabaseUrl: databaseUrl, gateRoot, profile } = fixture.runnerConfig
    const input = { databaseUrl, gateRoot, profile, runId, recoveryIds: [] }

    await expect(startApply(input, AbortSignal.abort())).rejects.toThrow(APPLY_NOT_STARTED)

    assert.isFalse(hostClaimed(fixture))
  })
})
