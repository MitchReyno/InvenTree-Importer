import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { offerGuest } from '#test/support/vm-lanes.ts'
import { freePort } from '@invimport/test-kit/io'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { AcceptedDeliveries } from './turns/native-turn.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('shared-vm-deliveries', () => {
  test('the guest reports every item the provider accepted, not only the last', () => {
    const accepted = new AcceptedDeliveries()
    assert.strictEqual(accepted.report(), undefined)
    // A lot group's items are numbered per turn across its lots; the provider took 1 and 3.
    accepted.accept(1n)
    accepted.accept(3n)
    accepted.accept(3n)
    assert.deepEqual(accepted.report(), ['1', '3'])
  })

  /** The real coordinator with one paired guest connection, ready for a turn. */
  async function pairedBridge(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'bench-deliveries-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
    testCleanup(t).after(() => bridge.close())
    // Greets once the turn starts it.
    const { greeted } = await offerGuest(t, { port, root }, 'claude-key', 'plain', {
      apiKeyProvider: 'claude',
      ready: protocol,
      reapProof: true,
      terminalProbe: true,
    })
    return { bridge, guest: greeted }
  }

  function driverContext(signal: AbortSignal): SessionDriverContext {
    return {
      identity: {
        attemptId: '00000000-0000-4000-8000-000000000001',
        turn: '1',
        lineage: '00000000-0000-4000-8000-000000000002',
      },
      manifest: {
        profile_id: 'shared-vm-agent/1',
        agent: { provider: 'claude', authentication: 'api_key', model: 'haiku' },
      } as unknown as SessionDriverContext['manifest'],
      cwd: '/unused',
      signal,
      recordChild: async () => {},
    }
  }

  /** A turn through the real coordinator, with the guest's frames scripted by `guest`. */
  async function deliveryTurn(t: TestHooks, guest: (frames: Frames) => Promise<void>) {
    const { bridge, guest: greeted } = await pairedBridge(t)
    // Two lots' items, numbered 1 and 2 by the group's turn, then nothing more.
    const given = [1n, 2n]
    const delivered: bigint[] = []
    const turn = {
      instructions: 'i',
      text: 't',
      tools: [],
      toolUrl: 'http://127.0.0.1:1/mcp',
      capability: 'c',
      nextDelivery: async () => {
        const seq = given.shift()
        return seq === undefined ? undefined : { text: 'item ' + seq, seq }
      },
      onDelivered: (seq: bigint) => delivered.push(seq),
    } as unknown as SessionTurn
    const running = bridge.driver(turn, driverContext(AbortSignal.timeout(10_000)))
    const { frames } = await greeted
    await frames.read()
    await guest(frames)
    await running
    return delivered
  }

  /** Takes both items as a provider would, then reports progress with `delivered`. */
  function takesBoth(delivered: unknown) {
    return async (frames: Frames) => {
      for (const _ of [1, 2]) {
        await frames.send({ nextDelivery: true })
        await frames.read()
      }
      await frames.send({ progress: true, delivered })
      assert.deepEqual(await frames.read(), { ok: true })
      await frames.send({ done: true })
    }
  }

  test('the coordinator acknowledges each item the guest reports, per lot', async (t) => {
    assert.deepEqual(await deliveryTurn(t, takesBoth(['1', '2'])), [1n, 2n])
  })

  test('the coordinator ignores an item it never gave', async (t) => {
    assert.deepEqual(await deliveryTurn(t, takesBoth(['2', '9'])), [2n])
  })

  test('an older guest reporting one item is still acknowledged', async (t) => {
    assert.deepEqual(await deliveryTurn(t, takesBoth('2')), [2n])
  })

  test('a turn stopped while its send waits at the Match gate sends nothing', async (t) => {
    const { bridge, guest } = await pairedBridge(t)
    const stop = new AbortController()
    const turn = {
      instructions: 'i',
      text: 't',
      tools: [],
      toolUrl: 'http://127.0.0.1:1/mcp',
      capability: 'c',
    } as unknown as SessionTurn
    const context = driverContext(stop.signal)
    // The operator stops the turn while the gate waits, then the gate lets the send through.
    let dispatched = false
    context.sendGate = async (send) => {
      stop.abort()
      await send()
      dispatched = true
    }
    const running = bridge.driver(turn, context)
    const { frames } = await guest
    await expect(running).rejects.toSatisfy(
      (value) => ((error: Error) => error.name === 'AbortError')(value) === true,
    )
    assert.strictEqual(dispatched, false)
    // The guest never receives a command.
    await expect(frames.read()).rejects.toThrow()
  })

  test('a peer lost while the send waits at the gate fails the turn as the VM being unavailable', async (t) => {
    const { bridge, guest } = await pairedBridge(t)
    const turn = {
      instructions: 'i',
      text: 't',
      tools: [],
      toolUrl: 'http://127.0.0.1:1/mcp',
      capability: 'c',
    } as unknown as SessionTurn
    const context = driverContext(AbortSignal.timeout(10_000))
    let dispatched = false
    context.sendGate = async (send) => {
      // The guest disconnects while the gate checks the database.
      const { socket } = await guest
      socket.destroy()
      await delay(200)
      await send()
      dispatched = true
    }
    await expect(bridge.driver(turn, context)).rejects.toSatisfy(
      (value) =>
        ((error: Error) => (error as { code?: string }).code === 'agent_vm_unavailable')(value) ===
        true,
    )
    assert.strictEqual(dispatched, false)
  })
})
