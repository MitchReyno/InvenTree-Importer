// Characterizes what each VM hop writes and reads at a turn's end: the tool worker's frame and
// the supervisor's reading of it, the guest's final frame and the coordinator's reading of it,
// and the probe answer. Expected values are written out; none is computed by the code under test.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, createServer, type TLSSocket } from 'node:tls'
import type { AddressInfo } from 'node:net'
import type { SessionInputDto } from '@invimport/contracts'
import { pairedCertificates } from './support/vm-pairing.ts'
import { freePort } from './support/manual-process.ts'
import { emptyProcessingMedia, manualInputFixture } from './support/processing-input.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable, type SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import { sessionInputV6, sessionLotInputManifest } from '#/processing/session-input.ts'
import { serveWorkerTurn } from '#/agents/shared-vm/worker-turn.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'

type Provider = 'claude' | 'codex'

const listed = { kind: 'invalid_request', result: 'error_during_execution', http_status: 400 }
// A Codex kind with a valid status; a Claude reader would keep only the status.
const codexRateLimit = { kind: 'rateLimitExceeded', result: null, http_status: 429 }
const codexRateLimitAsClaude = { kind: 'unknown', result: null, http_status: 429 }
const login = { kind: 'authentication_failed', result: null, http_status: null }
const forgedProviderError = { kind: 'API Error: secret', result: 'x', http_status: 7 }
const normalizedForgery = { kind: 'unknown', result: null, http_status: null }

/** What a rebuilt error says, independent of how the code under test builds it. */
function decoded(error: unknown) {
  if (error === undefined) {
    return { settled: 'done' }
  }
  if (!(error instanceof NativeSessionError)) {
    return { type: (error as Error).constructor.name, message: (error as Error).message }
  }
  return {
    type: error.constructor.name,
    code: error.code,
    ...(error.providerError ? { provider_error: error.providerError } : {}),
    ...(error.cause instanceof NativeSessionError ? { cause: error.cause.code } : {}),
  }
}

function nse(code: string, options?: ConstructorParameters<typeof NativeSessionError>[1]) {
  return new NativeSessionError(code, options)
}

/** A typed error whose message is not its code. */
function renamed(code: string, message: string) {
  const error = nse(code)
  error.message = message
  return error
}

