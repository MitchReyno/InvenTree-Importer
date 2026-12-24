import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { fastClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  asksFaults,
  greetedGuest,
  pipeAgent,
  pipeCommand,
  pipeLane,
} from '#test/support/guest-pipe.ts'
import { stageLeadInputFixture } from '#test/support/processing-input.ts'

useSystemClock()

describe('a tool turn cancelled as its guest starts, before the guest reads its command', () => {
  const toolAgent = { provider: 'claude', isolated: true, reapProof: true } as const

  /** The turn's guest loses its coordinator first; then a probe asks for proof of its end. */
  async function probeAfterCancel(t: TestHooks, recorded: boolean) {
    const records = await mkdtemp(join(tmpdir(), 'guest-records-'))
    testCleanup(t).after(() => rm(records, { recursive: true, force: true }))
    const manifest = stageLeadInputFixture(pipeAgent)
    const command = { ...pipeCommand(), manifest }
    const turn = await greetedGuest(t, toolAgent)
    turn.coordinator.destroy()
    assert.match(await turn.served, /runner_disconnected/)
    // It never claimed a reap, so the VM-side launcher has no receipt to write.
    assert.deepEqual(await readdir(turn.root), [])
    if (recorded) {
      await writeFile(join(records, pipeLane.run_id + '.removed'), '')
    }
    const probe = await greetedGuest(t, {
      ...toolAgent,
      lane: { ...pipeLane, selector: 'probe', version_id: null },
      removalRecords: records,
    })
    await probe.frames.send({ inspectTerminal: command, requireReap: true, ...asksFaults })
    return probe.frames.read()
  }

  test("is confirmed ended from the keeper's removal record", async (t) => {
    assert.deepEqual(await probeAfterCancel(t, true), { terminalOutcome: 'worker_removed' })
  })

  test('stays unconfirmed without the record, as no receipt can come', async (t) => {
    useClock(t, fastClock(100))
    assert.deepEqual(await probeAfterCancel(t, false), {
      turn_refused: 'unconfirmed_worker_removal',
    })
  })
})
