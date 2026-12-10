// Characterizes what each VM hop writes and reads at a turn's end: the tool worker's frame and
// the supervisor's reading of it, the guest's final frame and the coordinator's reading of it,
// and the probe answer. Expected values are written out; none is computed by the code under test.
// Each fixture row names its source: `produced` cites the code that sends it today, and
// `injected` marks input no current sender produces (a newer or forged peer, or a mutated error).
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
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
import { commandDigest } from '#/agents/shared-vm/journal.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { NativeSessionError, providerError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable, type SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import { sessionInputV6, sessionLotInputManifest } from '#/processing/session-input.ts'
import { runToolWorker } from '#/agents/shared-vm/worker-turn.ts'
import { providerProxy } from '#/agents/shared-vm/provider-proxy.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'

type Provider = 'claude' | 'codex'

// Claude's failed result (session-adapters.ts:316–323).
const listed = { kind: 'invalid_request', result: 'error_during_execution', http_status: 400 }
// Codex's turn error `{ codexErrorInfo: { rateLimitExceeded: { httpStatusCode: 429 } } }`
// (session-adapters.ts:640–655, codexTurnError). A Claude reader keeps only the status.
const codexRateLimit = { kind: 'rateLimitExceeded', result: null, http_status: 429 }
const codexRateLimitAsClaude = { kind: 'unknown', result: null, http_status: 429 }
// Claude's sign-in failure (session-adapters.ts:284–291).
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

/** An unavailable resume carrying detail of its own. */
function resumeWith(message: string, cause?: string) {
  const error = new SessionResumeUnavailable()
  error.message = message
  if (cause) {
    Object.defineProperty(error, 'cause', { value: nse(cause) })
  }
  return error
}

