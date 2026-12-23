import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { duplexPair } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import type { LaneBinding } from '#/agents/shared-vm/lane-binding.ts'
import { sessionLeadInputManifest } from '#/processing/session-input.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { notedMedia } from '#test/support/noted-media.ts'
import { serveGuestTurn } from './guest-turn.ts'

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
})
