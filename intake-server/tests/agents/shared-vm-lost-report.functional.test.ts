// A VM turn whose final report is lost settles from the journal probe's answer: the runner and
// bridge run in this process against real PostgreSQL, and inline TLS peers stand in for the guest
// and the replacement prober, so no worker process starts.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { processingFixture } from '#test/support/processing.ts'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { guestGreeting } from '#test/support/vm-hops.ts'
import { offerGuest } from '#test/support/vm-lanes.ts'
import { lotSession } from '#test/support/sessions.ts'
import { testScope } from '#test/support/test-scope.ts'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { describe } from 'node:test'

describe('shared-vm-lost-report', () => {
  /**
   * The plain route (`shared-vm-agent/1`) and the tool route (`shared-vm-agent/3`), each with the
   * fields its guest adds to the plain guest's greeting (`guestGreeting`; the isolated supervisor
   * adds the tool fields, guest-turn.ts).
   */
  const ROUTES = {
    plain: { profile: 'shared-vm-agent/1', greeting: {} },
    tools: {
      profile: 'shared-vm-agent/3',
      greeting: {
        builtinTools: true,
        turnPolicy: true,
        evidenceRelease: 1,
        evidenceFiles: true,
        reapProof: true,
      },
    },
  } as const

  /**
   * A Claude VM session whose turn ends through an inline guest peer, and its stored failure. An
   * upgraded peer greets with `deadline_ms: true`, as every guest that can return journal detail
   * does (guest-turn.ts, the greeting); a legacy peer, from before this change, doesn't.
   */
  async function settledFrom(
    t: TestContext,
    end: (guest: InlineGuest) => Promise<void>,
    route: keyof typeof ROUTES = 'plain',
    version: 'upgraded' | 'legacy' = 'upgraded',
  ): Promise<{ state: string; diagnostic: Record<string, unknown> | undefined }> {
    const { profile, greeting } = ROUTES[route]
    const upgraded = version === 'upgraded'
    // Torn down on every path: the runner is stopped and joined, the peers and the bridge closed,
    // then PostgreSQL and the directory disposed (`testScope`).
    const scope = testScope(t)
    const root = await mkdtemp(join(tmpdir(), 'bench-journal-detail-'))
    scope.resource(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const fixture = await processingFixture({ profileId: profile })
    scope.resource(() => fixture.dispose())
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts: [],
    })
    scope.socket({ destroy: () => bridge.close() })
    const capture = await fixture.seedCapture()
    const { attempt } = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: {
        id: profile,
        agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        settingsRevision: '1',
      },
    })
    const stop = scope.onAbort(new AbortController())
    const session = runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
        toolUrl: 'http://127.0.0.1:1',
        drivers: { [profile]: bridge.driver },
      },
      attempt,
      AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]),
    )
    // Observed from the start, so a runner that rejects while the test fails is never unhandled.
    scope.start(session)
    // A guest offered on its own lane of the route, which greets once the turn or probe starts it.
    const peer = async () => {
      const offered = await offerGuest(t, { port, root }, 'claude', route, {
        ...guestGreeting('claude', { legacy: !upgraded }),
        ...greeting,
      })
      scope.socket(offered.lane)
      const { socket, frames } = await offered.greeted
      scope.socket(socket)
      return { socket, frames }
    }
    await end({ peer, upgraded })
    const state = await session
    const failure = await fixture.db.pool.query(
      'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
      [attempt],
    )
    return { state, diagnostic: failure.rows[0]?.diagnostic }
  }

  interface InlineGuest {
    peer: () => Promise<{ socket: TLSSocket; frames: Frames }>
    upgraded: boolean
  }

  /** The turn starts, then its connection drops and another peer answers the probe with `answer`. */
  function lostReport(answer: Record<string, unknown>) {
    return async ({ peer, upgraded }: InlineGuest) => {
      const first = await peer()
      // An upgraded peer is told the turn's time left beside the command, never inside it.
      const { deadline_ms: sent, ...command } = await first.frames.read()
      // The runner's turn deadline, 15 min (session-runner.ts, SESSION_TURN_DEADLINE_MS).
      if (upgraded) {
        assert.ok(typeof sent === 'number' && sent > 45_000 && sent <= 900_000, String(sent))
      } else {
        assert.equal(sent, undefined)
      }
      await first.frames.send({
        provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
      })
      assert.equal((await first.frames.read()).ok, true)
      // Offered before the first drops, and started by the probe that drop leads to.
      const nextPeer = peer()
      first.socket.destroy()
      const next = await nextPeer
      // The probe names the recorded command, without the deadline, and carries its own time left.
      const { deadline_ms: left, ...probe } = await next.frames.read()
      assert.deepEqual(probe, { inspectTerminal: command })
      assert.equal('deadline_ms' in (probe.inspectTerminal as Record<string, unknown>), false)
      // The probe's own 45 s end before the turn's 15 min, so the probe carries what is left of them.
      assert.ok(typeof left === 'number' && left > 0 && left <= 45_000, String(left))
      await next.frames.send(answer)
    }
  }

  /** The stored fields a journal probe answer decides. */
  function retained(diagnostic: Record<string, unknown> | undefined) {
    const causes = (diagnostic?.causes ?? []) as { code: string }[]
    return {
      code: diagnostic?.code,
      category: diagnostic?.category,
      provider_error: diagnostic?.provider_error ?? null,
      cause: causes[0]?.code ?? null,
    }
  }

  // The rate limit is Claude's failed result's provider error (session-adapters.ts:289–296),
  // reduced to the list.
  const rateLimit = { kind: 'rate_limit', result: 'error_during_execution', http_status: 429 }

  test(
    'a probe answer with a cause stores the turn with that cause',
    { timeout: 60000 },
    async (t) => {
      // Produced: the guest's probe answer (guest-turn.ts, probeAnswer of the journal's recorded
      // end) for a tool worker's memory kill (child-lifecycle.ts:533), which only the tool route
      // reads (native-turn.ts:76–77).
      const { state, diagnostic } = await settledFrom(
        t,
        lostReport({ terminalOutcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' }),
        'tools',
      )
      assert.equal(state, 'failed')
      assert.deepEqual(retained(diagnostic), {
        code: 'agent_turn_failed',
        category: 'resources',
        provider_error: null,
        cause: 'agent_memory_exhausted',
      })
    },
  )

  test(
    'a probe answer with a provider error stores the turn with it',
    { timeout: 60000 },
    async (t) => {
      // Produced: the guest's probe answer for Claude's failed result on the plain route.
      const { state, diagnostic } = await settledFrom(
        t,
        lostReport({ terminalOutcome: 'agent_turn_failed', provider_error: rateLimit }),
      )
      assert.equal(state, 'failed')
      assert.deepEqual(retained(diagnostic), {
        code: 'agent_turn_failed',
        category: 'provider_network',
        provider_error: rateLimit,
        cause: null,
      })
    },
  )

  test(
    'a probe answer with the outcome alone stores a generic failed turn',
    { timeout: 60000 },
    async (t) => {
      // Produced: an older guest's probe answer, from a legacy peer that offers no deadline.
      const { state, diagnostic } = await settledFrom(
        t,
        lostReport({ terminalOutcome: 'agent_turn_failed' }),
        'plain',
        'legacy',
      )
      assert.equal(state, 'failed')
      assert.deepEqual(retained(diagnostic), {
        code: 'agent_turn_failed',
        category: 'provider_network',
        provider_error: null,
        cause: null,
      })
    },
  )

  test(
    'a lost-report case that fails before the probe answer still tears down without an unhandled rejection',
    { timeout: 90000 },
    async (t) => {
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => unhandled.push(reason)
      process.on('unhandledRejection', onUnhandled)
      t.after(() => process.off('unhandledRejection', onUnhandled))
      // The failure lands after the probe is read and before any peer replies, as a failed probe
      // assertion would. The subtest's teardown runs as soon as it ends.
      await t.test('the failing case', async (inner) => {
        await assert.rejects(
          settledFrom(inner, async ({ peer }) => {
            const first = await peer()
            await first.frames.read()
            await first.frames.send({
              provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
            })
            await first.frames.read()
            const nextPeer = peer()
            first.socket.destroy()
            const next = await nextPeer
            await next.frames.read()
            throw new Error('injected_before_reply')
          }),
          /injected_before_reply/,
        )
      })
      // A rejection left unobserved would be reported by now.
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(unhandled, [])
    },
  )
})
