import { assert, describe, test } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import {
  advanceUntilSettled,
  closePeer,
  connectServicePeer,
  GREETING_TIMEOUT_MS,
} from '#test/support/bridge-service-peer.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import {
  COMMAND_PROTOCOL,
  type CredentialCommand,
} from '#/agents/shared-vm/credentials/credential-command.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { CommandService, type CommandServiceOptions } from './command-service.ts'
import { BridgePeers } from './peers.ts'

const DEFAULT_FACT = { epoch: 'e'.repeat(32), generation: 3, version_id: null }
const LIST_TOKENS: CredentialCommand = { provider: 'claude', action: 'list', kind: 'token' }
const LIST_KEYS: CredentialCommand = { provider: 'claude', action: 'list', kind: 'key' }
const BUDGET_MS = 15_000

/** A guest's answer to a list command that found nothing. */
function noVersions(kind: 'token' | 'key') {
  return { provider: 'claude', outcome: 'versions', kind, default: DEFAULT_FACT, versions: [] }
}

describe('command-service', () => {
  function setup(t: TestHooks, options?: CommandServiceOptions) {
    const time = manualClock()
    useClock(t, time.clock)
    const peers = new BridgePeers()
    const closing = new AbortController()
    const service = new CommandService(peers, closing, options)

    const connect = (provider: StatusProvider) =>
      connectServicePeer(t, peers, service, { ready: COMMAND_PROTOCOL, provider })

    return { time, closing, service, connect }
  }

  test('two connections per provider are admitted, one lent to a command included', async (t) => {
    let available = 0
    const { service, connect } = setup(t, {
      commandAvailable: () => {
        available += 1
      },
    })
    const first = await connect('claude')
    assert.isUndefined(first.refusal)
    assert.strictEqual(first.socket.timeout, 0)
    const running = service.credentialCommand(LIST_TOKENS, BUDGET_MS)
    await first.guest.read()
    assert.isUndefined((await connect('claude')).refusal)
    assert.strictEqual(available, 2)

    const third = await connect('claude')
    assert.strictEqual(third.refusal, 'runner_capacity')
    assert.strictEqual(third.socket.timeout, GREETING_TIMEOUT_MS)
    assert.strictEqual(available, 2)
    assert.isUndefined((await connect('codex')).refusal)

    await closePeer(first)
    await running
    assert.isUndefined((await connect('claude')).refusal)
  })

  test('an absent service answers outdated, then unreachable, then unavailable', async (t) => {
    const { time, service, connect } = setup(t)
    const outcome = async () =>
      advanceUntilSettled(time, service.credentialCommand(LIST_TOKENS, BUDGET_MS))
    assert.deepEqual(await outcome(), { provider: 'claude', outcome: 'vm_unreachable' })

    service.markOutdated('claude')
    assert.deepEqual(await outcome(), { provider: 'claude', outcome: 'guest_outdated' })

    // A current connection clears the mark, so its going leaves the service only absent.
    const current = await connect('claude')
    await connect('codex')
    await closePeer(current)
    assert.deepEqual(await outcome(), { provider: 'claude', outcome: 'service_unavailable' })
  })

  test('a command observes the default it was answered with, for its own method', async (t) => {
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
    const sent = [
      { command: LIST_TOKENS, answer: noVersions('token'), method: 'subscription' },
      { command: LIST_KEYS, answer: noVersions('key'), method: 'api_key' },
    ]
    for (const { command, answer, method } of sent) {
      observed.length = 0
      const running = service.credentialCommand(command, BUDGET_MS)
      assert.deepEqual(await guest.read(), { credential_command: command })
      assert.deepEqual(observed, [['begin', 'claude', method]])
      await guest.send({ credential_answer: answer })
      assert.deepEqual<unknown>(await running, answer)
      assert.deepEqual(observed.slice(1), [['record', DEFAULT_FACT]])
    }
  })

  test('a second command for the provider is busy until the first ends', async (t) => {
    const { service, connect } = setup(t)
    const { guest } = await connect('claude')
    const first = service.credentialCommand(LIST_TOKENS, BUDGET_MS)
    await guest.read()
    assert.deepEqual(await service.credentialCommand(LIST_TOKENS, BUDGET_MS), {
      provider: 'claude',
      outcome: 'busy',
    })
    await guest.send({ credential_answer: noVersions('token') })
    await first

    const next = service.credentialCommand(LIST_TOKENS, BUDGET_MS)
    await guest.read()
    await guest.send({ credential_answer: noVersions('token') })
    assert.strictEqual((await next).outcome, 'versions')
  })

  test('a command past its deadline is not sent, and leaves its connection open', async (t) => {
    const { service, connect } = setup(t)
    const peer = await connect('claude')
    assert.deepEqual(await service.credentialCommand(LIST_TOKENS, 0), {
      provider: 'claude',
      outcome: 'service_unavailable',
    })
    assert.strictEqual(peer.socket.destroyed, false)
    assert.strictEqual(peer.guestSocket.readableLength, 0)
  })

  test('a connection closed after the send is lost', async (t) => {
    const { service, connect } = setup(t)
    const peer = await connect('claude')
    const running = service.credentialCommand(LIST_TOKENS, BUDGET_MS)
    await peer.guest.read()
    await closePeer(peer)
    assert.deepEqual(await running, { provider: 'claude', outcome: 'lost' })
  })

  test('a sent command ends as a timeout at its deadline and when the bridge closes', async (t) => {
    const { time, closing, service, connect } = setup(t)
    for (const end of [() => time.advance(BUDGET_MS), () => closing.abort()]) {
      const peer = await connect('claude')
      const running = service.credentialCommand(LIST_TOKENS, BUDGET_MS)
      await peer.guest.read()
      end()
      assert.deepEqual(await running, { provider: 'claude', outcome: 'timeout' })
      assert.strictEqual(peer.socket.destroyed, true)
    }
  })
})