/** Each error a turn can end with, and the frame each sender writes for it. */
const SENT: {
  name: string
  source: string
  error: unknown
  worker: Record<string, unknown>
  final: Record<string, unknown>
  synthetic: Record<string, unknown>
  /** The probe answer, when it isn't the final frame's fields under `terminalOutcome`. */
  answer?: Record<string, unknown>
  /** Produced only on the tool route, so the plain and synthetic guests' rows are injected. */
  toolRouteOnly?: true
}[] = [
  {
    name: 'an unavailable resume',
    source: 'produced: session-adapters.ts:331',
    error: new SessionResumeUnavailable(),
    worker: { outcome: 'resume_unavailable' },
    final: { failure: 'resume_unavailable' },
    synthetic: { failure: 'resume_unavailable' },
  },
  {
    name: 'a login failure',
    source: 'produced: native-turn.ts:46',
    error: nse('agent_login_required'),
    worker: { outcome: 'agent_login_required' },
    final: { failure: 'agent_login_required' },
    synthetic: { failure: 'agent_login_required' },
  },
  {
    name: 'a login failure with a provider error',
    source: 'produced: session-adapters.ts:289–291',
    error: nse('agent_login_required', { providerError: login }),
    worker: { outcome: 'agent_login_required', provider_error: login },
    final: { failure: 'agent_login_required', provider_error: login },
    // A synthetic turn has no provider, so its final frame carries no provider error.
    synthetic: { failure: 'agent_login_required' },
  },
  {
    name: 'a login failure with a wrapped cause',
    source: 'injected: no turn wraps a cause in a login',
    error: nse('agent_login_required', { cause: nse('agent_timeout') }),
    worker: { outcome: 'agent_login_required', cause: 'agent_timeout' },
    final: { failure: 'agent_login_required', cause: 'agent_timeout' },
    synthetic: { failure: 'agent_login_required', cause: 'agent_timeout' },
  },
  {
    name: 'a failed turn with a provider error',
    source: 'produced: session-adapters.ts:317–323',
    error: nse('agent_turn_failed', { providerError: listed }),
    worker: { outcome: 'agent_turn_failed', provider_error: listed },
    final: { failure: 'agent_turn_failed', provider_error: listed },
    synthetic: { failure: 'agent_turn_failed' },
  },
  {
    name: 'a failed turn with a provider error and a wrapped cause',
    source: 'injected: a supervisor rebuilds a cause only without a provider error',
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
    // Only a tool worker reads the cgroup count (native-turn.ts:72–74).
    source: 'produced: child-lifecycle.ts:531, on the tool route',
    toolRouteOnly: true,
    error: nse('agent_memory_exhausted'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    final: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
  },
  {
    name: 'an invalid protocol',
    source: 'produced: child.ts:337',
    error: nse('agent_protocol_invalid'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
    final: { failure: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
  },
  {
    name: 'a resume code outside its class',
    source: 'injected: resumes are thrown as SessionResumeUnavailable',
    error: nse('resume_unavailable'),
    worker: { outcome: 'agent_turn_failed', cause: 'resume_unavailable' },
    final: { failure: 'agent_turn_failed', cause: 'resume_unavailable' },
    synthetic: { failure: 'agent_turn_failed', cause: 'resume_unavailable' },
  },
  {
    // Senders don't check the registry; the readers do.
    name: 'an unregistered code',
    source: "injected: a newer peer's code",
    error: nse('agent_invented_code'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_invented_code' },
    final: { failure: 'agent_turn_failed', cause: 'agent_invented_code' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_invented_code' },
    // The guest reads its journal as a receiver, so it keeps only a registered cause.
    answer: { terminalOutcome: 'agent_turn_failed' },
  },
  {
    name: 'an untyped error',
    source: 'produced: worker-turn.ts, invalid_tool_worker_route, on the tool route',
    toolRouteOnly: true,
    error: new Error('secret detail'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
    final: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
  },
  {
    name: 'an untyped error whose message is a login code',
    source: 'injected: no VM turn throws it untyped',
    error: new Error('agent_login_required'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
    final: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_unknown' },
  },
  {
    name: 'a tool refusal',
    source: 'produced: session-adapters.ts:308',
    error: nse('agent_tool_refused'),
    worker: { outcome: 'agent_tool_refused' },
    final: { failure: 'agent_tool_refused' },
    synthetic: { failure: 'agent_tool_refused' },
  },
  {
    name: 'a policy refusal',
    source: 'produced: session-adapters.ts:584',
    error: nse('agent_policy_refused'),
    worker: { outcome: 'agent_policy_refused' },
    final: { failure: 'agent_policy_refused' },
    synthetic: { failure: 'agent_policy_refused' },
  },
  {
    name: 'a refusal with a provider error',
    source: 'injected: refusals carry no provider error',
    error: nse('agent_tool_refused', { providerError: listed }),
    worker: { outcome: 'agent_tool_refused' },
    final: { failure: 'agent_tool_refused' },
    synthetic: { failure: 'agent_tool_refused' },
  },
  {
    name: 'a refusal with a wrapped cause',
    source: 'injected: refusals carry no cause',
    error: nse('agent_tool_refused', { cause: nse('agent_protocol_invalid') }),
    worker: { outcome: 'agent_tool_refused', cause: 'agent_protocol_invalid' },
    final: { failure: 'agent_tool_refused', cause: 'agent_protocol_invalid' },
    synthetic: { failure: 'agent_tool_refused', cause: 'agent_protocol_invalid' },
  },
  {
    // The worker takes a login from the message; the guest from the code.
    name: 'a failed turn whose message is the login code',
    source: 'injected: a mutated error',
    error: renamed('agent_turn_failed', 'agent_login_required'),
    worker: { outcome: 'agent_login_required', cause: 'agent_turn_failed' },
    final: { failure: 'agent_turn_failed' },
    synthetic: { failure: 'agent_turn_failed' },
  },
  {
    name: 'a login code with another message',
    source: 'injected: a mutated error',
    error: renamed('agent_login_required', 'expired'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_login_required' },
    final: { failure: 'agent_login_required' },
    synthetic: { failure: 'agent_login_required' },
  },
  {
    // The worker sends an empty cause; the guest leaves it out.
    name: 'an empty code',
    source: 'injected: no code is empty',
    error: nse(''),
    worker: { outcome: 'agent_turn_failed', cause: '' },
    final: { failure: 'agent_turn_failed' },
    synthetic: { failure: 'agent_turn_failed' },
  },
  {
    // The worker reads an unavailable resume's message and cause; the guest reads neither.
    name: 'an unavailable resume whose message is the login code',
    source: 'injected: a mutated error',
    error: resumeWith('agent_login_required'),
    worker: { outcome: 'agent_login_required', cause: 'resume_unavailable' },
    final: { failure: 'resume_unavailable' },
    synthetic: { failure: 'resume_unavailable' },
  },
  {
    name: 'an unavailable resume with a wrapped cause',
    source: 'injected: a mutated error',
    error: resumeWith('resume_unavailable', 'agent_timeout'),
    worker: { outcome: 'resume_unavailable', cause: 'agent_timeout' },
    final: { failure: 'resume_unavailable' },
    synthetic: { failure: 'resume_unavailable' },
  },
]

/**
 * Terminal frames as a receiver may get them, from any version of the sender, and what each
 * receiver rebuilds. `worker` is the outcome frame's body, read by the guest supervisor; `final`
 * the same fields under `failure`, read by the coordinator.
 */
const RECEIVED: {
  name: string
  source: string
  fields: Record<string, unknown>
  worker: Record<string, unknown>
  final: Record<string, unknown>
}[] = [
  {
    name: 'an unavailable resume',
    source: "produced: the senders' frame for session-adapters.ts:331",
    fields: { outcome: 'resume_unavailable' },
    worker: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    final: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
  },
  {
    name: 'an unavailable resume with injected fields',
    source: 'injected: senders send no detail with it',
    fields: { outcome: 'resume_unavailable', provider_error: listed, cause: 'agent_timeout' },
    worker: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    final: { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
  },
  {
    name: 'a failed turn alone',
    source: 'injected: every failed turn today carries a provider error or a cause',
    fields: { outcome: 'agent_turn_failed' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a listed provider error',
    source: "produced: the senders' frame for session-adapters.ts:317–323",
    fields: { outcome: 'agent_turn_failed', provider_error: listed },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed', provider_error: listed },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed', provider_error: listed },
  },
  {
    name: 'an unlisted provider error kind',
    source: 'injected: senders send normalized kinds',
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
    source: 'injected: a forged peer',
    fields: { outcome: 'agent_turn_failed', provider_error: 'rate_limit' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a provider error that is an array',
    source: 'injected: a forged peer',
    fields: { outcome: 'agent_turn_failed', provider_error: [listed] },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a registered cause',
    source:
      "produced: the senders' frame for a line over the frame limit (child-lifecycle.ts:573), on either route",
    fields: { outcome: 'agent_turn_failed', cause: 'agent_frame_capacity' },
    worker: {
      type: 'NativeSessionError',
      code: 'agent_turn_failed',
      cause: 'agent_frame_capacity',
    },
    final: {
      type: 'NativeSessionError',
      code: 'agent_turn_failed',
      cause: 'agent_frame_capacity',
    },
  },
  {
    name: 'the untyped cause',
    source: "produced: the senders' frame for an untyped error",
    fields: { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_unknown' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_unknown' },
  },
  {
    name: 'an unregistered cause',
    source: "injected: a newer peer's code",
    fields: { outcome: 'agent_turn_failed', cause: 'agent_invented_code' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a cause that is exception text',
    source: 'injected: a forged peer',
    fields: { outcome: 'agent_turn_failed', cause: 'API Error: secret' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a cause that is not a string',
    source: 'injected: a forged peer',
    fields: { outcome: 'agent_turn_failed', cause: 7 },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed' },
  },
  {
    name: 'a cause equal to the outcome',
    source: 'injected: senders leave it out',
    fields: { outcome: 'agent_turn_failed', cause: 'agent_turn_failed' },
    worker: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_turn_failed' },
    final: { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_turn_failed' },
  },
  {
    name: 'a login failure with both fields',
    source: 'injected: a login never has a cause',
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
    source: 'injected: refusals carry neither field',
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
    source: "produced: the senders' frame for session-adapters.ts:584",
    fields: { outcome: 'agent_policy_refused' },
    worker: { type: 'NativeSessionError', code: 'agent_policy_refused' },
    final: { type: 'NativeSessionError', code: 'agent_policy_refused' },
  },
  {
    // Neither reader treats it as an end: the supervisor refuses it as a request and the
    // coordinator, after the dispatched connection fails, keeps the slot.
    name: 'an unknown outcome',
    source: "injected: a newer peer's outcome",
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
  let closed: Promise<void> | undefined
  const worker = createNetServer((socket: Socket) => {
    closed = closes(socket)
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
  const settled = await isolatedToolTurnAt(socketPath)(
    context,
    { text: 'Opening', instructions: 'Rules', tools: [] },
    async () => ({}),
  ).then(
    () => undefined,
    (error: unknown) => error,
  )
  // The supervisor closes the worker's connection once it has the turn's end.
  await closed
  return settled
}

/** A frame's bytes on the wire: a four-byte big-endian length, then the JSON. */
function frameBytes(value: Record<string, unknown>) {
  const data = Buffer.from(JSON.stringify(value))
  const header = Buffer.alloc(4)
  header.writeUInt32BE(data.length)
  return Buffer.concat([header, data])
}

/** Resolves when `socket` closes, or fails the test after `ms`. */
function closes(socket: Duplex, ms = 5000) {
  return new Promise<void>((settle, fail) => {
    if (socket.destroyed) {
      settle()
      return
    }
    const timer = setTimeout(() => fail(new Error('connection_left_open')), ms)
    timer.unref()
    socket.once('close', () => {
      clearTimeout(timer)
      settle()
    })
  })
}

/**
 * The test's side of a connection: it keeps every byte the peer sends, so a test can read the
 * frames and then check that nothing follows them before the peer ends its stream.
 */
function wire(socket: Duplex) {
  let buffer = Buffer.alloc(0)
  let ended = false
  let wake = () => {}
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    wake()
  })
  socket.on('end', () => {
    ended = true
    wake()
  })
  const whole = () => buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE()
  const until = async (ready: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!ready()) {
      if (Date.now() > deadline || socket.destroyed) {
        throw new Error('wire_timeout')
      }
      await new Promise<void>((settle) => {
        wake = settle
        setTimeout(settle, 50).unref()
      })
    }
  }
  const rawFrame = async () => {
    await until(() => ended || whole())
    if (!whole()) {
      throw new Error('wire_ended')
    }
    const size = 4 + buffer.readUInt32BE()
    const frame = buffer.subarray(0, size)
    buffer = buffer.subarray(size)
    return frame
  }
  return {
    send: (value: Record<string, unknown>) => {
      socket.write(frameBytes(value))
    },
    rawFrame,
    frame: async () =>
      JSON.parse((await rawFrame()).subarray(4).toString('utf8')) as Record<string, unknown>,
    /** The bytes left after the frames read, once the peer has ended its stream. */
    end: async () => {
      await until(() => ended)
      return buffer
    },
  }
}

/** A sealed session input for the guest, which validates the manifest it is sent. */
function guestManifest(
  profile: 'shared-vm-agent/1' | 'shared-vm-agent/3' | 'synthetic-session/1',
  provider: Provider = 'claude',
) {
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
            agent: {
              provider,
              authentication: profile === 'shared-vm-agent/3' ? 'subscription' : 'api_key',
              model: provider === 'codex' ? 'gpt-test-one' : 'claude-opus-5-5',
            },
            settingsRevision: '1',
          },
    ),
  )
}

/** One request and reply through the provider proxy to the controlled provider. */
async function viaProxy(port: number) {
  const socket = createConnection({ port, host: '127.0.0.1' })
  try {
    socket.write('ping')
    const [reply] = (await once(socket, 'data')) as [Buffer]
    return String(reply)
  } finally {
    socket.destroy()
  }
}

type ControlledTurn = (proxyPort: number, events: string[]) => typeof nativeTurn

/**
 * The real tool worker entrypoint, listening, with a real provider proxy relaying to a controlled
 * provider and `turn` in place of the provider CLI. `events` records, in order, each frame the
 * worker writes, its end of the connection and the proxy's close; the turn may add its own.
 */
async function toolWorkerListening(t: TestContext, turn: ControlledTurn, provider: Provider) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-tool-worker-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const egressRoot = join(root, 'egress')
  await mkdir(egressRoot)
  const upstream = createNetServer((socket) => {
    socket.on('data', () => socket.write('pong'))
    socket.on('error', () => {})
  })
  upstream.listen(join(egressRoot, provider + '.sock'))
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const port = await freePort()
  const proxy = await providerProxy(provider, { port, egressRoot })
  t.after(() => proxy.close())

  const events: string[] = []
  const server = createNetServer()
  server.on('connection', (socket: Socket) => {
    const write = socket.write.bind(socket) as (...args: unknown[]) => boolean
    const end = socket.end.bind(socket) as (...args: unknown[]) => Socket
    socket.write = ((chunk: Buffer, ...rest: unknown[]) => {
      events.push('frame ' + chunk.subarray(4).toString('utf8'))
      return write(chunk, ...rest)
    }) as typeof socket.write
    socket.end = ((...args: unknown[]) => {
      events.push('socket end')
      return end(...args)
    }) as typeof socket.end
  })
  const socketPath = join(root, 'worker.sock')
  server.listen(socketPath)
  await once(server, 'listening')
  t.after(() => server.close())

  const running = runToolWorker({
    provider,
    delivery: 'file',
    server,
    proxy: {
      close: () => {
        events.push('proxy closed')
        return proxy.close()
      },
    },
    sessionsRoot: join(root, 'sessions'),
    runNative: turn(port, events),
  })
  return { socketPath, events, running, port }
}

/** The entrypoint as above, with the test as its supervisor, the command already sent. */
async function toolWorker(t: TestContext, turn: ControlledTurn, provider: Provider = 'claude') {
  const worker = await toolWorkerListening(t, turn, provider)
  const supervisor = createConnection(worker.socketPath)
  t.after(() => supervisor.destroy())
  await once(supervisor, 'connect')
  const peer = wire(supervisor)
  // The supervisor's command, as isolatedToolTurnAt sends it (tool-client.ts).
  peer.send({
    manifest: guestManifest('shared-vm-agent/3', provider),
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    opening: { text: 'Opening', instructions: 'Rules', tools: [] },
  })
  return { ...worker, peer, supervisor }
}

/** A promise with its resolver, to hold a controlled turn until the test lets it go. */
function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

test("the tool worker's frame for each end, sent before it ends the connection and closes its proxy", async (t) => {
  const ends = async (error: unknown) => {
    const worker = await toolWorker(t, () => async () => {
      if (error !== undefined) {
        throw error
      }
    })
    const frame = await worker.peer.rawFrame()
    assert.deepEqual(await worker.peer.end(), Buffer.alloc(0))
    await worker.running
    return { frame, events: worker.events }
  }
  const expected = (frame: Record<string, unknown>) => ({
    frame: frameBytes(frame),
    events: ['frame ' + JSON.stringify(frame), 'socket end', 'proxy closed'],
  })

  assert.deepEqual(await ends(undefined), expected({ outcome: 'done' }))
  for (const sent of SENT) {
    assert.deepEqual(await ends(sent.error), expected(sent.worker), sent.name)
  }

  // A pending reap sends nothing, so the supervisor confirms the reap itself.
  const reaping = await toolWorker(t, () => async () => {
    throw new ResearchReapPendingError()
  })
  assert.deepEqual(await reaping.peer.end(), Buffer.alloc(0))
  await reaping.running
  assert.deepEqual(reaping.events, ['socket end', 'proxy closed'])
})

test("the tool worker keeps its proxy through a held request, until its turn's end is sent", async (t) => {
  const proxied: string[] = []
  const events: string[] = []
  const worker = await toolWorker(t, (port) => async (_context, _opening, request) => {
    proxied.push(await viaProxy(port))
    // A progress request (native-turn.ts:90), without its optional fields.
    const reply = await request({ progress: true })
    events.push('reply ' + JSON.stringify(reply))
    proxied.push(await viaProxy(port))
  })
  assert.deepEqual(await worker.peer.frame(), { request: { progress: true } })

  // Held at the request: the worker has sent nothing more, and its proxy still relays.
  assert.equal(await viaProxy(worker.port), 'pong')
  assert.deepEqual(worker.events, ['frame {"request":{"progress":true}}'])

  // The coordinator's reply to progress (coordinator.ts), relayed by the supervisor.
  worker.peer.send({ ok: true })
  assert.deepEqual(await worker.peer.rawFrame(), frameBytes({ outcome: 'done' }))
  assert.deepEqual(await worker.peer.end(), Buffer.alloc(0))
  await worker.running
  assert.deepEqual(events, ['reply {"ok":true}'])
  assert.deepEqual(proxied, ['pong', 'pong'])
  assert.deepEqual(worker.events, [
    'frame {"request":{"progress":true}}',
    'frame {"outcome":"done"}',
    'socket end',
    'proxy closed',
  ])
  await assert.rejects(viaProxy(worker.port), { code: 'ECONNREFUSED' })
})

test('the tool worker takes one connection: its listener stops once it has accepted it', async (t) => {
  const started = deferred()
  const release = deferred()
  const worker = await toolWorker(t, () => async () => {
    started.resolve()
    await release.promise
  })
  await started.promise
  await assert.rejects(
    new Promise((settle, fail) => {
      const second = createConnection(worker.socketPath)
      second.once('connect', () => {
        second.destroy()
        settle(undefined)
      })
      second.once('error', fail)
    }),
    (error: NodeJS.ErrnoException) => ['ENOENT', 'ECONNREFUSED'].includes(error.code ?? ''),
  )
  release.resolve()
  assert.deepEqual(await worker.peer.rawFrame(), frameBytes({ outcome: 'done' }))
  assert.deepEqual(await worker.peer.end(), Buffer.alloc(0))
  await worker.running
})

test(
  "a supervisor that disconnects mid-turn aborts the worker's turn before its proxy closes",
  { timeout: 20_000 },
  async (t) => {
    const started = deferred()
    const worker = await toolWorker(t, () => async (context) => {
      started.resolve()
      await new Promise((settle) => context.signal.addEventListener('abort', settle))
      worker.events.push('turn aborted')
      throw new Error('turn_cancelled')
    })
    await started.promise
    worker.supervisor.destroy()
    await worker.running
    // Node ends the worker's side when the supervisor goes, and refuses the failure frame as a
    // write after that end, so it never reaches the wire. The turn aborts before the proxy closes.
    assert.deepEqual(worker.events, ['socket end', 'turn aborted', 'socket end', 'proxy closed'])
  },
)

test('a Codex rate limit crosses the real worker sender and the isolated guest with its detail', async (t) => {
  // Produced: a Codex turn error (session-adapters.ts:640–655), normalized as codexTurnError does.
  const codexFailure = () =>
    nse('agent_turn_failed', {
      providerError: providerError('codex', { kind: 'rateLimitExceeded', httpStatus: 429 }),
    })
  const failed = { outcome: 'agent_turn_failed', provider_error: codexRateLimit }

  // The worker's frame, to a test supervisor.
  const direct = await toolWorker(
    t,
    () => async () => {
      throw codexFailure()
    },
    'codex',
  )
  assert.deepEqual(await direct.peer.rawFrame(), frameBytes(failed))
  assert.deepEqual(await direct.peer.end(), Buffer.alloc(0))
  await direct.running

  // The same failure through the isolated guest: worker, real supervisor, guest final frame.
  const worker = await toolWorkerListening(
    t,
    () => async () => {
      throw codexFailure()
    },
    'codex',
  )
  const root = await guestRoot(t)
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    provider: 'codex',
    isolated: true,
    runNative: isolatedToolTurnAt(worker.socketPath),
  })
  assert.equal((await turn.coordinator.frame()).ready, protocol)
  // A tool turn's command, as the coordinator sends it (coordinator.ts, `command`).
  turn.coordinator.send({
    protocol,
    attemptId: randomUUID(),
    lineage: randomUUID(),
    turn: '1',
    manifest: guestManifest('shared-vm-agent/3', 'codex'),
    text: 'Opening',
    instructions: 'Rules',
    tools: [],
    protected_hosts: [],
    evidenceRelease: 1,
  })
  assert.deepEqual(await turn.coordinator.frame(), {
    failure: 'agent_turn_failed',
    provider_error: codexRateLimit,
  })
  assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'after the final frame')
  await serving
  await worker.running
  assert.deepEqual(worker.events, ['frame ' + JSON.stringify(failed), 'socket end', 'proxy closed'])
})

test('a memory kill crosses the real worker and the isolated guest, and its probe answer keeps it', async (t) => {
  // Produced: a tool worker's memory kill (child-lifecycle.ts:531), which only the tool route
  // reads (native-turn.ts:72–74).
  const memoryKill = () => nse('agent_memory_exhausted')
  const worker = await toolWorkerListening(
    t,
    () => async () => {
      throw memoryKill()
    },
    'claude',
  )
  const root = await guestRoot(t)
  const isolated = {
    ...guestOptions(root),
    provider: 'claude' as const,
    isolated: true,
  }
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...isolated,
    runNative: isolatedToolTurnAt(worker.socketPath),
  })
  assert.equal((await turn.coordinator.frame()).ready, protocol)
  // A tool turn's command, as the coordinator sends it (coordinator.ts, `command`).
  const command = {
    protocol,
    attemptId: randomUUID(),
    lineage: randomUUID(),
    turn: '1',
    manifest: guestManifest('shared-vm-agent/3'),
    text: 'Opening',
    instructions: 'Rules',
    tools: [],
    protected_hosts: [],
    evidenceRelease: 1,
  }
  turn.coordinator.send(command)
  assert.deepEqual(await turn.coordinator.frame(), {
    failure: 'agent_turn_failed',
    cause: 'agent_memory_exhausted',
  })
  await serving
  await worker.running

  // The isolated guest's journal probe reads the same end back from its detail record.
  const probe = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(probe.socket, isolated)
  assert.equal((await probe.coordinator.frame()).ready, protocol)
  probe.coordinator.send({ inspectTerminal: command })
  assert.deepEqual(await probe.coordinator.frame(), {
    terminalOutcome: 'agent_turn_failed',
    cause: 'agent_memory_exhausted',
  })
  await probing
})

test("the supervisor's reading of each worker frame", async (t) => {
  assert.deepEqual(decoded(await supervisorReads(t, { outcome: 'done' })), { settled: 'done' })
  for (const received of RECEIVED) {
    const error = await supervisorReads(t, received.fields)
    assert.deepEqual(decoded(error), received.worker, received.name)
  }
})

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
  const coordinator = wire(accepted[0])
  t.after(() => accepted[0].destroy())
  return { socket, coordinator, coordinatorSocket: accepted[0] }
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
  assert.equal((await turn.coordinator.frame()).ready, protocol)
  turn.coordinator.send(command)
  if (profile === 'synthetic-session/1') {
    assert.deepEqual(await turn.coordinator.frame(), { started: true })
    turn.coordinator.send({ ok: true })
  }
  // One terminal frame, then the guest ends its stream.
  const final = await turn.coordinator.frame()
  assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'after the final frame')
  await serving

  const probe = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(probe.socket, guestOptions(root))
  assert.equal((await probe.coordinator.frame()).ready, protocol)
  probe.coordinator.send({ inspectTerminal: command })
  const answer = await probe.coordinator.frame()
  assert.deepEqual(await probe.coordinator.end(), Buffer.alloc(0), 'after the probe answer')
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
  // The probe answer carries what the final frame did, from the journal's detail record.
  const answerFor = (final: Record<string, unknown>) => {
    const { failure, done: _done, ...fields } = final
    return { terminalOutcome: failure ?? 'done', ...fields }
  }
  // Each row's error is thrown from the plain guest's provider runner and from its synthetic
  // runner. A row produced only on the tool route is injected here; the guest's encoder doesn't
  // depend on the route, and the isolated-guest tests below give the produced memory kill. The
  // synthetic runner produces none of these itself, so its column is injected throughout.
  for (const sent of SENT) {
    const injected = sent.toolRouteOnly ? ' (injected on the plain guest)' : ''
    assert.deepEqual(
      await guestEnds(t, root, 'shared-vm-agent/1', sent.error),
      { final: sent.final, answer: sent.answer ?? answerFor(sent.final) },
      sent.name + injected,
    )
    assert.deepEqual(
      await guestEnds(t, root, 'synthetic-session/1', sent.error),
      { final: sent.synthetic, answer: sent.answer ?? answerFor(sent.synthetic) },
      sent.name + ' (synthetic, injected)',
    )
  }
})

/**
 * The plain guest's turn, whose provider runner resolves and whose own request path then aborts
 * the turn `ticks` microtasks later: a request that fails before any I/O (a body `Frames` can't
 * serialize) runs the guest's `abort.abort()` in its `catch` (guest-turn.ts, `request`).
 */
async function guestTurnAbortedAfter(t: TestContext, ticks: number) {
  const root = await guestRoot(t)
  const { command, path } = await journalledCommand(root)
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    runNative: async (_context, _opening, request) => {
      let gap: Promise<unknown> = Promise.resolve()
      for (let tick = 0; tick < ticks; tick += 1) {
        gap = gap.then(() => undefined)
      }
      void gap.then(() => request({ unserializable: 1n }).catch(() => undefined))
    },
  }).catch((error: Error) => error.name)
  assert.equal((await turn.coordinator.frame()).ready, protocol)
  turn.coordinator.send(command)
  const settled = await serving
  return { settled, entry: await readFile(path, 'utf8'), digest: commandDigest(command) }
}

