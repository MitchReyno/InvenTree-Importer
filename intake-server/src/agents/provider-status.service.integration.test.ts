import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freePort } from '@invimport/test-kit/io'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { processingFixture } from '#test/support/processing.ts'
import { laneOffer, rawGuest } from '#test/support/vm-lanes.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { lastSignInFailures } from './failures/sign-in-failures.service.ts'

useSystemClock()

describe('provider-status', () => {
  test(
    'a VM turn the provider refused sign-in for, through the real session runner, is the last-session line',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await mkdtemp(join(tmpdir(), 'status-refusal-'))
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
      const offered = await laneOffer(t, { port, root }, 'claude', 'plain')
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
      const started = await offered.started
      own(async () => {
        started.socket.destroy()
      })
      const frames = await rawGuest(started, { providerStatus: true })
      await frames.read()
      await frames.send({
        provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
      })
      assert.strictEqual((await frames.read()).ok, true)
      await frames.send({
        failure: 'agent_login_required',
        provider_error: { kind: 'authentication_failed', result: null, http_status: 401 },
      })
      // Login required waits for the operator; its diagnostic keeps the provider's refusal.
      assert.strictEqual(await session, 'waiting_for_login')
      const lines = await lastSignInFailures(fixture.api.pool, fixture.config)
      assert.strictEqual(lines.claude?.attempt_id, attempt)
      assert.strictEqual(lines.codex, null)
    },
  )
})
