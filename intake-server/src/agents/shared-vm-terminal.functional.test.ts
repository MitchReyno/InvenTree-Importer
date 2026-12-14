import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { offerGuest } from '#test/support/vm-lanes.ts'
import { lotSession } from '#test/support/sessions.ts'
import { freePort } from '@invimport/test-kit/io'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { journalTurn, recordedEnd } from '#/agents/shared-vm/journal.ts'
import { probeAnswer } from '#/agents/shared-vm/turn-end.ts'
import { describe } from 'node:test'

describe('shared-vm-terminal', () => {
  test(
    'a replacement paired peer resolves a lost terminal ACK without a second provider start',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await mkdtemp(join(tmpdir(), 'bench-probe-'))
      own(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
      own(() => fixture.dispose())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
      own(async () => {
        bridge.close()
      })
      const capture = await fixture.seedCapture()
      const { attempt } = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: {
          id: 'shared-vm-agent/1',
          agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          settingsRevision: '1',
        },
      })
      // TODO(#711): the peers are unowned, so an early failure leaves them open.
      const session = ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: { 'shared-vm-agent/1': bridge.driver },
          },
          attempt,
          AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        ),
      )
      // A guest offered on its own lane, which greets once the turn or probe starts it.
      const peer = (terminalProbe = true) =>
        offerGuest(t, { port, root }, 'claude', 'plain', {
          ready: protocol,
          claudeSubscription: true,
          terminalProbe,
        })
      const first = await (await peer()).greeted
      const command = await first.frames.read()
      let starts = 0
      const path = join(root, 'journal')
      await journalTurn(path, command, async () => {
        starts++
        await first.frames.send({
          provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
        })
        assert.equal((await first.frames.read()).ok, true)
        return 'done'
      })
      // A guest that can't answer probes is never asked; the probe starts another.
      const legacy = await peer(false)
      first.socket.destroy()
      const dropped = await (await peer()).greeted
      t.after(() => legacy.lane.destroy())
      // The journal is durable but the first probe disconnects before delivering its answer. Each
      // probe carries the time it has left (coordinator.ts, probeTerminal).
      const { deadline_ms: firstLeft, ...firstProbe } = await dropped.frames.read()
      assert.deepEqual(firstProbe, { inspectTerminal: command })
      const replacement = await peer()
      dropped.socket.destroy()
      const next = await Promise.race([
        replacement.greeted,
        session.then((result) => assert.fail(`session settled before the retry: ${result}`)),
      ])
      const { deadline_ms: left, ...probe } = await next.frames.read()
      assert.deepEqual(probe, { inspectTerminal: command })
      // A retry keeps the first probe's deadline rather than starting its own.
      assert.ok(typeof firstLeft === 'number' && firstLeft <= 45_000, String(firstLeft))
      assert.ok(typeof left === 'number' && left > 0 && left <= firstLeft, String(left))
      await next.frames.send(probeAnswer(await recordedEnd(path, command)))
      assert.equal(await session, 'finished')
      assert.equal(starts, 1)
      const persisted = await fixture.db.pool.query(
        `SELECT session_state, EXISTS (SELECT 1 FROM agent_slot WHERE attempt_id=$1) AS held
       FROM agent_session WHERE attempt_id=$1`,
        [attempt],
      )
      assert.deepEqual(persisted.rows, [{ session_state: 'finished', held: false }])
      next.socket.destroy()
    },
  )

  for (const [reported, retained] of [
    [
      { kind: 'invalid_request', result: 'error_during_execution', http_status: null },
      { kind: 'invalid_request', result: 'error_during_execution', http_status: null },
    ],
    [
      { kind: 'not_a_listed_kind', result: 'API Error: secret', http_status: 7, extra: 'x' },
      { kind: 'unknown', result: null, http_status: null },
    ],
  ] as const) {
    test(
      `the guest's provider error is retained from the fixed list (${reported.kind})`,
      { timeout: 60000 },
      async (t) => {
        const own = ownedResources(t)
        const root = await mkdtemp(join(tmpdir(), 'bench-provider-error-'))
        own(() => rm(root, { recursive: true, force: true }))
        await pairedCertificates(root)
        const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
        own(() => fixture.dispose())
        const port = await freePort()
        const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
        own(async () => {
          bridge.close()
        })
        const capture = await fixture.seedCapture()
        const { attempt } = await lotSession(fixture, capture, capture.packetA, {
          state: 'queued',
          profile: {
            id: 'shared-vm-agent/1',
            agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
            settingsRevision: '1',
          },
        })
        const session = ownedTask(own, (signal) =>
          runSessionTurn(
            {
              pool: fixture.runner.pool,
              config: fixture.config,
              host: {
                stateRoot: root,
                env: {},
                claudeExecutable: '/unused',
                codexExecutable: '/unused',
              },
              toolUrl: 'http://127.0.0.1:1',
              drivers: { 'shared-vm-agent/1': bridge.driver },
            },
            attempt,
            AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          ),
        )
        const offered = await offerGuest(t, { port, root }, 'claude', 'plain', {
          ready: protocol,
          claudeSubscription: true,
        })
        const { frames, socket } = await offered.greeted
        own(async () => {
          socket.destroy()
        })
        await frames.read()
        await frames.send({
          provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
        })
        assert.equal((await frames.read()).ok, true)
        await frames.send({
          failure: 'agent_turn_failed',
          provider_error: reported,
          cause: reported.kind === 'invalid_request' ? 'agent_protocol_invalid' : 'agent_unknown',
        })
        assert.equal(await session, 'failed')
        const failure = await fixture.db.pool.query(
          'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
          [attempt],
        )
        assert.equal(failure.rows[0].diagnostic.code, 'agent_turn_failed')
        assert.deepEqual(failure.rows[0].diagnostic.provider_error, retained)
        // The guest's specific code is kept as a cause.
        assert.equal(
          failure.rows[0].diagnostic.causes[0]?.code,
          reported.kind === 'invalid_request' ? 'agent_protocol_invalid' : 'agent_unknown',
        )
      },
    )
  }
})