/** A turn command for the real guest handler, and the path of its journal entry. */
async function journalledCommand(root: string) {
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
  const directory = join(root, 'sessions', command.lineage)
  await mkdir(directory, { recursive: true })
  return { command, path: join(directory, command.attemptId + '-1') }
}

test('a probe waits for an entry its original guest is still completing, then answers it', async (t) => {
  const root = await guestRoot(t)
  const { command, path } = await journalledCommand(root)
  const digest = commandDigest(command)
  // The original guest has synced its digest and passed its abort check.
  await writeFile(path, digest + '\n')
  const probe = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(probe.socket, guestOptions(root))
  assert.equal((await probe.coordinator.frame()).ready, protocol)
  probe.coordinator.send({ inspectTerminal: command })
  await new Promise((resolve) => setTimeout(resolve, 300))
  // It then appends its outcome line (journal.ts, journalEntry), completing the entry, and
  // publishes its record only after that, so this probe answers with the outcome alone.
  await appendFile(path, 'agent_turn_failed\n')
  assert.deepEqual(await probe.coordinator.frame(), { terminalOutcome: 'agent_turn_failed' })
  await probing

  // A later probe reads the record once it is published. Produced on the plain route: a line
  // over the frame limit (child-lifecycle.ts:573).
  await writeFile(path + '.detail', digest + '\n{"cause":"agent_frame_capacity"}\n')
  const again = await pairedGuestSocket(t, root)
  const probingAgain = serveGuestTurn(again.socket, guestOptions(root))
  assert.equal((await again.coordinator.frame()).ready, protocol)
  again.coordinator.send({ inspectTerminal: command })
  assert.deepEqual(await again.coordinator.frame(), {
    terminalOutcome: 'agent_turn_failed',
    cause: 'agent_frame_capacity',
  })
  await probingAgain
})

