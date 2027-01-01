import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { duplexPair } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { pipeAgent, pipeCommand, pipeLane } from '#test/support/guest-pipe.ts'
import { stageLeadInputFixture } from '#test/support/processing-input.ts'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import { serveGuestTurn } from './guest-turn.ts'

useSystemClock()

describe('guest-turn', () => {
  const lane = pipeLane
  test('a manifest no guest runs is refused before the guest does anything, as a turn or a probe', async (t) => {
    const scripted = sessionPrincipal({ stage: 'examine' }).manifest
    const host = stageLeadInputFixture(pipeAgent, 'native-agent/3')
    for (const manifest of [scripted, host]) {
      const command = pipeCommand(manifest)
      for (const packet of [command, { inspectTerminal: command }]) {
        const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
        testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
        await mkdir(join(root, 'sessions'))
        const [guest, coordinator] = duplexPair()
        const frames = new Frames(coordinator)
        const refused = serveGuestTurn(guest as unknown as TLSSocket, {
          provider: 'claude',
          reapProof: true,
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
    await frames.send(pipeCommand())
    assert.deepEqual(await frames.read(), { done: true })
    await served
    assert.deepEqual(
      openings.map(({ text, instructions }) => ({ text, instructions })),
      [{ text: 'Opening', instructions: 'Rules' }],
    )
    coordinator.destroy()
  })
})
