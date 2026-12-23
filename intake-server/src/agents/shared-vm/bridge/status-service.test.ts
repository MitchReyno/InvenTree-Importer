import { assert, describe, test } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import {
  closePeer,
  connectServicePeer,
  GREETING_TIMEOUT_MS,
} from '#test/support/bridge-service-peer.ts'
import { MANUAL_WALL_START, manualClock, useClock } from '#test/support/clocks.ts'
import { STATUS_PROTOCOL, type StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { BridgePeers } from './peers.ts'
import { StatusService, type StatusServiceOptions } from './status-service.ts'

const VERSION = 'a'.repeat(32)
const OTHER_VERSION = 'b'.repeat(32)
const DEFAULT_FACT = { epoch: 'e'.repeat(32), generation: 3, version_id: VERSION }
const CLAUDE_SAVED = {
  provider: 'claude',
  state: 'saved',
  saved_at: '2025-12-31T00:00:00.000Z',
  version_id: VERSION,
  default: DEFAULT_FACT,
}
const CHECKED_AT = new Date(MANUAL_WALL_START).toISOString()
const DEADLINE_MS = 1_800

describe('status-service', () => {
  function setup(t: TestHooks, options?: StatusServiceOptions) {
    const time = manualClock()
    useClock(t, time.clock)
    const peers = new BridgePeers()
    // No wait for an absent peer, so its answer needs no time to pass.
    const service = new StatusService(peers, { deadlineMs: DEADLINE_MS, peerWaitMs: 0 }, options)

    const connect = (provider: StatusProvider) =>
      connectServicePeer(t, peers, service, { ready: STATUS_PROTOCOL, provider })

    return { time, peers, service, connect }
  }

  test('two connections per provider are admitted, and a closed one makes room', async (t) => {
    const { peers, connect } = setup(t)
    const first = await connect('claude')
    const second = await connect('claude')
    assert.isUndefined(first.refusal)
    assert.isUndefined(second.refusal)
    assert.strictEqual(first.idleTimeout, 0)

    const third = await connect('claude')
    assert.strictEqual(third.refusal, 'runner_capacity')
    assert.strictEqual(third.idleTimeout, GREETING_TIMEOUT_MS)
    // The refused connection is gone, and took no admitted one's place.
    assert.strictEqual(peers.size, 2)
    assert.isUndefined((await connect('codex')).refusal)

    await closePeer(first)
    assert.isUndefined((await connect('claude')).refusal)
  })

  test('a connection a read has borrowed still counts against the allowance', async (t) => {
    const { service, connect } = setup(t)
    const reading = await connect('claude')
    const read = service.providerStatus()
    await reading.guest.read()
    assert.isUndefined((await connect('claude')).refusal)

    assert.strictEqual((await connect('claude')).refusal, 'runner_capacity')

    await reading.guest.send({ provider_status: CLAUDE_SAVED })
    assert.strictEqual((await read).claude.state, 'saved')
  })

  test('an absent service reads outdated, then unreachable, then unavailable', async (t) => {
    const { service, connect } = setup(t)
    const unreachable = { state: 'unknown', reason: 'vm_unreachable' } as const
    const outdated = { state: 'unknown', reason: 'guest_outdated' } as const
    const unavailable = { state: 'unknown', reason: 'service_unavailable' } as const
    assert.deepEqual(await service.providerStatus(), { claude: unreachable, codex: unreachable })

    service.markOutdated('claude')
    assert.deepEqual(await service.providerStatus(), { claude: outdated, codex: unreachable })

    // A current connection clears the mark, so its going leaves the service only absent.
    const current = await connect('claude')
    const { guest } = await connect('codex')
    await closePeer(current)
    const read = service.providerStatus()
    await guest.read()
    await guest.send({ provider_status: { provider: 'codex', state: 'busy' } })
    assert.deepEqual((await read).claude, unavailable)
  })

  test('a read observes the default it was answered with, in the order it was sent', async (t) => {
    const observed: unknown[] = []
    const { service, connect } = setup(t, {
      beginObservation: (provider, method) => {
        observed.push(['begin', provider, method])
        return async (fact) => {
          observed.push(['record', fact])
        }
      },
    })
    const { guest } = await connect('claude')
    const read = service.providerStatus()
    // 100 ms of the deadline is kept for the answer to arrive.
    assert.deepEqual(await guest.read(), { status: true, within_ms: DEADLINE_MS - 100 })
    assert.deepEqual(observed, [['begin', 'claude', 'subscription']])

    await guest.send({ provider_status: CLAUDE_SAVED })

    assert.deepEqual((await read).claude, {
      state: 'saved',
      saved_at: '2025-12-31T00:00:00.000Z',
      checked_at: CHECKED_AT,
    })
    assert.deepEqual(observed.slice(1), [['record', DEFAULT_FACT]])
  })

  test('a read names the version in use, and a removed one asks no guest', async (t) => {
    const { service, connect } = setup(t, {
      selectVersion: async ({ provider }) => (provider === 'claude' ? OTHER_VERSION : null),
    })
    const claude = await connect('claude')
    const read = service.providerStatus()
    const request = await claude.guest.read()
    assert.strictEqual(request.version_id, OTHER_VERSION)
    await claude.guest.send({ provider_status: { ...CLAUDE_SAVED, version_id: OTHER_VERSION } })

    const { claude: saved, codex } = await read
    assert.strictEqual(saved.state === 'saved' && saved.version_id, OTHER_VERSION)
    assert.deepEqual(codex, {
      state: 'signed_out',
      refreshing: false,
      checked_at: CHECKED_AT,
      version_id: null,
    })
  })

  test("a Codex answer is dated by its check's age", async (t) => {
    const { service, connect } = setup(t)
    const { guest } = await connect('codex')
    const read = service.providerStatus()
    await guest.read()
    await guest.send({
      provider_status: {
        provider: 'codex',
        state: 'signed_in',
        age_ms: 5_000,
        refreshing: true,
        version_id: VERSION,
        default: DEFAULT_FACT,
      },
    })
    assert.deepEqual((await read).codex, {
      state: 'signed_in',
      checked_at: new Date(MANUAL_WALL_START - 5_000).toISOString(),
      refreshing: true,
    })
  })

  test('callers share a read in flight, unless Codex is asked alone', async (t) => {
    const { service, connect } = setup(t)
    const first = await connect('codex')
    const second = await connect('codex')
    const busy = { provider_status: { provider: 'codex', state: 'busy' } }
    const shared = [service.providerStatus(), service.providerStatus()]
    await first.guest.read()
    const alone = service.providerStatus(undefined, true)
    // Only the read asked alone reaches the second connection.
    await second.guest.read()
    await second.guest.send(busy)
    await first.guest.send(busy)
    for (const { codex } of await Promise.all([...shared, alone])) {
      assert.deepEqual(codex, { state: 'unknown', reason: 'busy' })
    }
    assert.strictEqual(first.guestSocket.readableLength, 0)
    assert.strictEqual(second.guestSocket.readableLength, 0)
  })

  test('a connection closed during its read is unavailable and gives its place back', async (t) => {
    const { service, connect } = setup(t)
    const peer = await connect('claude')
    const read = service.providerStatus()
    await peer.guest.read()
    await closePeer(peer)
    assert.deepEqual((await read).claude, { state: 'unknown', reason: 'service_unavailable' })
    assert.isUndefined((await connect('claude')).refusal)
    assert.isUndefined((await connect('claude')).refusal)
  })

  test('a read that runs out closes its connection', async (t) => {
    const { time, service, connect } = setup(t)
    const peer = await connect('claude')
    const read = service.providerStatus()
    await peer.guest.read()
    time.advance(DEADLINE_MS)
    assert.deepEqual((await read).claude, { state: 'unknown', reason: 'timeout' })
    assert.strictEqual(peer.socket.destroyed, true)
  })
})
