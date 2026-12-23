import { assert, describe, test } from 'vitest'
import type { AgentCatalogFailure } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import {
  closePeer,
  connectServicePeer,
  GREETING_TIMEOUT_MS,
} from '#test/support/bridge-service-peer.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { CATALOG_PROTOCOL } from '#/agents/shared-vm/model-catalog.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { CatalogService } from './catalog-service.ts'
import { BridgePeers } from './peers.ts'

const VERSION = 'a'.repeat(32)
const OTHER_VERSION = 'b'.repeat(32)
const READ_MS = 20_000

/** A guest's answer to a read with `versionId`. */
function listed(versionId: string) {
  return {
    model_catalog: { version_id: versionId, source: 'cli', cli_version: '2.1.319', raw: [] },
  }
}

describe('catalog-service', () => {
  function setup(t: TestHooks) {
    const time = manualClock()
    useClock(t, time.clock)
    const peers = new BridgePeers()
    const closing = new AbortController()
    // No wait for an absent peer, so its answer needs no time to pass.
    const service = new CatalogService(peers, { readMs: READ_MS, peerWaitMs: 0 }, closing)

    const connect = (provider: StatusProvider) =>
      connectServicePeer(t, peers, service, { ready: CATALOG_PROTOCOL, provider })

    return { time, closing, service, connect }
  }

  test('two connections per provider are admitted, a borrowed one included', async (t) => {
    const { service, connect } = setup(t)
    const first = await connect('claude')
    assert.isUndefined(first.refusal)
    assert.strictEqual(first.socket.timeout, 0)
    const read = service.modelCatalog('claude', VERSION)
    await first.guest.read()
    assert.isUndefined((await connect('claude')).refusal)

    const third = await connect('claude')
    assert.strictEqual(third.refusal, 'runner_capacity')
    assert.strictEqual(third.socket.timeout, GREETING_TIMEOUT_MS)
    assert.isUndefined((await connect('codex')).refusal)

    await closePeer(first)
    await read
    assert.isUndefined((await connect('claude')).refusal)
  })

  test('an absent service reads outdated, then unreachable, then unavailable', async (t) => {
    const { service, connect } = setup(t)
    const failure = (code: AgentCatalogFailure) => ({ kind: 'failure', failure: code }) as const
    assert.deepEqual(await service.modelCatalog('claude', VERSION), failure('vm_unreachable'))

    service.markOutdated('claude')
    assert.deepEqual(await service.modelCatalog('claude', VERSION), failure('guest_outdated'))
    assert.deepEqual(await service.modelCatalog('codex', VERSION), failure('vm_unreachable'))

    // A current connection clears the mark, so its going leaves the service only absent.
    const current = await connect('claude')
    await connect('codex')
    await closePeer(current)
    assert.deepEqual(await service.modelCatalog('claude', VERSION), failure('unavailable'))
  })

  test('a read sends the version and method, and its connection serves the next', async (t) => {
    const { service, connect } = setup(t)
    const { guest } = await connect('codex')
    for (const method of ['api_key', 'subscription'] as const) {
      const read = service.modelCatalog('codex', VERSION, undefined, method)
      assert.deepEqual(await guest.read(), {
        catalog: 'read',
        // 100 ms of the budget is kept for the answer to arrive.
        within_ms: READ_MS - 100,
        method,
        version_id: VERSION,
      })
      await guest.send(listed(VERSION))
      assert.deepEqual(await read, {
        kind: 'read',
        read: { versionId: VERSION, source: 'cli', cliVersion: '2.1.319', raw: [] },
      })
    }
  })

  test('a list read with another version, or of another shape, is malformed', async (t) => {
    const { service, connect } = setup(t)
    for (const answer of [listed(OTHER_VERSION), { unexpected: true }]) {
      const peer = await connect('claude')
      const read = service.modelCatalog('claude', VERSION)
      await peer.guest.read()
      await peer.guest.send(answer)
      assert.deepEqual(await read, { kind: 'failure', failure: 'malformed' })
      assert.strictEqual(peer.socket.destroyed, true)
    }
  })

  test('a connection closed during its read is unavailable', async (t) => {
    const { service, connect } = setup(t)
    const peer = await connect('claude')
    const read = service.modelCatalog('claude', VERSION)
    await peer.guest.read()
    await closePeer(peer)
    assert.deepEqual(await read, { kind: 'failure', failure: 'unavailable' })
  })

  test('a read ends as a timeout at its deadline and when the bridge closes', async (t) => {
    const { time, closing, service, connect } = setup(t)
    for (const end of [() => time.advance(READ_MS), () => closing.abort()]) {
      const peer = await connect('claude')
      const read = service.modelCatalog('claude', VERSION)
      await peer.guest.read()
      end()
      assert.deepEqual(await read, { kind: 'failure', failure: 'timeout' })
      assert.strictEqual(peer.socket.destroyed, true)
    }
  })
})
