// The turn-end fixtures shared by the unit and functional turn-end tests: what each hop sends and
// reads for every end, with the source of each row, and the supervisor's reading of a frame.
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createNetServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import { closes, type Provider } from './vm-wire.ts'
import type { TestScope } from './test-scope.ts'

// Claude's failed result (session-adapters.ts:289–296).
export const listed = {
  kind: 'invalid_request',
  result: 'error_during_execution',
  http_status: 400,
}

// Claude's sign-in failure (session-adapters.ts:255–262).
export const login = { kind: 'authentication_failed', result: null, http_status: null }

export const forgedProviderError = { kind: 'API Error: secret', result: 'x', http_status: 7 }

export const normalizedForgery = { kind: 'unknown', result: null, http_status: null }

/** What a rebuilt error says, independent of how the code under test builds it. */
export function decoded(error: unknown) {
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

export function nse(code: string, options?: ConstructorParameters<typeof NativeSessionError>[1]) {
  return new NativeSessionError(code, options)
}

/** A typed error whose message is not its code. */
export function renamed(code: string, message: string) {
  const error = nse(code)
  error.message = message
  return error
}

/** An unavailable resume carrying detail of its own. */
export function resumeWith(message: string, cause?: string) {
  const error = new SessionResumeUnavailable()
  error.message = message
  if (cause) {
    Object.defineProperty(error, 'cause', { value: nse(cause) })
  }
  return error
}

/** Each error a turn can end with, and the frame each sender writes for it. */
export const SENT: {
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
    source: 'produced: session-adapters.ts:354',
    error: new SessionResumeUnavailable(),
    worker: { outcome: 'resume_unavailable' },
    final: { failure: 'resume_unavailable' },
    synthetic: { failure: 'resume_unavailable' },
  },
  {
    name: 'a login failure',
    source: 'produced: native-turn.ts:62',
    error: nse('agent_login_required'),
    worker: { outcome: 'agent_login_required' },
    final: { failure: 'agent_login_required' },
    synthetic: { failure: 'agent_login_required' },
  },
  {
    name: 'a login failure with a provider error',
    source: 'produced: session-adapters.ts:260–262',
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
    source: 'produced: session-adapters.ts:289–296',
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
    // Only a tool worker reads the cgroup count (native-turn.ts:76–77).
    source: 'produced: child-lifecycle.ts:533, on the tool route',
    toolRouteOnly: true,
    error: nse('agent_memory_exhausted'),
    worker: { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    final: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
    synthetic: { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
  },
  {
    name: 'an invalid protocol',
    source: 'produced: child.ts:343',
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
    source: 'produced: session-adapters.ts:279',
    error: nse('agent_tool_refused'),
    worker: { outcome: 'agent_tool_refused' },
    final: { failure: 'agent_tool_refused' },
    synthetic: { failure: 'agent_tool_refused' },
  },
  {
    name: 'a policy refusal',
    source: 'produced: session-adapters.ts:606',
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
export const RECEIVED: {
  name: string
  source: string
  fields: Record<string, unknown>
  worker: Record<string, unknown>
  final: Record<string, unknown>
}[] = [
  {
    name: 'an unavailable resume',
    source: "produced: the senders' frame for session-adapters.ts:354",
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
    source: "produced: the senders' frame for session-adapters.ts:289–296",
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
      "produced: the senders' frame for a line over the frame limit (child-lifecycle.ts:574), on either route",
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
    source: "produced: the senders' frame for session-adapters.ts:606",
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
export async function supervisorReads(
  scope: TestScope,
  frame: Record<string, unknown>,
  provider: Provider = 'claude',
) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-worker-'))
  scope.resource(() => rm(root, { recursive: true, force: true }))
  const socketPath = join(root, 'worker.sock')
  let closed: Promise<void> | undefined
  const worker = createNetServer((socket: Socket) => {
    scope.socket(socket)
    closed = closes(socket)
    const frames = new Frames(socket)
    void (async () => {
      await frames.read()
      await frames.send(frame)
    })().catch(() => socket.destroy())
  })
  worker.listen(socketPath)
  await once(worker, 'listening')
  scope.resource(() => worker.close())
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