/** Each error a turn can end with, and the frame each sender writes for it. */
const SENT: {
  name: string
  error: unknown
  worker: Record<string, unknown>
  final: Record<string, unknown>
  synthetic: Record<string, unknown>
}[] = [
  {
    name: 'an unavailable resume',
    error: new SessionResumeUnavailable(),
    worker: { outcome: 'resume_unavailable' },
    final: { failure: 'resume_unavailable' },
    synthetic: { failure: 'resume_unavailable' },
  },
  {
    name: 'a login failure',
    error: nse('agent_login_required'),
    worker: { outcome: 'agent_login_required' },
    final: { failure: 'agent_login_required' },
    synthetic: { failure: 'agent_login_required' },
  },
  {
    name: 'a login failure with a provider error',
    error: nse('agent_login_required', { providerError: login }),
    worker: { outcome: 'agent_login_required', provider_error: login },
    final: { failure: 'agent_login_required', provider_error: login },
    // A synthetic turn has no provider, so its final frame carries no provider error.
    synthetic: { failure: 'agent_login_required' },
  },
  {
    name: 'a login failure with a wrapped cause',
    error: nse('agent_login_required', { cause: nse('agent_timeout') }),
    worker: { outcome: 'agent_login_required', cause: 'agent_timeout' },
    final: { failure: 'agent_login_required', cause: 'agent_timeout' },
    synthetic: { failure: 'agent_login_required', cause: 'agent_timeout' },
  },
  {
    name: 'a failed turn with a provider error',
    error: nse('agent_turn_failed', { providerError: listed }),
    worker: { outcome: 'agent_turn_failed', provider_error: listed },
    final: { failure: 'agent_turn_failed', provider_error: listed },
    synthetic: { failure: 'agent_turn_failed' },
  },
  {
    name: 'a failed turn with a provider error and a wrapped cause',
    error: nse('agent_turn_failed', {
      providerError: listed,
      cause: nse('agent_memory_exhausted'),
    }),
    worker: {
      outcome: 'agent_turn_failed',
      provider_error: listed,
      cause: 'agent_memory_exhausted',
    },
    final: {
      failure: 'agent_turn_failed',
      provider_error: listed,
      cause: 'agent_memory_exhausted',
    },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
  },
  {
    name: 'a memory kill',
    error: nse('agent_memory_exhausted'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    final: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
  },
  {
    name: 'an invalid protocol',
    error: nse('agent_protocol_invalid'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
    final: { failure: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
  },
  {
    name: 'a resume code outside its class',
    error: nse('resume_unavailable'),
    worker: { outcome: 'agent_turn_failed', cause: 'resume_unavailable' },
    final: { failure: 'agent_turn_failed', cause: 'resume_unavailable' },
    synthetic: { failure: 'agent_turn_failed', cause: 'resume_unavailable' },
  },
  {
    // Senders don't check the registry; the readers do.
    name: 'an unregistered code',
    error: nse('agent_invented_code'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_invented_code' },
    final: { failure: 'agent_turn_failed', cause: 'agent_invented_code' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_invented_code' },
  },
  {
    name: 'an untyped error',
    error: new Error('secret detail'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
    final: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
  },
  {
    name: 'an untyped error whose message is a login code',
    error: new Error('agent_login_required'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
    final: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
  },
  {
    name: 'a tool refusal',
    error: nse('agent_tool_refused'),
    worker: { outcome: 'agent_tool_refused' },
    final: { failure: 'agent_tool_refused' },
    synthetic: { failure: 'agent_tool_refused' },
  },
  {
    name: 'a policy refusal',
    error: nse('agent_policy_refused'),
    worker: { outcome: 'agent_policy_refused' },
    final: { failure: 'agent_policy_refused' },
    synthetic: { failure: 'agent_policy_refused' },
  },
  {
    name: 'a refusal with a provider error',
    error: nse('agent_tool_refused', { providerError: listed }),
    worker: { outcome: 'agent_tool_refused' },
    final: { failure: 'agent_tool_refused' },
    synthetic: { failure: 'agent_tool_refused' },
  },
  {
    name: 'a refusal with a wrapped cause',
    error: nse('agent_tool_refused', { cause: nse('agent_protocol_invalid') }),
    worker: { outcome: 'agent_tool_refused', cause: 'agent_protocol_invalid' },
    final: { failure: 'agent_tool_refused', cause: 'agent_protocol_invalid' },
    synthetic: { failure: 'agent_tool_refused', cause: 'agent_protocol_invalid' },
  },
  {
    // The worker takes a login from the message; the guest from the code.
    name: 'a failed turn whose message is the login code',
    error: renamed('agent_turn_failed', 'agent_login_required'),
    worker: { outcome: 'agent_login_required', cause: 'agent_turn_failed' },
    final: { failure: 'agent_turn_failed' },
    synthetic: { failure: 'agent_turn_failed' },
  },
  {
    name: 'a login code with another message',
    error: renamed('agent_login_required', 'expired'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_login_required' },
    final: { failure: 'agent_login_required' },
    synthetic: { failure: 'agent_login_required' },
  },
  {
    // The worker sends an empty cause; the guest leaves it out.
    name: 'an empty code',
    error: nse(''),
    worker: { outcome: 'agent_turn_failed', cause: '' },
    final: { failure: 'agent_turn_failed' },
    synthetic: { failure: 'agent_turn_failed' },
  },
]

/**
 * Terminal frames as a receiver may get them, from any version of the sender, and what each
 * receiver rebuilds. `worker` is the outcome frame's body, read by the guest supervisor; `final`
 * the same fields under `failure`, read by the coordinator.
 */
const RECEIVED: {
  name: string
  fields: Record<string, unknown>
  worker: Record<string, unknown>
  final: Record<string, unknown>
}[] = [
  {
    name: 'an unavailable resume',
    fields: { outcome: 'resume_unavailable' },
    worker: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    final: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
  },
  {
    name: 'an unavailable resume with injected fields',
    fields: { outcome: 'resume_unavailable', provider_error: listed, cause: 'agent_timeout' },
    worker: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    final: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
  },
  {
    name: 'a failed turn alone',
    fields: { outcome: 'agent_turn_failed' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a listed provider error',
    fields: { outcome: 'agent_turn_failed', provider_error: listed },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed', provider_error: listed },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed', provider_error: listed },
  },
  {
    name: 'an unlisted provider error kind',
    fields: { outcome: 'agent_turn_failed', provider_error: forgedProviderError },
    worker: {
      type: 'NativeSessionError',
      code: 'agent_turn_failed',
      provider_error: normalizedForgery,
    },
    final: {
      type: 'NativeSessionError',
      code: 'agent_turn_failed',
      provider_error: normalizedForgery,
    },
  },
  {
    name: 'a provider error that is a string',
    fields: { outcome: 'agent_turn_failed', provider_error: 'rate_limit' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a provider error that is an array',
    fields: { outcome: 'agent_turn_failed', provider_error: [listed] },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a registered cause',
    fields: { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    worker: {
      type: 'NativeSessionError',
      code: 'agent_turn_failed',
      cause: 'agent_memory_exhausted',
    },
    final: {
      type: 'NativeSessionError',
      code: 'agent_turn_failed',
      cause: 'agent_memory_exhausted',
    },
  },
  {
    name: 'the untyped cause',
    fields: { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_unknown' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_unknown' },
  },
  {
    name: 'an unregistered cause',
    fields: { outcome: 'agent_turn_failed', cause: 'agent_invented_code' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a cause that is exception text',
    fields: { outcome: 'agent_turn_failed', cause: 'API Error: secret' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a cause that is not a string',
    fields: { outcome: 'agent_turn_failed', cause: 7 },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a cause equal to the outcome',
    fields: { outcome: 'agent_turn_failed', cause: 'agent_turn_failed' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_turn_failed' },
  },
  {
    name: 'a login failure with both fields',
    fields: { outcome: 'agent_login_required', provider_error: login, cause: 'agent_timeout' },
    worker: {
      type: 'NativeSessionError',
      code: 'agent_login_required',
      provider_error: login,
      cause: 'agent_timeout',
    },
    final: {
      type: 'NativeSessionError',
      code: 'agent_login_required',
      provider_error: login,
      cause: 'agent_timeout',
    },
  },
  {
    // The supervisor drops both; the coordinator keeps both.
    name: 'a tool refusal with both fields',
    fields: {
      outcome: 'agent_tool_refused',
      provider_error: listed,
      cause: 'agent_protocol_invalid',
    },
    worker: { type: 'NativeSessionError', code: 'agent_tool_refused' },
    final: {
      type: 'NativeSessionError',
      code: 'agent_tool_refused',
      provider_error: listed,
      cause: 'agent_protocol_invalid',
    },
  },
  {
    name: 'a policy refusal',
    fields: { outcome: 'agent_policy_refused' },
    worker: { type: 'NativeSessionError', code: 'agent_policy_refused' },
    final: { type: 'NativeSessionError', code: 'agent_policy_refused' },
  },
  {
    // Neither reader treats it as an end: the supervisor refuses it as a request and the
    // coordinator, after the dispatched connection fails, keeps the slot.
    name: 'an unknown outcome',
    fields: { outcome: 'agent_timeout' },
    worker: { type: 'Error', message: 'tool_worker_refused' },
    final: { type: 'ResearchReapPendingError', message: 'research_reap_unconfirmed' },
  },
]

/** The supervisor's reading of one worker frame, through its real relay. */
async function supervisorReads(
  t: TestContext,
  frame: Record<string, unknown>,
  provider: Provider = 'claude',
) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-worker-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const socketPath = join(root, 'worker.sock')
  const worker = createNetServer((socket: Socket) => {
    const frames = new Frames(socket)
    void (async () => {
      await frames.read()
      await frames.send(frame)
    })().catch(() => socket.destroy())
  })
  worker.listen(socketPath)
  await once(worker, 'listening')
  t.after(() => worker.close())
  const context = {
    manifest: { agent: { provider } } as unknown as SessionInputDto,
    cwd: root,
    signal: AbortSignal.timeout(5000),
    identity: { attemptId: 'a', turn: '1', lineage: 'l' },
  } satisfies SessionDriverContext
  try {
    await isolatedToolTurnAt(socketPath)(
      context,
      { text: 'Opening', instructions: 'Rules', tools: [] },
      async () => ({}),
    )
    return undefined
  } catch (error) {
    return error
  }
}

/** A frame's bytes on the wire: a four-byte big-endian length, then the JSON. */
function frameBytes(value: Record<string, unknown>) {
  const data = Buffer.from(JSON.stringify(value))
  const header = Buffer.alloc(4)
  header.writeUInt32BE(data.length)
  return Buffer.concat([header, data])
}

/**
 * Everything the tool worker writes to its supervisor for a turn ending with `error` (or done),
 * read until the worker closes the connection.
 */
async function workerSends(t: TestContext, error: unknown) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-sent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const socketPath = join(root, 'worker.sock')
  const server = createNetServer()
  server.listen(socketPath)
  await once(server, 'listening')
  t.after(() => server.close())
  const accepted = once(server, 'connection') as Promise<[Socket]>
  const supervisor = createConnection(socketPath)
  t.after(() => supervisor.destroy())
  const [socket] = await accepted
  const serving = serveWorkerTurn(socket, async () => {
    if (error !== undefined) {
      throw error
    }
  })
  const chunks: Buffer[] = []
  for await (const chunk of supervisor) {
    chunks.push(chunk as Buffer)
  }
  await serving
  return Buffer.concat(chunks)
}

test(
  "the tool worker's frame for each end, as sent before it closes the connection",
  { timeout: 20_000 },
  async (t) => {
    assert.deepEqual(await workerSends(t, undefined), frameBytes({ outcome: 'done' }))
    for (const sent of SENT) {
      assert.deepEqual(await workerSends(t, sent.error), frameBytes(sent.worker), sent.name)
    }
    // A pending reap sends nothing, so the supervisor confirms the reap itself.
    assert.deepEqual(await workerSends(t, new ResearchReapPendingError()), Buffer.alloc(0))
  },
)

test("the supervisor's reading of each worker frame", async (t) => {
  assert.deepEqual(decoded(await supervisorReads(t, { outcome: 'done' })), { settled: 'done' })
  for (const received of RECEIVED) {
    const error = await supervisorReads(t, received.fields)
    assert.deepEqual(decoded(error), received.worker, received.name)
  }
})

/** A sealed session input for the guest, which validates the manifest it is sent. */
function guestManifest(profile: 'shared-vm-agent/1' | 'synthetic-session/1') {
  const capture = manualInputFixture()
  const lot = capture.lots[0].id
  const media = emptyProcessingMedia(capture, lot)
  return sessionInputV6(
    sessionLotInputManifest(
      capture,
      lot,
      'research',
      { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
      profile === 'synthetic-session/1'
        ? { id: profile }
        : {
            id: profile,
            agent: { provider: 'claude', authentication: 'api_key', model: 'claude-opus-5-5' },
            settingsRevision: '1',
          },
    ),
  )
}

/** A paired TLS server standing in for the coordinator, and a connected guest socket. */
async function pairedGuestSocket(t: TestContext, root: string) {
  const accepted: TLSSocket[] = []
  const server = createServer({
    ...(await pairing(join(root, 'bench-coordinator'))),
    requestCert: true,
  })
  server.on('secureConnection', (socket) => accepted.push(socket))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const socket = connect({
    ...(await pairing(join(root, 'bench-guest'))),
    port: (server.address() as AddressInfo).port,
    host: '127.0.0.1',
    servername: 'bench-coordinator',
  })
  t.after(() => socket.destroy())
  await once(socket, 'secureConnect')
  while (!accepted.length) {
    await new Promise((settle) => setTimeout(settle, 10))
  }
  const coordinator = new Frames(accepted[0])
  t.after(() => accepted[0].destroy())
  return { socket, coordinator }
}

async function guestRoot(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-guest-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  await mkdir(join(root, 'sessions'))
  return root
}

function guestOptions(root: string) {
  return {
    provider: undefined,
    isolated: false,
    reapProof: false,
    sessionsRoot: join(root, 'sessions'),
    reapPath: join(root, 'reap'),
    policyPath: join(root, 'policy.json'),
  }
}

/**
 * One turn served by the real guest handler, ending with `error` (or done), and the frames the
 * coordinator then reads: the final frame, and the answer a later probe of the same command gets.
 */
async function guestEnds(
  t: TestContext,
  root: string,
  profile: 'shared-vm-agent/1' | 'synthetic-session/1',
  error: unknown,
) {
  const command = {
    protocol,
    attemptId: randomUUID(),
    lineage: randomUUID(),
    turn: '1',
    manifest: guestManifest(profile),
    text: 'Opening',
    instructions: 'Rules',
    tools: [],
  }

  const end = async () => {
    if (error !== undefined) {
      throw error
    }
  }

  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    runNative: end,
    runSynthetic: async () => {
      await end()
      return undefined as never
    },
  })
  await turn.coordinator.read()
  await turn.coordinator.send(command)
  if (profile === 'synthetic-session/1') {
    assert.deepEqual(await turn.coordinator.read(), { started: true })
    await turn.coordinator.send({ ok: true })
  }
  const final = await turn.coordinator.read()
  await serving

  const probe = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(probe.socket, guestOptions(root))
  await probe.coordinator.read()
  await probe.coordinator.send({ inspectTerminal: command })
  const answer = await probe.coordinator.read()
  await probing
  return { final, answer }
}

test("the guest's final frame and probe answer for each error, as sent", async (t) => {
  const root = await guestRoot(t)
  assert.deepEqual(await guestEnds(t, root, 'shared-vm-agent/1', undefined), {
    final: { done: true },
    answer: { terminalOutcome: 'done' },
  })
  assert.deepEqual(await guestEnds(t, root, 'synthetic-session/1', undefined), {
    final: { done: true },
    answer: { terminalOutcome: 'done' },
  })
  for (const sent of SENT) {
    const outcome = (sent.final.failure as string | undefined) ?? 'done'
    assert.deepEqual(
      await guestEnds(t, root, 'shared-vm-agent/1', sent.error),
      { final: sent.final, answer: { terminalOutcome: outcome } },
      sent.name,
    )
    assert.deepEqual(
      await guestEnds(t, root, 'synthetic-session/1', sent.error),
      { final: sent.synthetic, answer: { terminalOutcome: outcome } },
      sent.name + ' (synthetic)',
    )
  }
})

/** Short waits, so a probe that finds no answer doesn't sit out a turn's full budget. */
const TIMING = {
  toolWorkerPeerWaitMs: 1500,
  peerWaitMs: 1500,
  startupHoldMs: 5000,
  startupWaitMs: 5000,
  startedIdleMs: 1000,
}

async function bridgeFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-bridge-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  const port = await freePort()
  const bridge = await startSessionBridge(
    join(root, 'bench-coordinator'),
    port,
    { protectedHosts: [] },
    undefined,
    undefined,
    TIMING,
  )
  t.after(() => bridge.close())

  /** A paired subscription guest that has greeted; `terminalProbe` makes it a prober. */
  const guest = async (terminalProbe: boolean, provider: Provider = 'claude') => {
    const socket: TLSSocket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    t.after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({ ready: protocol, [`${provider}Subscription`]: true, terminalProbe })
    return { socket, frames }
  }

  return { bridge, guest }
}

const coordinatorTurn = {
  instructions: 'i',
  text: 't',
  tools: [],
  toolUrl: 'http://127.0.0.1:1',
  capability: 'c',
  onStarted: async () => {},
} as unknown as SessionTurn

function coordinatorContext(provider: Provider = 'claude'): SessionDriverContext {
  return {
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    manifest: {
      profile_id: 'shared-vm-agent/1',
      agent: { provider, authentication: 'subscription', model: 'haiku' },
    } as unknown as SessionDriverContext['manifest'],
    cwd: '/unused',
    signal: AbortSignal.timeout(10_000),
    recordChild: async () => {},
  }
}

/** What the coordinator settles a turn with when its guest sends `frame` as its last. */
async function coordinatorReadsFinal(
  fixture: Awaited<ReturnType<typeof bridgeFixture>>,
  frame: Record<string, unknown>,
  provider: Provider = 'claude',
) {
  const peer = await fixture.guest(false, provider)
  const running = fixture.bridge.driver(coordinatorTurn, coordinatorContext(provider)).then(
    () => undefined,
    (error: unknown) => error,
  )
  await peer.frames.read()
  await peer.frames.send(frame)
  return running
}

/**
 * What the coordinator settles a turn with when its connection drops after dispatch and the
 * journal probe on another connection gets `answer`.
 */
async function coordinatorReadsProbe(
  fixture: Awaited<ReturnType<typeof bridgeFixture>>,
  answer: Record<string, unknown>,
) {
  const peer = await fixture.guest(true)
  const running = fixture.bridge.driver(coordinatorTurn, coordinatorContext()).then(
    () => undefined,
    (error: unknown) => error,
  )
  const command = await peer.frames.read()
  const prober = await fixture.guest(true)
  peer.socket.destroy()
  assert.deepEqual(await prober.frames.read(), { inspectTerminal: command })
  await prober.frames.send(answer)
  return running
}

test("the coordinator's reading of each final frame", async (t) => {
  const fixture = await bridgeFixture(t)
  assert.deepEqual(decoded(await coordinatorReadsFinal(fixture, { done: true })), {
    settled: 'done',
  })
  for (const received of RECEIVED) {
    const { outcome, ...fields } = received.fields
    const error = await coordinatorReadsFinal(fixture, { failure: outcome, ...fields })
    assert.deepEqual(decoded(error), received.final, received.name)
  }
})

test("the coordinator's reading of each probe answer", async (t) => {
  const fixture = await bridgeFixture(t)
  const cases: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ terminalOutcome: 'done' }, { settled: 'done' }],
    [
      { terminalOutcome: 'resume_unavailable' },
      { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    ],
    [
      { terminalOutcome: 'agent_login_required' },
      { type: 'NativeSessionError', code: 'agent_login_required' },
    ],
    [
      { terminalOutcome: 'agent_turn_failed' },
      { type: 'NativeSessionError', code: 'agent_turn_failed' },
    ],
    [
      { terminalOutcome: 'agent_tool_refused' },
      { type: 'NativeSessionError', code: 'agent_tool_refused' },
    ],
    [
      { terminalOutcome: 'agent_policy_refused' },
      { type: 'NativeSessionError', code: 'agent_policy_refused' },
    ],
    // Today's answer carries only the outcome; other fields are ignored.
    [
      {
        terminalOutcome: 'agent_turn_failed',
        provider_error: listed,
        cause: 'agent_memory_exhausted',
      },
      { type: 'NativeSessionError', code: 'agent_turn_failed' },
    ],
    [
      { terminalOutcome: 'worker_removed' },
      { type: 'ResearchReapPendingError', message: 'research_reap_unconfirmed' },
    ],
    [
      { terminalOutcome: 'agent_timeout' },
      { type: 'ResearchReapPendingError', message: 'research_reap_unconfirmed' },
    ],
    [{}, { type: 'ResearchReapPendingError', message: 'research_reap_unconfirmed' }],
  ]
  for (const [answer, expected] of cases) {
    assert.deepEqual(
      decoded(await coordinatorReadsProbe(fixture, answer)),
      expected,
      JSON.stringify(answer),
    )
  }
})

test('a resent command gets the journaled outcome alone, without running again', async (t) => {
  const root = await guestRoot(t)
  const command = {
    protocol,
    attemptId: randomUUID(),
    lineage: randomUUID(),
    turn: '1',
    manifest: guestManifest('shared-vm-agent/1'),
    text: 'Opening',
    instructions: 'Rules',
    tools: [],
  }
  let runs = 0
  const serve = async () => {
    const turn = await pairedGuestSocket(t, root)
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(root),
      runNative: async () => {
        runs += 1
        throw nse('agent_turn_failed', {
          providerError: listed,
          cause: nse('agent_memory_exhausted'),
        })
      },
    })
    await turn.coordinator.read()
    await turn.coordinator.send(command)
    const final = await turn.coordinator.read()
    await serving
    return final
  }

  assert.deepEqual(await serve(), {
    failure: 'agent_turn_failed',
    provider_error: listed,
    cause: 'agent_memory_exhausted',
  })
  assert.deepEqual(await serve(), { failure: 'agent_turn_failed' })
  assert.equal(runs, 1)
})

test('both receiving hops keep a Codex provider error for a Codex turn', async (t) => {
  const frame = { outcome: 'agent_turn_failed', provider_error: codexRateLimit }
  assert.deepEqual(decoded(await supervisorReads(t, frame, 'codex')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimit,
  })
  assert.deepEqual(decoded(await supervisorReads(t, frame, 'claude')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimitAsClaude,
  })

  const fixture = await bridgeFixture(t)
  const final = { failure: 'agent_login_required', provider_error: codexRateLimit }
  assert.deepEqual(decoded(await coordinatorReadsFinal(fixture, final, 'codex')), {
    type: 'NativeSessionError',
    code: 'agent_login_required',
    provider_error: codexRateLimit,
  })
  assert.deepEqual(decoded(await coordinatorReadsFinal(fixture, final, 'claude')), {
    type: 'NativeSessionError',
    code: 'agent_login_required',
    provider_error: codexRateLimitAsClaude,
  })
})

/** The `turn_end_field_dropped` events written to stderr while `run` settles. */
async function dropEvents(run: () => Promise<unknown>) {
  const events: unknown[] = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const line = chunk.toString()
    if (line.includes('"turn_end_field_dropped"')) {
      events.push(JSON.parse(line))
      return true
    }
    return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stderr.write
  try {
    await run()
  } finally {
    process.stderr.write = write
  }
  return events
}

const dropped = (hop: string, field: string, reason: string) => ({
  event: 'turn_end_field_dropped',
  hop,
  field,
  reason,
})

test('each receiving hop logs a field it drops, and nothing for an ordinary frame', async (t) => {
  assert.deepEqual(
    await dropEvents(() =>
      supervisorReads(t, { outcome: 'agent_tool_refused', cause: 'agent_timeout' }),
    ),
    [dropped('worker', 'cause', 'not_accepted')],
  )
  assert.deepEqual(
    await dropEvents(() =>
      supervisorReads(t, {
        outcome: 'agent_turn_failed',
        provider_error: listed,
        cause: 'agent_memory_exhausted',
      }),
    ),
    [],
  )

  const fixture = await bridgeFixture(t)
  assert.deepEqual(
    await dropEvents(() =>
      coordinatorReadsFinal(fixture, {
        failure: 'agent_turn_failed',
        provider_error: listed,
        cause: 'agent_invented_code',
      }),
    ),
    [dropped('final', 'cause', 'unregistered')],
  )
  assert.deepEqual(
    await dropEvents(() =>
      coordinatorReadsFinal(fixture, {
        failure: 'agent_turn_failed',
        provider_error: listed,
        cause: 'agent_memory_exhausted',
      }),
    ),
    [],
  )

  // A newer guest's probe detail is dropped until the probe accepts it.
  assert.deepEqual(
    await dropEvents(() =>
      coordinatorReadsProbe(fixture, {
        terminalOutcome: 'agent_turn_failed',
        cause: 'agent_memory_exhausted',
      }),
    ),
    [dropped('probe', 'cause', 'not_accepted')],
  )
  assert.deepEqual(
    await dropEvents(() =>
      coordinatorReadsProbe(fixture, { terminalOutcome: 'agent_turn_failed' }),
    ),
    [],
  )
})
