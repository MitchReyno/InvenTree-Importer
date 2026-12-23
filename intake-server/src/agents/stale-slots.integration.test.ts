import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { offerGuest } from '#test/support/vm-lanes.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { triggeredLeads } from '#test/support/sessions.ts'
import { freePort } from '@invimport/test-kit/io'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'

useSystemClock()

describe('stale-slots', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const TOOL_GUEST_GREETING = {
    ready: protocol,
    reapProof: true,
    terminalProbe: true,
    builtinTools: true,
    evidenceFiles: true,
    evidenceRelease: 1,
    turnPolicy: true,
    claudeSubscription: true,
    providerStatus: true,
    claudeVersion: true,
    codexVersion: true,
    providerError: true,
    toolImages: true,
  }

  async function whenListening<T>(offer: () => Promise<T>) {
    const deadline = Date.now() + 60_000
    for (;;) {
      try {
        return await offer()
      } catch (error) {
        if (Date.now() > deadline) throw error
        await delay(200)
      }
    }
  }

  function offeredPeer(t: TestHooks, root: string, port: number) {
    return whenListening(() =>
      offerGuest(t, { port, root }, 'claude', 'tools', TOOL_GUEST_GREETING),
    )
  }

  async function heldSlot(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{
      attempt_id: string
      turn_child: string | null
      vm_command: string | null
    }>('SELECT attempt_id,turn_child,vm_command FROM agent_slot WHERE attempt_id IS NOT NULL')
    return rows.rows
  }

  test(
    'a turn cancelled while its VM command is being recorded sends nothing and frees its slot',
    { timeout: 120_000 },
    async (t) => {
      const root = await mkdtemp('/tmp/stale-record-')
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      testCleanup(t).after(() => fixture.dispose())
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          web: { public_pages: false, prefer_datasheets: false },
        }),
      )
      const capture = await fixture.seedCapture()
      const [{ attempt }] = await triggeredLeads(fixture, [capture.batch.id])
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
        protectedHosts: [],
      })
      testCleanup(t).after(() => bridge.close())
      const offered = await offeredPeer(t, root, port)
      let received = false
      void offered.greeted
        .then((guest) => guest.frames.read())
        .then(
          () => {
            received = true
          },
          () => undefined,
        )
      const control = new AbortController()
      const turn = runSessionTurn(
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
          drivers: {
            'shared-vm-agent/4': (sessionTurn, context) =>
              bridge.driver(sessionTurn, {
                ...context,
                // The worker is stopped while the record is being written.
                recordChild: async (child) => {
                  await context.recordChild!(child)
                  control.abort()
                  await delay(200)
                },
              }),
          },
        },
        attempt,
        control.signal,
      )
      // Before the fix this waited 45 s for a proof of a command that was never sent.
      const started = Date.now()
      assert.strictEqual(await turn, 'interrupted')
      assert.ok(Date.now() - started < 30_000)
      await delay(500)
      assert.strictEqual(received, false)
      assert.deepEqual(await heldSlot(fixture), [])
    },
  )
})
