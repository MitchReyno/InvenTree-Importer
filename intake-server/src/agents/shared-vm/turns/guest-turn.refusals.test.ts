import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { asksFaults, greetedGuest, pipeCommand, pipeLane } from '#test/support/guest-pipe.ts'
import { notedMedia } from '#test/support/noted-media.ts'
import { sessionLeadInputManifest } from '#/processing/session-input.ts'
import type { GuestTurnOptions } from './guest-turn.ts'
import { INBOX_READ_FAILED, readInboxReply } from './turn-faults.ts'

useSystemClock()

describe('guest-turn refusals', () => {
  const web = { public_pages: false, prefer_datasheets: false }

  test('a refused turn or probe says why by its code, only to a coordinator that asked', async (t) => {
    const command = pipeCommand()
    const probeLane = { ...pipeLane, selector: 'probe' } as const
    const { capture, descriptor } = notedMedia()
    const synthetic = sessionLeadInputManifest(capture, descriptor, {
      id: 'synthetic-session/1',
      web,
    })
    const cases: [Record<string, unknown>, string, Partial<GuestTurnOptions>?][] = [
      [{ ...command, turn: '0' }, 'invalid_turn'],
      [{ ...command, manifest: { schema_version: 'private text' } }, 'invalid_manifest'],
      [pipeCommand(synthetic), 'invalid_profile'],
      [{ ...command, text: 7 }, 'invalid_opening'],
      [
        { ...command, credential: { ...command.credential, version_id: 'e'.repeat(32) } },
        'credential_mismatch',
      ],
      [command, 'credential_mismatch', { lane: probeLane }],
      [
        { inspectTerminal: { ...command, credential: { ...command.credential, route: 'codex' } } },
        'credential_mismatch',
        { lane: probeLane },
      ],
      [command, 'wrong_guest_route', { provider: 'codex' }],
      [{ ...command, evidenceRelease: undefined }, 'runner_evidence_release_unsupported'],
      [{ ...command, protected_hosts: undefined }, 'invalid_turn'],
      [{ inspectTerminal: [] }, 'invalid_probe'],
      [{ inspectTerminal: command, requireReap: true }, 'reap_proof_unavailable'],
      [{ inspectTerminal: command }, 'turn_outcome_missing'],
    ]
    for (const [packet, code, options] of cases) {
      const asked = await greetedGuest(t, options)
      assert.strictEqual(asked.greeting.turn_faults, 1)
      await asked.frames.send({ ...packet, ...asksFaults })
      assert.deepEqual(await asked.frames.read(), { turn_refused: code })
      assert.strictEqual(await asked.served, code)

      const older = await greetedGuest(t, options)
      await older.frames.send(packet)
      assert.strictEqual(await older.served, code)
      await expect(older.frames.read(), code).rejects.toThrow(/runner_disconnected/)
    }
  })

  test("a turn ended by a frame it can't take names that frame, not the abort it caused", async (t) => {
    const guest = await greetedGuest(t, {
      runNative: async (_context, _opening, request) => {
        await request({ nextDelivery: true })
      },
    })
    await guest.frames.send({ ...pipeCommand(), ...asksFaults })
    assert.deepEqual(await guest.frames.read(), { nextDelivery: true })
    // A header over the guest's limit; its body is never sent.
    guest.coordinator.write(Buffer.from([0xff, 0xff, 0xff, 0xff]))
    assert.deepEqual(await guest.frames.read(), { turn_refused: 'runner_frame_limit' })
    assert.notStrictEqual(await guest.served, 'served')
  })

  test('asking for refusals leaves the recorded command as it was, so any later probe finds its turn', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const command = pipeCommand()
    const turn = await greetedGuest(t, { sessionsRoot: root, runNative: async () => {} })
    await turn.frames.send({ ...command, ...asksFaults })
    assert.deepEqual(await turn.frames.read(), { done: true })
    assert.strictEqual(await turn.served, 'served')
    for (const extra of [{}, asksFaults]) {
      const probe = await greetedGuest(t, { sessionsRoot: root })
      await probe.frames.send({ inspectTerminal: command, ...extra })
      assert.deepEqual(await probe.frames.read(), { terminalOutcome: 'done' })
      assert.strictEqual(await probe.served, 'served')
    }
  })

  test('a failed inbox read ends the turn as a delivery failure and records its outcome', async (t) => {
    const guest = await greetedGuest(t, {
      runNative: async (_context, _opening, request) => {
        readInboxReply(await request({ nextDelivery: true }))
      },
    })
    await guest.frames.send({ ...pipeCommand(), ...asksFaults })
    assert.deepEqual(await guest.frames.read(), { nextDelivery: true })
    await guest.frames.send(INBOX_READ_FAILED)
    assert.deepEqual(await guest.frames.read(), {
      failure: 'agent_turn_failed',
      cause: 'agent_delivery_failed',
    })
    assert.strictEqual(await guest.served, 'served')
  })
})
