import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { pairedCertificates } from './support/vm-pairing.ts'
import { freePort } from './support/manual-process.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { AcceptedDeliveries } from '#/agents/shared-vm/native-turn.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'

test('the guest reports every item the provider accepted, not only the last', () => {
  const accepted = new AcceptedDeliveries()
  assert.equal(accepted.report(), undefined)
  // A lot group's items are numbered per turn across its lots; the provider took 1 and 3.
  accepted.accept(1n)
  accepted.accept(3n)
  accepted.accept(3n)
  assert.deepEqual(accepted.report(), ['1', '3'])
})

/** A turn through the real coordinator, with the guest's frames scripted by `guest`. */
async function deliveryTurn(t: TestContext, guest: (frames: Frames) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'bench-deliveries-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  const port = await freePort()
  const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
  t.after(() => bridge.close())
  const socket = connect({
    ...(await pairing(join(root, 'bench-guest'))),
    port,
    host: '127.0.0.1',
    servername: 'bench-coordinator',
  })
  t.after(() => socket.destroy())
  await once(socket, 'secureConnect')
  const frames = new Frames(socket)
  await frames.send({ ready: protocol, reapProof: true, terminalProbe: true })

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
  const context: SessionDriverContext = {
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
    signal: AbortSignal.timeout(10_000),
    recordChild: async () => {},
  }
  const running = bridge.driver(turn, context)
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
