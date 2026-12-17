import { captureLogs, type CapturedLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
// Characterizes what each VM hop writes and reads at a turn's end: the tool worker's frame and
// the supervisor's reading of it, the guest's final frame and the coordinator's reading of it,
// and the probe answer. Expected values are written out; none is computed by the code under test.
// Each fixture row names its source: `produced` cites the code that sends it today, and
// `injected` marks input no current sender produces (a newer or forged peer, or a mutated error).
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
import { deferred, testCleanup, type TestHooks } from '@invimport/test-kit'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { serveGuestTurn } from './turns/guest-turn.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import { NativeSessionError, providerError } from '#/agents/failures/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import {
  closes,
  frameBytes,
  guestManifest,
  guestOptions,
  GUEST_CREDENTIAL,
  guestCredential,
  guestRoot,
  pairedGuestSocket,
  toolWorker,
  toolWorkerListening,
  viaProxy,
  type Provider,
  bridgeFixture,
  coordinatorContext,
  coordinatorTurn,
} from '#test/support/vm-hops.ts'

useSystemClock()

describe('shared-vm-turn-end', () => {
  // Claude's failed result (session-adapters.ts:289–296).
  const listed = { kind: 'invalid_request', result: 'error_during_execution', http_status: 400 }
  // Codex's turn error `{ codexErrorInfo: { rateLimitExceeded: { httpStatusCode: 429 } } }`
  // (session-adapters.ts:684–705, codexTurnError). A Claude reader keeps only the status.
  const codexRateLimit = { kind: 'rateLimitExceeded', result: null, http_status: 429 }
  const codexRateLimitAsClaude = { kind: 'unknown', result: null, http_status: 429 }
  // Claude's sign-in failure (session-adapters.ts:255–262).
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
      source: 'produced: child-lifecycle.ts:532',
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
    },
    {
      name: 'an untyped error',
      source: 'produced: worker-turn.ts, invalid_tool_worker_route',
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
  const RECEIVED: {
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
      source: "produced: the senders' frame for child-lifecycle.ts:532",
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
  async function supervisorReads(
    t: TestHooks,
    frame: Record<string, unknown>,
    provider: Provider = 'claude',
  ) {
    const root = await mkdtemp(join(tmpdir(), 'turn-end-worker-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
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
    testCleanup(t).after(() => worker.close())
    const context = {
      manifest: { agent: { provider } } as unknown as SessionInputDto,
      cwd: root,
      signal: AbortSignal.timeout(5000),
      identity: { attemptId: 'a', turn: '1', lineage: 'l' },
    } satisfies SessionDriverContext
    const settled = await isolatedToolTurnAt(socketPath, {
      route: provider,
      version_id: '1'.repeat(32),
      run_id: randomUUID(),
    })(context, { text: 'Opening', instructions: 'Rules', tools: [] }, async () => ({})).then(
      () => undefined,
      (error: unknown) => error,
    )
    // The supervisor closes the worker's connection once it has the turn's end.
    await closed
    return settled
  }

  /** A frame's bytes on the wire: a four-byte big-endian length, then the JSON. */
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
      // A progress request (native-turn.ts:104), without its optional fields.
      const reply = await request({ progress: true })
      events.push('reply ' + JSON.stringify(reply))
      proxied.push(await viaProxy(port))
    })
    assert.deepEqual(await worker.peer.frame(), { request: { progress: true } })

    // Held at the request: the worker has sent nothing more, and its proxy still relays.
    assert.strictEqual(await viaProxy(worker.port), 'pong')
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
    await expect(viaProxy(worker.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  test('the tool worker takes one connection: its listener stops once it has accepted it', async (t) => {
    const started = deferred()
    const release = deferred()
    const worker = await toolWorker(t, () => async () => {
      started.resolve()
      await release.promise
    })
    await started.promise
    await expect(
      new Promise((settle, fail) => {
        const second = createConnection(worker.socketPath)
        second.once('connect', () => {
          second.destroy()
          settle(undefined)
        })
        second.once('error', fail)
      }),
    ).rejects.toSatisfy(
      (value) =>
        ((error: NodeJS.ErrnoException) => ['ENOENT', 'ECONNREFUSED'].includes(error.code ?? ''))(
          value,
        ) === true,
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
    // Produced: a Codex turn error (session-adapters.ts:684–705), normalized as codexTurnError does.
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
      ...guestOptions(root, 'codex'),
      isolated: true,
      runNative: isolatedToolTurnAt(worker.socketPath, worker.credential),
    })
    assert.strictEqual((await turn.coordinator.frame()).ready, protocol)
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
      credential: guestCredential('codex'),
    })
    assert.deepEqual(await turn.coordinator.frame(), {
      failure: 'agent_turn_failed',
      provider_error: codexRateLimit,
    })
    assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'after the final frame')
    await serving
    await worker.running
    assert.deepEqual(worker.events, [
      'frame ' + JSON.stringify(failed),
      'socket end',
      'proxy closed',
    ])
  })

  test("the supervisor's reading of each worker frame", async (t) => {
    assert.deepEqual(decoded(await supervisorReads(t, { outcome: 'done' })), { settled: 'done' })
    for (const received of RECEIVED) {
      const error = await supervisorReads(t, received.fields)
      assert.deepEqual(decoded(error), received.worker, received.name)
    }
  })

  /**
   * One turn served by the real guest handler, ending with `error` (or done), and the frames the
   * coordinator then reads: the final frame, and the answer a later probe of the same command gets.
   */
  async function guestEnds(
    t: TestHooks,
    root: string,
    profile: 'shared-vm-agent/1' | 'synthetic-session/1',
    error: unknown,
  ) {
    const route = profile === 'synthetic-session/1' ? 'none' : 'claude-key'
    const command = {
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest: guestManifest(profile),
      text: 'Opening',
      instructions: 'Rules',
      tools: [],
      credential: guestCredential(route),
    }

    const end = async () => {
      if (error !== undefined) {
        throw error
      }
    }

    const turn = await pairedGuestSocket(t, root)
    const serving = serveGuestTurn(turn.socket, {
      ...guestOptions(root, route),
      runNative: end,
      runSynthetic: async () => {
        await end()
        return undefined as never
      },
    })
    assert.strictEqual((await turn.coordinator.frame()).ready, protocol)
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
    const probing = serveGuestTurn(probe.socket, guestOptions(root, route))
    assert.strictEqual((await probe.coordinator.frame()).ready, protocol)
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
  /** What the coordinator settles a turn with when its guest sends `frame` as its last. */
  async function coordinatorReadsFinal(
    fixture: Awaited<ReturnType<typeof bridgeFixture>>,
    frame: Record<string, unknown>,
    provider: Provider = 'claude',
  ) {
    const peerOffer = await fixture.guest(false, provider)
    const running = fixture.bridge.driver(coordinatorTurn, coordinatorContext(provider)).then(
      () => undefined,
      (error: unknown) => error,
    )
    const peer = await peerOffer.greeted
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
  ) {
    const peerOffer = await fixture.guest(true)
    const running = fixture.bridge.driver(coordinatorTurn, coordinatorContext()).then(
      () => undefined,
      (error: unknown) => error,
    )
    const peer = await peerOffer.greeted
    const command = await peer.frames.read()
    const proberOffer = await fixture.guest(true)
    peer.socket.destroy()
    const prober = await proberOffer.greeted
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
    // The first six are produced by the guest's probe (guest-turn.ts, probeAnswer of the journal's
    // outcome), and so is `worker_removed`, for a run removed with no terminal journal; the rest are
    // injected: a newer guest's detail, an unknown outcome and an empty answer.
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
        { type: 'NativeSessionError', code: 'agent_process_failed' },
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
      credential: GUEST_CREDENTIAL,
    }
    let runs = 0
    const serve = async () => {
      const turn = await pairedGuestSocket(t, root)
      const serving = serveGuestTurn(turn.socket, {
        ...guestOptions(root),
        runNative: async () => {
          runs += 1
          // Injected: both fields, so a replay that leaks either is caught.
          throw nse('agent_turn_failed', {
            providerError: listed,
            cause: nse('agent_memory_exhausted'),
          })
        },
      })
      assert.strictEqual((await turn.coordinator.frame()).ready, protocol)
      turn.coordinator.send(command)
      const final = await turn.coordinator.frame()
      assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0), 'after the final frame')
      await serving
      return final
    }

    assert.deepEqual(await serve(), {
      failure: 'agent_turn_failed',
      provider_error: listed,
      cause: 'agent_memory_exhausted',
    })
    assert.deepEqual(await serve(), { failure: 'agent_turn_failed' })
    assert.strictEqual(runs, 1)
  })

  test('both receiving hops keep a Codex provider error for a Codex turn', async (t) => {
    // Produced: a Codex turn's failed frame (session-adapters.ts:684–705, through workerFailure).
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
  })

  /** The `turn_end_field_dropped` records `log` gains while `run` settles, without the envelope. */
  async function dropEvents(log: CapturedLogs, run: () => Promise<unknown>) {
    const before = log.records.length
    await run()
    return log.records
      .slice(before)
      .filter((record) => record.event === 'turn_end_field_dropped')
      .map(({ time: _time, level: _level, role: _role, ...fields }) => fields)
  }

  const dropped = (hop: string, field: string, reason: string) => ({
    event: 'turn_end_field_dropped',
    hop,
    field,
    reason,
  })

  test('each receiving hop logs a field it drops, and nothing for an ordinary frame', async (t) => {
    // The newest capture receives the records: this one until the bridge fixture starts its own.
    const workerLog = captureLogs(t)
    // Injected: a cause on a refusal, which no worker sends.
    assert.deepEqual(
      await dropEvents(workerLog, () =>
        supervisorReads(t, { outcome: 'agent_tool_refused', cause: 'agent_timeout' }, 'claude'),
      ),
      [dropped('worker', 'cause', 'not_accepted')],
    )
    // Produced: a memory kill's frame (child-lifecycle.ts:532) and Claude's failed result's
    // (session-adapters.ts:289–296).
    for (const frame of [
      { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
      { outcome: 'agent_turn_failed', provider_error: listed },
    ]) {
      assert.deepEqual(
        await dropEvents(workerLog, () => supervisorReads(t, frame, 'claude')),
        [],
        JSON.stringify(frame),
      )
    }

    const fixture = await bridgeFixture(t)
    // Injected: a newer guest's cause.
    assert.deepEqual(
      await dropEvents(fixture.log, () =>
        coordinatorReadsFinal(fixture, {
          failure: 'agent_turn_failed',
          cause: 'agent_invented_code',
        }),
      ),
      [dropped('final', 'cause', 'unregistered')],
    )
    // Produced: the guest's final frames for the same two failures.
    for (const frame of [
      { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
      { failure: 'agent_turn_failed', provider_error: listed },
    ]) {
      assert.deepEqual(
        await dropEvents(fixture.log, () => coordinatorReadsFinal(fixture, frame)),
        [],
        JSON.stringify(frame),
      )
    }

    // Injected: a newer guest's probe detail, dropped until the probe accepts it.
    assert.deepEqual(
      await dropEvents(fixture.log, () =>
        coordinatorReadsProbe(fixture, {
          terminalOutcome: 'agent_turn_failed',
          cause: 'agent_memory_exhausted',
        }),
      ),
      [dropped('probe', 'cause', 'not_accepted')],
    )
    // Produced: the guest's probe answer (guest-turn.ts, probeAnswer).
    assert.deepEqual(
      await dropEvents(fixture.log, () =>
        coordinatorReadsProbe(fixture, { terminalOutcome: 'agent_turn_failed' }),
      ),
      [],
    )
  })
})
