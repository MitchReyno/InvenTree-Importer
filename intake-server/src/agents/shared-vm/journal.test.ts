import { once, EventEmitter } from 'node:events'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { journalTurn } from '#/agents/shared-vm/journal.ts'

describe('journal', () => {
  test('an exact redelivery after a lost completion ACK returns the recorded outcome', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-journal-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    for (const outcome of [
      'done',
      'agent_login_required',
      'agent_turn_failed',
      'resume_unavailable',
    ] as const) {
      const path = join(root, outcome)
      assert.strictEqual(await journalTurn(path, { turn: 1 }, async () => outcome), outcome)
      assert.strictEqual(
        await journalTurn(path, { turn: 1 }, async () => assert.fail('executed twice')),
        outcome,
      )
      await expect(
        journalTurn(path, { turn: 2 }, async () => assert.fail('executed conflicting command')),
      ).rejects.toThrow(/requires_reconciliation/)
    }
  })

  test('a concurrent delivery and a restart after uncertain execution cannot launch again', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-journal-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'turn')
    const control = new EventEmitter()
    const started = once(control, 'started')
    const stop = once(control, 'stop')
    const launch = journalTurn(path, {}, async () => {
      control.emit('started')
      await stop
      throw new Error('guest_stopped')
    })
    await started
    await expect(
      journalTurn(path, {}, async () => assert.fail('duplicate launch')),
    ).rejects.toThrow(/requires_reconciliation/)
    control.emit('stop')
    await expect(launch).rejects.toThrow(/guest_stopped/)
    await expect(
      journalTurn(path, {}, async () => assert.fail('restart replayed an uncertain launch')),
    ).rejects.toThrow(/requires_reconciliation/)
  })

  test('disconnect during final progress leaves reconciliation required even if the provider maps it to failure', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-disconnect-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'turn')
    const abort = new AbortController()
    await expect(
      journalTurn(
        path,
        {},
        async () => {
          abort.abort()
          return 'agent_turn_failed'
        },
        abort.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await expect(journalTurn(path, {}, async () => assert.fail('replayed'))).rejects.toThrow(
      /requires_reconciliation/,
    )
  })

  test('a terminal probe never creates or completes a journal, and verifies the exact command', async (t) => {
    const { recordedOutcome } = await import('#/agents/shared-vm/journal.ts')
    const { readFile } = await import('node:fs/promises')
    const root = await mkdtemp(join(tmpdir(), 'turn-probe-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'journal')
    const command = { turn: '1', lineage: 'lineage', text: 'original' }
    await expect(recordedOutcome(path, command)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await journalTurn(path, command, async () => 'done')
    assert.strictEqual(await recordedOutcome(path, command), 'done')
    const bytes = await readFile(path)
    await expect(recordedOutcome(path, { ...command, text: 'changed' })).rejects.toThrow(
      /requires_reconciliation/,
    )
    assert.deepEqual(await readFile(path), bytes)
  })
})