test("a probe of an abandoned entry ends with the coordinator's connection, without an answer", async (t) => {
  const root = await guestRoot(t)
  const { command, path } = await journalledCommand(root)
  await writeFile(path, commandDigest(command) + '\n')
  const probe = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(probe.socket, guestOptions(root)).then(
    () => 'answered',
    (error: Error) => error.message,
  )
  assert.equal((await probe.coordinator.frame()).ready, protocol)
  probe.coordinator.send({ inspectTerminal: command })
  await new Promise((resolve) => setTimeout(resolve, 300))
  // The coordinator's probe budget ends and closes the connection; the guest stops waiting.
  const closed = Date.now()
  probe.coordinatorSocket.destroy()
  assert.equal(await probing, 'turn_requires_reconciliation')
  assert.ok(Date.now() - closed < 2000, 'stopped with the connection')
  assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\n')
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
  const settled = await running
  // The coordinator closes the guest's connection once it has the turn's end.
  await closes(peer.socket)
  return settled
}

/**
 * What the coordinator settles a turn with when its connection drops after dispatch and the
 * journal probe on another connection gets `answer`.
 */
async function coordinatorReadsProbe(
  fixture: Awaited<ReturnType<typeof bridgeFixture>>,
  answer: Record<string, unknown>,
  provider: Provider = 'claude',
) {
  const peer = await fixture.guest(true, provider)
  const running = fixture.bridge.driver(coordinatorTurn, coordinatorContext(provider)).then(
    () => undefined,
    (error: unknown) => error,
  )
  const command = await peer.frames.read()
  const prober = await fixture.guest(true, provider)
  peer.socket.destroy()
  assert.deepEqual(await prober.frames.read(), { inspectTerminal: command })
  await prober.frames.send(answer)
  const settled = await running
  await closes(prober.socket)
  return settled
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
  // Produced rows are the guest's probe answer (guest-turn.ts, probeAnswer of the journal's
  // recorded end); each names the code whose end the journal recorded.
  const cases: [Record<string, unknown>, Record<string, unknown>][] = [
    // Produced: a done turn.
    [{ terminalOutcome: 'done' }, { settled: 'done' }],
    // Produced: session-adapters.ts:331, which records no detail.
    [
      { terminalOutcome: 'resume_unavailable' },
      { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    ],
    // Produced: native-turn.ts:46.
    [
      { terminalOutcome: 'agent_login_required' },
      { type: 'NativeSessionError', code: 'agent_login_required' },
    ],
    // Produced: an older guest's entry, or one whose detail record was not published.
    [
      { terminalOutcome: 'agent_turn_failed' },
      { type: 'NativeSessionError', code: 'agent_turn_failed' },
    ],
    // Produced: session-adapters.ts:308.
    [
      { terminalOutcome: 'agent_tool_refused' },
      { type: 'NativeSessionError', code: 'agent_tool_refused' },
    ],
    // Produced: session-adapters.ts:584.
    [
      { terminalOutcome: 'agent_policy_refused' },
      { type: 'NativeSessionError', code: 'agent_policy_refused' },
    ],
    // Produced on this plain route: a line over the frame limit (child-lifecycle.ts:573).
    [
      { terminalOutcome: 'agent_turn_failed', cause: 'agent_frame_capacity' },
      { type: 'NativeSessionError', code: 'agent_turn_failed', cause: 'agent_frame_capacity' },
    ],
    // Produced: Claude's failed result (session-adapters.ts:317–323).
    [
      { terminalOutcome: 'agent_turn_failed', provider_error: listed },
      { type: 'NativeSessionError', code: 'agent_turn_failed', provider_error: listed },
    ],
    // Produced: session-adapters.ts:289–291.
    [
      { terminalOutcome: 'agent_login_required', provider_error: login },
      { type: 'NativeSessionError', code: 'agent_login_required', provider_error: login },
    ],
    // Injected: a supervisor rebuilds a cause only without a provider error.
    [
      { terminalOutcome: 'agent_turn_failed', provider_error: listed, cause: 'agent_timeout' },
      {
        type: 'NativeSessionError',
        code: 'agent_turn_failed',
        provider_error: listed,
        cause: 'agent_timeout',
      },
    ],
    // Injected: a forged peer.
    [
      { terminalOutcome: 'agent_turn_failed', provider_error: forgedProviderError },
      { type: 'NativeSessionError', code: 'agent_turn_failed', provider_error: normalizedForgery },
    ],
    // Injected: a newer guest's cause this coordinator doesn't know.
    [
      { terminalOutcome: 'agent_turn_failed', cause: 'agent_invented_code' },
      { type: 'NativeSessionError', code: 'agent_turn_failed' },
    ],
    // Injected: senders send no detail with it.
    [
      { terminalOutcome: 'resume_unavailable', cause: 'agent_timeout' },
      { type: 'SessionResumeUnavailable', code: 'resume_unavailable' },
    ],
    // Injected: a removal receipt answers only a removal probe.
    [
      { terminalOutcome: 'worker_removed' },
      { type: 'ResearchReapPendingError', message: 'research_reap_unconfirmed' },
    ],
    // Injected: an outcome no journal records.
    [
      { terminalOutcome: 'agent_timeout' },
      { type: 'ResearchReapPendingError', message: 'research_reap_unconfirmed' },
    ],
    // Injected: an empty answer.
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

test("a resent command gets the first report's outcome, cause and provider error, without running again", async (t) => {
  const root = await guestRoot(t)
  const cases: [string, unknown][] = [
    // Produced on this plain route: a line over the frame limit (child-lifecycle.ts:573) and Claude's
    // failed result (session-adapters.ts:316–323).
    ['a frame over the limit', nse('agent_turn_failed', { cause: nse('agent_frame_capacity') })],
    ['a failed result', nse('agent_turn_failed', { providerError: listed })],
    // Produced: an admission timeout (claude-session-admission.ts:110).
    ['an admission timeout', nse('agent_admission_timeout')],
    // Injected: both fields, so a replay that drops either is caught.
    [
      'both fields',
      nse('agent_turn_failed', { providerError: listed, cause: nse('agent_frame_capacity') }),
    ],
    // Produced: an untyped error, sent with the cause agent_unknown.
    ['an untyped failure', new Error('untyped')],
  ]
  for (const [name, error] of cases) {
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
          throw error
        },
      })
      assert.equal((await turn.coordinator.frame()).ready, protocol)
      turn.coordinator.send(command)
      const final = await turn.coordinator.frame()
      assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'after the final frame')
      await serving
      return final
    }

    const fieldsOf = (frame: Record<string, unknown>) => ({
      failure: frame.failure,
      provider_error: frame.provider_error,
      cause: frame.cause,
    })
    const first = await serve()
    const replayed = await serve()
    assert.deepEqual(fieldsOf(replayed), fieldsOf(first), name)
    assert.equal(runs, 1, name)
  }
})

