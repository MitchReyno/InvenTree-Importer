import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type TLSSocket } from 'node:tls'
import { processingFixture } from '../support/processing.ts'
import { freePort } from '../support/manual-process.ts'
import { pairedCertificates } from '../support/vm-pairing.ts'
import { lotSession } from '../support/sessions.ts'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { journalTurn, recordedEnd } from '#/agents/shared-vm/journal.ts'
import { probeAnswer } from '#/agents/shared-vm/turn-end.ts'

test(
  'a replacement paired peer resolves a lost terminal ACK without a second provider start',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'bench-probe-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
    t.after(() => fixture.dispose())
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
    t.after(() => bridge.close())
    const capture = await fixture.seedCapture()
    const { attempt } = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: {
        id: 'shared-vm-agent/1',
        agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        settingsRevision: '1',
      },
    })
    const session = runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
        toolUrl: 'http://127.0.0.1:1',
        drivers: { 'shared-vm-agent/1': bridge.driver },
      },
      attempt,
      AbortSignal.timeout(30000),
    )
    const peer = async (terminalProbe = true) => {
      const socket = connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      })
      await once(socket, 'secureConnect')
      const frames = new Frames(socket)
      await frames.send({ ready: protocol, claudeSubscription: true, terminalProbe })
      return { socket, frames }
    }
    const first = await peer()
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
    const legacy = await peer(false)
    t.after(() => legacy.socket.destroy())
    first.socket.destroy()
    const next = await peer()
    // The probe carries the time it has left (coordinator.ts, probeTerminal).
    const { deadline_ms: left, ...probe } = await next.frames.read()
    assert.deepEqual(probe, { inspectTerminal: command })
    assert.ok(typeof left === 'number' && left > 0 && left <= 45_000, String(left))
    await next.frames.send(probeAnswer(await recordedEnd(path, command)))
    assert.equal(await session, 'finished')
    assert.equal(starts, 1)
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
      const root = await mkdtemp(join(tmpdir(), 'bench-provider-error-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
      t.after(() => fixture.dispose())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
      t.after(() => bridge.close())
      const capture = await fixture.seedCapture()
      const { attempt } = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: {
          id: 'shared-vm-agent/1',
          agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          settingsRevision: '1',
        },
      })
      const session = runSessionTurn(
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
        AbortSignal.timeout(30000),
      )
      const socket = connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      })
      t.after(() => socket.destroy())
      await once(socket, 'secureConnect')
      const frames = new Frames(socket)
      await frames.send({ ready: protocol, claudeSubscription: true })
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

/**
 * The plain route (`shared-vm-agent/1`) and the tool route (`shared-vm-agent/3`), each with the
 * greeting its guest sends (guest-turn.ts; the isolated supervisor adds the tool fields).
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
  const root = await mkdtemp(join(tmpdir(), 'bench-journal-detail-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  const fixture = await processingFixture({ profileId: profile })
  t.after(() => fixture.dispose())
  const port = await freePort()
  const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
    protectedHosts: [],
  })
  t.after(() => bridge.close())
  const capture = await fixture.seedCapture()
  const { attempt } = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: {
      id: profile,
      agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
      settingsRevision: '1',
    },
  })
  const session = runSessionTurn(
    {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
      toolUrl: 'http://127.0.0.1:1',
      drivers: { [profile]: bridge.driver },
    },
    attempt,
    AbortSignal.timeout(30000),
  )
  const peer = async () => {
    const socket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    t.after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({
      ready: protocol,
      claudeSubscription: true,
      terminalProbe: true,
      ...greeting,
      ...(upgraded ? { deadline_ms: true } : {}),
    })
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
    const next = await peer()
    first.socket.destroy()
    // The probe names the recorded command, without the deadline, and carries its own time left.
    const { deadline_ms: left, ...probe } = await next.frames.read()
    assert.deepEqual(probe, { inspectTerminal: command })
    assert.equal('deadline_ms' in (probe.inspectTerminal as Record<string, unknown>), false)
    // The probe's own 45 s end before the turn's 15 min, so the probe carries what is left of them.
    assert.ok(typeof left === 'number' && left > 0 && left <= 45_000, String(left))
    await next.frames.send(answer)
  }
}

/** The turn's final report arrives as `frame`. */
function finalReport(frame: Record<string, unknown>) {
  return async ({ peer }: InlineGuest) => {
    const guest = await peer()
    await guest.frames.read()
    await guest.frames.send({
      provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
    })
    assert.equal((await guest.frames.read()).ok, true)
    await guest.frames.send(frame)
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
  'a probe answer with both fields stores them as the final report would',
  { timeout: 90000 },
  async (t) => {
    // Injected: no guest records both today, since the adapter reports a failed result and a
    // frame-capacity error as separate failures. The two rows above are the produced controls.
    const fields = { provider_error: rateLimit, cause: 'agent_frame_capacity' }
    const probed = await settledFrom(
      t,
      lostReport({ terminalOutcome: 'agent_turn_failed', ...fields }),
    )
    const reported = await settledFrom(t, finalReport({ failure: 'agent_turn_failed', ...fields }))
    assert.equal(probed.state, 'failed')
    assert.deepEqual(retained(probed.diagnostic), {
      code: 'agent_turn_failed',
      // Compared with the final report's, since the category follows the failure model.
      category: retained(reported.diagnostic).category,
      provider_error: rateLimit,
      cause: 'agent_frame_capacity',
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
