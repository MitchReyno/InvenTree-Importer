import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { duplexPair } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import type { LaneBinding } from '#/agents/shared-vm/lane-binding.ts'
import { sessionLeadInputManifest } from '#/processing/session-input.ts'
import { fastClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { notedMedia } from '#test/support/noted-media.ts'
import { stageLeadInputFixture } from '#test/support/processing-input.ts'
import { serveGuestTurn, type GuestTurnOptions } from './guest-turn.ts'
import { INBOX_READ_FAILED, readInboxReply } from './turn-faults.ts'

useSystemClock()

describe('guest-turn', () => {
  const web = { public_pages: false, prefer_datasheets: false }
  const lane: LaneBinding = {
    selector: 'default',
    route: 'claude',
    version_id: 'f'.repeat(32),
    run_id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    credential_missing: false,
  }

  /** A valid command whose manifest is a lead input sealed for `profile`. */
  function leadCommand(profile: Parameters<typeof sessionLeadInputManifest>[2]) {
    const { capture, descriptor } = notedMedia()
    return {
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest: sessionLeadInputManifest(capture, descriptor, profile),
      text: 'Opening',
      instructions: 'Rules',
      tools: [],
      credential: { route: lane.route, version_id: lane.version_id, run_id: lane.run_id },
    }
  }

  test('a synthetic manifest is refused before the guest does anything, as a turn or a probe', async (t) => {
    const command = leadCommand({ id: 'synthetic-session/1', web })
    for (const isolated of [false, true]) {
      for (const packet of [command, { inspectTerminal: command }]) {
        const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
        testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
        await mkdir(join(root, 'sessions'))
        const [guest, coordinator] = duplexPair()
        const frames = new Frames(coordinator)
        const refused = serveGuestTurn(guest as unknown as TLSSocket, {
          provider: 'claude',
          isolated,
          reapProof: isolated,
          sessionsRoot: join(root, 'sessions'),
          reapPath: join(root, 'reap'),
          policyPath: join(root, 'policy.json'),
          lane,
          runNative: () => assert.fail('a provider was started'),
        }).then(
          () => 'served',
          (error: Error) => error.message,
        )
        assert.strictEqual((await frames.read()).ready, protocol)
        await frames.send(packet)
        assert.strictEqual(await refused, 'invalid_profile')
        assert.deepEqual(await readdir(root), ['sessions'])
        assert.deepEqual(await readdir(join(root, 'sessions')), [])
        guest.destroy()
        coordinator.destroy()
      }
    }
  })

  test('a provider turn runs its opening and sends the outcome as its last frame', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const [guest, coordinator] = duplexPair()
    const frames = new Frames(coordinator)
    const openings: { text: string; instructions: string }[] = []
    const served = serveGuestTurn(guest as unknown as TLSSocket, {
      provider: 'claude',
      isolated: false,
      reapProof: false,
      sessionsRoot: join(root, 'sessions'),
      reapPath: join(root, 'reap'),
      policyPath: join(root, 'policy.json'),
      lane,
      runNative: async (_context, opening) => {
        openings.push(opening)
      },
    })
    assert.strictEqual((await frames.read()).ready, protocol)
    await frames.send(
      leadCommand({
        id: 'shared-vm-agent/1',
        web,
        agent: { provider: 'claude', authentication: 'subscription', model: 'claude-test' },
        settingsRevision: '1',
      }),
    )
    assert.deepEqual(await frames.read(), { done: true })
    await served
    assert.deepEqual(
      openings.map(({ text, instructions }) => ({ text, instructions })),
      [{ text: 'Opening', instructions: 'Rules' }],
    )
    coordinator.destroy()
  })

  /** A guest on one end of a pipe, greeted, with the test as its coordinator on the other. */
  async function greetedGuest(t: TestHooks, options: Partial<GuestTurnOptions> = {}) {
    const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const [guest, coordinator] = duplexPair()
    testCleanup(t).after(() => {
      guest.destroy()
      coordinator.destroy()
    })
    const frames = new Frames(coordinator)
    const served = serveGuestTurn(guest as unknown as TLSSocket, {
      provider: 'claude',
      isolated: false,
      reapProof: false,
      sessionsRoot: join(root, 'sessions'),
      reapPath: join(root, 'reap'),
      policyPath: join(root, 'policy.json'),
      lane,
      runNative: () => assert.fail('a provider was started'),
      ...options,
    }).then(
      () => 'served',
      (error: Error) => {
        // guest-main.ts closes the connection of a guest that rejects.
        guest.destroy()
        return error.message
      },
    )
    const greeting = await frames.read()
    return { root, frames, coordinator, served, greeting }
  }

  const plainAgent = {
    provider: 'claude',
    authentication: 'subscription',
    model: 'claude-test',
  } as const

  function plainCommand() {
    return leadCommand({
      id: 'shared-vm-agent/1',
      web,
      agent: plainAgent,
      settingsRevision: '1',
    })
  }

  const asks = { turn_faults: 1 }

  test('a refused turn or probe says why by its code, only to a coordinator that asked', async (t) => {
    const command = plainCommand()
    const cases: [Record<string, unknown>, string][] = [
      [{ ...command, turn: '0' }, 'invalid_turn'],
      [{ ...command, manifest: { schema_version: 'private text' } }, 'invalid_manifest'],
      [leadCommand({ id: 'synthetic-session/1', web }), 'invalid_profile'],
      [{ ...command, text: 7 }, 'invalid_opening'],
      [
        { ...command, credential: { ...command.credential, version_id: 'e'.repeat(32) } },
        'credential_mismatch',
      ],
      [{ inspectTerminal: [] }, 'invalid_probe'],
      [{ inspectTerminal: command, requireReap: true }, 'reap_proof_unavailable'],
      [{ inspectTerminal: command }, 'turn_outcome_missing'],
    ]
    for (const [packet, code] of cases) {
      const asked = await greetedGuest(t)
      assert.strictEqual(asked.greeting.turn_faults, 1)
      await asked.frames.send({ ...packet, ...asks })
      assert.deepEqual(await asked.frames.read(), { turn_refused: code })
      assert.strictEqual(await asked.served, code)

      const older = await greetedGuest(t)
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
    await guest.frames.send({ ...plainCommand(), ...asks })
    assert.deepEqual(await guest.frames.read(), { nextDelivery: true })
    // A header over the guest's limit; its body is never sent.
    guest.coordinator.write(Buffer.from([0xff, 0xff, 0xff, 0xff]))
    assert.deepEqual(await guest.frames.read(), { turn_refused: 'runner_frame_limit' })
    assert.notStrictEqual(await guest.served, 'served')
  })

  test('asking for refusals leaves the recorded command as it was, so any later probe finds its turn', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const command = plainCommand()
    const turn = await greetedGuest(t, { sessionsRoot: root, runNative: async () => {} })
    await turn.frames.send({ ...command, ...asks })
    assert.deepEqual(await turn.frames.read(), { done: true })
    assert.strictEqual(await turn.served, 'served')
    for (const extra of [{}, asks]) {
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
    await guest.frames.send({ ...plainCommand(), ...asks })
    assert.deepEqual(await guest.frames.read(), { nextDelivery: true })
    await guest.frames.send(INBOX_READ_FAILED)
    assert.deepEqual(await guest.frames.read(), {
      failure: 'agent_turn_failed',
      cause: 'agent_delivery_failed',
    })
    assert.strictEqual(await guest.served, 'served')
  })

  describe('a tool turn cancelled as its guest starts, before the guest reads its command', () => {
    const toolAgent = { provider: 'claude', isolated: true, reapProof: true } as const

    /** The turn's guest loses its coordinator first; then a probe asks for proof of its end. */
    async function probeAfterCancel(t: TestHooks, recorded: boolean) {
      const records = await mkdtemp(join(tmpdir(), 'guest-records-'))
      testCleanup(t).after(() => rm(records, { recursive: true, force: true }))
      const manifest = stageLeadInputFixture(plainAgent)
      const command = { ...plainCommand(), manifest }
      const turn = await greetedGuest(t, toolAgent)
      turn.coordinator.destroy()
      assert.match(await turn.served, /runner_disconnected/)
      // It never claimed a reap, so the VM-side launcher has no receipt to write.
      assert.deepEqual(await readdir(turn.root), [])
      if (recorded) {
        await writeFile(join(records, lane.run_id + '.removed'), '')
      }
      const probe = await greetedGuest(t, {
        ...toolAgent,
        lane: { ...lane, selector: 'probe', version_id: null },
        removalRecords: records,
      })
      await probe.frames.send({ inspectTerminal: command, requireReap: true, ...asks })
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
})
