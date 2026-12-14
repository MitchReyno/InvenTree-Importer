import { once } from 'node:events'
import { beforeEach, test, type TestContext, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { commandDigest, journalTurnEnd } from '#/agents/shared-vm/journal.ts'
import { detailClock, pollClock } from '#test/support/detail-clock.ts'
import { FIXTURES, PACKAGE_ROOT } from '#test/support/paths.ts'
import { testScope } from '#test/support/test-scope.ts'
import {
  command,
  memoryKill,
  outcomeAlone,
  claude,
  journalRoot,
  probedUntilAbandoned,
  replayed,
  recovered,
  entries,
} from '#test/support/journal-reads.ts'

describe('journal', () => {
  // Every test reads records on one controlled clock: a detail read's timer never runs, so a read
  // ends by its own I/O, never by racing a live 200 ms timer. Entry waits keep their own timers.
  // The probe's poll is held to the test too (`pollClock`), and a probe's signal ends only when a
  // test aborts it, so no answer depends on a live timer.
  let polls: ReturnType<typeof pollClock>

  beforeEach((t) => {
    const context = t as TestContext
    const clocks = testScope(context)
    detailClock(context, clocks)
    polls = pollClock(context, clocks)
  })

  test('the deployment scripts load the journal with Node type stripping and read an entry with detail', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurnEnd(path, command, async () => memoryKill, { envelope: claude })
    // As guest-restart.sh and journal-recovery.sh run it: plain Node, no loader.
    const program = `
      import { journalTurn } from "./src/agents/shared-vm/journal.ts";
      const replayed = async () => { throw Error("attempt to replay completed turn"); };
      process.stdout.write(await journalTurn(process.argv[1], JSON.parse(process.argv[2]), replayed));
    `
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', program, path, JSON.stringify(command)],
      { cwd: PACKAGE_ROOT },
    )
    assert.equal(stdout, 'agent_turn_failed')
  })

  /**
   * Runs the journal writer fixture (`fixtures/journal-writer.ts`) until it reaches `stop`, then
   * kills it with SIGKILL, as `docker rm -f` stops a tool supervisor whose relay connection closed.
   */
  async function killedAt(path: string, stop: 'outcome' | 'detail' | 'renamed') {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(FIXTURES, 'journal-writer.ts'), path, JSON.stringify(command), stop],
      { stdio: ['ignore', 'pipe', 'inherit'], cwd: PACKAGE_ROOT },
    )
    const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
    try {
      let announced = ''
      for await (const chunk of child.stdout) {
        announced += String(chunk)
        if (announced.includes('\n')) {
          break
        }
      }
      assert.equal(announced, stop + '\n')
      assert.equal(child.kill('SIGKILL'), true, 'the writer was still running at its step')
      // Killed, not exited on its own: only a kill tests the forced teardown.
      assert.deepEqual(await exited, [null, 'SIGKILL'])
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await exited
    }
  }

  test('a guest killed before it renames the record leaves a complete entry without one', async (t) => {
    const { root, path } = await journalRoot(t)
    await killedAt(path, 'detail')
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\nagent_turn_failed\n')
    assert.deepEqual(await entries(root), ['attempt-1'])
    // The outcome is recovered; only the cause is lost.
    assert.deepEqual(await recovered(path), { probe: outcomeAlone, replay: outcomeAlone })
  })

  test('a guest killed after the rename, before the directory sync, leaves its record readable', async (t) => {
    const { root, path } = await journalRoot(t)
    await killedAt(path, 'renamed')
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\nagent_turn_failed\n')
    assert.deepEqual(await entries(root), ['attempt-1', 'attempt-1.detail'])
    // The record's bytes were synced before the rename, so the next peer recovers the cause.
    assert.deepEqual(await recovered(path), { probe: memoryKill, replay: memoryKill })
  })

  test('a guest killed before its outcome line is submitted leaves the entry for reconciliation', async (t) => {
    const { path } = await journalRoot(t)
    await killedAt(path, 'outcome')
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\n')
    await assert.rejects(probedUntilAbandoned(polls, path), /turn_requires_reconciliation/)
    await assert.rejects(replayed(path), /turn_requires_reconciliation/)
  })
})