test('a replayed admission timeout carries its cause in the final frame', async (t) => {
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
  const serve = async () => {
    const turn = await pairedGuestSocket(t, root)
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(root),
      runNative: async () => {
        throw nse('agent_admission_timeout')
      },
    })
    assert.equal((await turn.coordinator.frame()).ready, protocol)
    turn.coordinator.send(command)
    const final = await turn.coordinator.frame()
    await serving
    return final
  }
  await serve()
  // The frame startup-timeouts.test.ts decodes as an older coordinator does.
  assert.deepEqual(await serve(), {
    failure: 'agent_turn_failed',
    cause: 'agent_admission_timeout',
  })
})

test('both receiving hops keep a Codex provider error for a Codex turn', async (t) => {
  // Produced: a Codex turn's failed frame (session-adapters.ts:640–655, through workerFailure).
  const frame = { outcome: 'agent_turn_failed', provider_error: codexRateLimit }
  assert.deepEqual(decoded(await supervisorReads(t, frame, 'codex')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimit,
  })
  // Injected: a Codex kind on a Claude route.
  assert.deepEqual(decoded(await supervisorReads(t, frame, 'claude')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimitAsClaude,
  })

  const fixture = await bridgeFixture(t)
  // Produced: the guest's final frame for the same failure (guest-turn.ts, finalFrame).
  const final = { failure: 'agent_turn_failed', provider_error: codexRateLimit }
  assert.deepEqual(decoded(await coordinatorReadsFinal(fixture, final, 'codex')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimit,
  })
  // Injected: a Codex kind on a Claude route.
  assert.deepEqual(decoded(await coordinatorReadsFinal(fixture, final, 'claude')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimitAsClaude,
  })

  // Produced: the guest's probe answer for the same failure (guest-turn.ts, probeAnswer of the
  // journal's recorded end).
  const answer = { terminalOutcome: 'agent_turn_failed', provider_error: codexRateLimit }
  assert.deepEqual(decoded(await coordinatorReadsProbe(fixture, answer, 'codex')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
    provider_error: codexRateLimit,
  })
  // Injected: a Codex kind on a Claude route.
  assert.deepEqual(decoded(await coordinatorReadsProbe(fixture, answer, 'claude')), {
    type: 'NativeSessionError',
    code: 'agent_turn_failed',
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
  // Injected: a cause on a refusal, which no worker sends.
  assert.deepEqual(
    await dropEvents(() =>
      supervisorReads(t, { outcome: 'agent_tool_refused', cause: 'agent_timeout' }),
    ),
    [dropped('worker', 'cause', 'not_accepted')],
  )
  // Produced on the tool route, which this supervisor serves: a memory kill's frame
  // (child-lifecycle.ts:531) and Claude's failed result's (session-adapters.ts:317–323).
  for (const frame of [
    { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    { outcome: 'agent_turn_failed', provider_error: listed },
  ]) {
    assert.deepEqual(await dropEvents(() => supervisorReads(t, frame)), [], JSON.stringify(frame))
  }

  const fixture = await bridgeFixture(t)
  // Injected: a newer guest's cause.
  assert.deepEqual(
    await dropEvents(() =>
      coordinatorReadsFinal(fixture, {
        failure: 'agent_turn_failed',
        cause: 'agent_invented_code',
      }),
    ),
    [dropped('final', 'cause', 'unregistered')],
  )
  // Produced: the plain guest's final frames for a line over the frame limit (child-lifecycle.ts:573) and
  // Claude's failed result.
  for (const frame of [
    { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' },
    { failure: 'agent_turn_failed', provider_error: listed },
  ]) {
    assert.deepEqual(
      await dropEvents(() => coordinatorReadsFinal(fixture, frame)),
      [],
      JSON.stringify(frame),
    )
  }

  // Injected: a cause no guest records.
  assert.deepEqual(
    await dropEvents(() =>
      coordinatorReadsProbe(fixture, {
        terminalOutcome: 'agent_turn_failed',
        cause: 'agent_invented_code',
      }),
    ),
    [dropped('probe', 'cause', 'unregistered')],
  )
  // Produced: the guest's probe answers, an older guest's and a newer one's with detail
  // (guest-turn.ts, probeAnswer).
  for (const answer of [
    { terminalOutcome: 'agent_turn_failed' },
    { terminalOutcome: 'agent_turn_failed', cause: 'agent_frame_capacity' },
  ]) {
    assert.deepEqual(
      await dropEvents(() => coordinatorReadsProbe(fixture, answer)),
      [],
      JSON.stringify(answer),
    )
  }
})

test("the guest's journal checks the abort in the microtask its native turn's end reaches it", async (t) => {
  // The boundary on this Node: an abort two microtasks after the provider runner returns lands
  // after the journal's check, so the outcome is submitted; one tick earlier lands before it.
  // A continuation added anywhere between the runner and the check moves the boundary.
  const before = await guestTurnAbortedAfter(t, 1)
  assert.equal(before.settled, 'AbortError')
  assert.equal(before.entry, before.digest + '\n')
  const after = await guestTurnAbortedAfter(t, 2)
  assert.equal(after.settled, undefined)
  assert.equal(after.entry, after.digest + '\ndone\n')
})
