import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { LaneWaiter } from '#/agents/shared-vm/lane-offers.ts'
import { noConnection, TurnPeers } from './turn-peers.ts'

/** What a tool worker's supervisor greets with (`turns/guest-turn.ts`), before its route. */
const GREETING = {
  ready: protocol,
  reapProof: true,
  terminalProbe: true,
  builtinTools: true,
  evidenceFiles: true,
  evidenceRelease: 1,
  turnPolicy: true,
  claudeSubscription: false,
  codexSubscription: false,
  raw_output: true,
  turn_faults: 1,
}

const ROUTES = [
  [{ claudeSubscription: true }, 'claude', 'claude', 'subscription'],
  [{ codexSubscription: true }, 'codex', 'codex', 'subscription'],
  [{ apiKeyProvider: 'claude' }, 'claude-key', 'claude', 'api_key'],
  [{ apiKeyProvider: 'codex' }, 'codex-key', 'codex', 'api_key'],
] as const

function greeted(change: object) {
  const peers = new TurnPeers<object>()
  const peer = {}
  peers.greet(peer, { ...GREETING, ...change })
  return { peers, peer }
}

describe('turn-peers', () => {
  test('a guest serves the one route its greeting names', () => {
    for (const [flags, providerRoute] of ROUTES) {
      const { peers, peer } = greeted(flags)
      assert.strictEqual(peers.routeKey(peer), `${providerRoute}:tools`)
      for (const [, other, provider, authentication] of ROUTES) {
        const route = { kind: { provider, authentication }, providerRoute: other }
        assert.strictEqual(peers.serves(peer, route), other === providerRoute, other)
      }
    }
  })

  test('a greeting that names two routes, or an unknown provider, is refused', () => {
    for (const flags of [
      { claudeSubscription: true, codexSubscription: true },
      { claudeSubscription: true, apiKeyProvider: 'claude' },
      { codexSubscription: true, apiKeyProvider: 'claude' },
      { apiKeyProvider: 'other' },
      { apiKeyProvider: null },
    ]) {
      assert.throws(() => greeted(flags), 'runner_lane_mismatch', undefined, JSON.stringify(flags))
    }
  })

  test('a guest without one thing a turn needs is refused for that thing', () => {
    for (const [missing, refusal] of [
      [{ builtinTools: false }, 'runner_lane_mismatch'],
      [{ builtinTools: undefined }, 'runner_lane_mismatch'],
      [{ turnPolicy: undefined }, 'runner_turn_policy_unsupported'],
      [{ evidenceRelease: undefined }, 'runner_evidence_release_unsupported'],
      [{ evidenceRelease: 2 }, 'runner_evidence_release_unsupported'],
      [{ evidenceFiles: false }, 'runner_evidence_release_unsupported'],
      [{ ready: 'bench-agent-runner/0' }, 'runner_protocol_mismatch'],
    ] as const) {
      assert.throws(
        () => greeted({ claudeSubscription: true, ...missing }),
        refusal,
        undefined,
        JSON.stringify(missing),
      )
    }
  })

  test('a guest is bound only to the route and selector it was started for', () => {
    const version = 'a'.repeat(32)
    const lane = {
      selector: version,
      route: 'claude' as const,
      version_id: version,
      run_id: testId('5', 1),
      credential_missing: false,
    }
    const { peers, peer } = greeted({ claudeSubscription: true })
    const waiter = new LaneWaiter('claude:tools', version)
    assert.deepEqual(peers.boundLane(peer, lane, waiter), lane)

    const mismatch = 'runner_lane_mismatch'
    const other = new LaneWaiter('claude-key:tools', version)
    assert.throws(
      () => peers.boundLane(peer, lane, new LaneWaiter(waiter.route, 'probe')),
      mismatch,
    )
    assert.throws(() => peers.boundLane(peer, lane, other), mismatch)
    // Its lane says one route and its greeting's flags another.
    assert.throws(() => peers.boundLane(peer, { ...lane, route: 'claude-key' }, other), mismatch)
    assert.throws(() => peers.boundLane(peer, { ...lane, extra: 1 }, waiter), 'invalid_lane')
    // A greeting that names no route serves none.
    const routeless = greeted({})
    assert.throws(() => routeless.peers.boundLane(routeless.peer, lane, waiter), mismatch)
  })

  test('each optional ability is noted only when the greeting offers it', () => {
    const abilities = (change: object) => {
      const { peers, peer } = greeted({ claudeSubscription: true, ...change })
      return (['reap', 'probe', 'trailer', 'faults'] as const).filter((name) =>
        peers[name].has(peer),
      )
    }

    assert.deepEqual(abilities({}), ['reap', 'probe', 'trailer', 'faults'])
    assert.deepEqual(abilities({ reapProof: false }), ['probe', 'trailer', 'faults'])
    // A receipt is read by a probe, so a guest that takes none can't confirm a removal.
    assert.deepEqual(abilities({ terminalProbe: false }), ['trailer', 'faults'])
    assert.deepEqual(abilities({ raw_output: undefined }), ['reap', 'probe', 'faults'])
    assert.deepEqual(abilities({ turn_faults: 2 }), ['reap', 'probe', 'trailer'])
  })

  test('a turn without a connection waits only while its relay can still run turns', () => {
    const requeued = { relaySeen: true, startsFailed: false, greeted: false, busy: false }
    for (const wait of [
      requeued,
      { ...requeued, startsFailed: true, greeted: true },
      { ...requeued, startsFailed: true, busy: true },
    ]) {
      assert.instanceOf(noConnection(wait), SessionCapacityUnavailable, JSON.stringify(wait))
    }
    for (const wait of [
      { ...requeued, relaySeen: false },
      { ...requeued, startsFailed: true },
      { relaySeen: false, startsFailed: true, greeted: true, busy: false },
    ]) {
      const error = noConnection(wait)
      assert.instanceOf(error, NativeSessionError, JSON.stringify(wait))
      assert.strictEqual(error.message, 'agent_vm_unavailable')
    }
  })
})
