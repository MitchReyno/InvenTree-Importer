import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
// Table tests of the turn-end codec: one fact per turn end, and per envelope what is sent and
// what is kept on receipt. The hops' wire behaviour is characterized in shared-vm-turn-end.test.ts.
// Rows marked `produced` cite the code that sends that error or frame today; `injected` rows are
// input no current sender produces (a newer or forged peer, or a mutated error).
import { assert, test, describe } from 'vitest'
import {
  NativeSessionError,
  type ProviderErrorDto,
  type RefusedToolDto,
} from '#/agents/failures/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import {
  finalFrame,
  probeAnswer,
  dropReporter,
  readFinalFrame,
  readProbeAnswer,
  readWorkerFrame,
  turnEndError,
  turnEndOf,
  workerFailure,
  workerFrame,
  type FieldDrop,
  type TurnEnd,
} from './turn-end.ts'

useSystemClock()

describe('shared-vm-turn-end-codec', () => {
  // Claude's failed result (session-adapters.ts:289–296).
  const listed: ProviderErrorDto = {
    kind: 'invalid_request',
    result: 'error_during_execution',
    http_status: 400,
  }
  // Claude's sign-in failure (session-adapters.ts:255–262).
  const login: ProviderErrorDto = {
    kind: 'authentication_failed',
    result: null,
    http_status: null,
  }
  // A Codex turn error (session-adapters.ts:684–705), as codexTurnError normalizes it.
  const codexRateLimit: ProviderErrorDto = {
    kind: 'rateLimitExceeded',
    result: null,
    http_status: 429,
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

  test('turnEndOf maps each error to one turn end', () => {
    const cases: [string, unknown, TurnEnd][] = [
      // produced: session-adapters.ts:354
      ['an unavailable resume', new SessionResumeUnavailable(), { outcome: 'resume_unavailable' }],
      // produced: native-turn.ts:62
      ['a login failure', nse('agent_login_required'), { outcome: 'agent_login_required' }],
      // produced: session-adapters.ts:260–262
      [
        'a login failure with a provider error',
        nse('agent_login_required', { providerError: login }),
        { outcome: 'agent_login_required', providerError: login },
      ],
      // produced: session-adapters.ts:289–296
      [
        'a failed turn with a provider error',
        nse('agent_turn_failed', { providerError: listed }),
        { outcome: 'agent_turn_failed', providerError: listed },
      ],
      // produced: the supervisor's rebuild of a memory kill's worker frame (tool-client.ts)
      [
        'a wrapped cause',
        nse('agent_turn_failed', { cause: nse('agent_memory_exhausted') }),
        { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
      ],
      // produced: child.ts:343
      [
        'a specific code',
        nse('agent_protocol_invalid'),
        { outcome: 'agent_turn_failed', cause: 'agent_protocol_invalid' },
      ],
      // produced: any untyped throw, such as worker-turn.ts's invalid_tool_worker_route
      [
        'an untyped error',
        new Error('secret detail'),
        { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
      ],
      // injected: no VM turn throws it untyped
      [
        'an untyped error named like a login',
        new Error('agent_login_required'),
        { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
      ],
      // produced: session-adapters.ts:279 and :606
      ['a tool refusal', nse('agent_tool_refused'), { outcome: 'agent_tool_refused' }],
      ['a policy refusal', nse('agent_policy_refused'), { outcome: 'agent_policy_refused' }],
      // injected: the fact keeps the refusal's provider error; each envelope decides whether to
      // send it.
      [
        'a refusal with a provider error and a cause',
        nse('agent_tool_refused', { providerError: listed, cause: nse('agent_timeout') }),
        { outcome: 'agent_tool_refused', providerError: listed, cause: 'agent_timeout' },
      ],
    ]
    for (const [name, error, expected] of cases) {
      assert.deepEqual(turnEndOf(error), expected, name)
    }
  })

  // All injected: mutated errors, which pin the worker's own order against the guest's.
  test("the worker decides a failure's outcome in its own order, the guest in another", () => {
    const cases: [string, unknown, Record<string, unknown>, TurnEnd][] = [
      [
        'a failed turn whose message is the login code',
        renamed('agent_turn_failed', 'agent_login_required'),
        { outcome: 'agent_login_required', cause: 'agent_turn_failed' },
        { outcome: 'agent_turn_failed' },
      ],
      [
        'a login code with another message',
        renamed('agent_login_required', 'expired'),
        { outcome: 'agent_turn_failed', cause: 'agent_login_required' },
        { outcome: 'agent_login_required' },
      ],
      [
        'a refusal whose message is the login code',
        renamed('agent_tool_refused', 'agent_login_required'),
        { outcome: 'agent_tool_refused' },
        { outcome: 'agent_tool_refused' },
      ],
      // The worker reads an unavailable resume's message and cause; the guest reads neither.
      [
        'an unavailable resume whose message is the login code',
        resumeWith('agent_login_required'),
        { outcome: 'agent_login_required', cause: 'resume_unavailable' },
        { outcome: 'resume_unavailable' },
      ],
      [
        'an unavailable resume with a wrapped cause',
        resumeWith('resume_unavailable', 'agent_timeout'),
        { outcome: 'resume_unavailable', cause: 'agent_timeout' },
        { outcome: 'resume_unavailable' },
      ],
    ]
    for (const [name, error, worker, guest] of cases) {
      assert.deepEqual(workerFailure(error), worker, name)
      assert.deepEqual(turnEndOf(error), guest, name)
    }
  })

  test('the worker and final envelopes send the same fields under their own keys', () => {
    const cases: [string, TurnEnd, Record<string, unknown>, Record<string, unknown>][] = [
      // produced: a finished turn (worker-turn.ts, guest-turn.ts)
      ['done', { outcome: 'done' }, { outcome: 'done' }, { done: true }],
      // produced: session-adapters.ts:354
      [
        'an unavailable resume',
        { outcome: 'resume_unavailable' },
        { outcome: 'resume_unavailable' },
        { failure: 'resume_unavailable' },
      ],
      // produced: session-adapters.ts:289–296
      [
        'a failed turn with a provider error',
        { outcome: 'agent_turn_failed', providerError: listed },
        { outcome: 'agent_turn_failed', provider_error: listed },
        { failure: 'agent_turn_failed', provider_error: listed },
      ],
      // produced: session-adapters.ts:684–705
      [
        'a Codex failed turn with a provider error',
        { outcome: 'agent_turn_failed', providerError: codexRateLimit },
        { outcome: 'agent_turn_failed', provider_error: codexRateLimit },
        { failure: 'agent_turn_failed', provider_error: codexRateLimit },
      ],
      // produced: child-lifecycle.ts:532
      [
        'a failed turn with a cause',
        { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
        { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
        { failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
      ],
      // injected: no turn fails with both a provider error and a cause
      [
        'a failed turn with both fields',
        { outcome: 'agent_turn_failed', providerError: listed, cause: 'agent_timeout' },
        { outcome: 'agent_turn_failed', provider_error: listed, cause: 'agent_timeout' },
        { failure: 'agent_turn_failed', provider_error: listed, cause: 'agent_timeout' },
      ],
      // produced: session-adapters.ts:260–262
      [
        'a login failure with a provider error',
        { outcome: 'agent_login_required', providerError: login },
        { outcome: 'agent_login_required', provider_error: login },
        { failure: 'agent_login_required', provider_error: login },
      ],
      // injected: refusals carry neither field
      [
        'a refusal sends its cause but not its provider error',
        { outcome: 'agent_tool_refused', providerError: listed, cause: 'agent_timeout' },
        { outcome: 'agent_tool_refused', cause: 'agent_timeout' },
        { failure: 'agent_tool_refused', cause: 'agent_timeout' },
      ],
      // injected: senders never hold a cause equal to the outcome
      [
        'a cause equal to the outcome is not sent',
        { outcome: 'agent_turn_failed', cause: 'agent_turn_failed' },
        { outcome: 'agent_turn_failed' },
        { failure: 'agent_turn_failed' },
      ],
      // injected: no code is empty
      [
        'an empty cause is sent by the worker only',
        { outcome: 'agent_turn_failed', cause: '' },
        { outcome: 'agent_turn_failed', cause: '' },
        { failure: 'agent_turn_failed' },
      ],
    ]
    for (const [name, end, worker, final] of cases) {
      assert.deepEqual(workerFrame(end), worker, name)
      assert.deepEqual(finalFrame(end), final, name)
    }
    for (const [name, end, , final] of cases) {
      const { failure, done: _done, ...fields } = final as Record<string, unknown>
      const answer = { terminalOutcome: failure ?? 'done', ...fields }
      assert.deepEqual(probeAnswer(end), answer, name)
    }
  })

  type Reader = (
    frame: Record<string, unknown>,
    report: (drop: FieldDrop) => void,
  ) => TurnEnd | undefined

  const READERS: Record<'worker' | 'final', { key: string; read: Reader }> = {
    worker: { key: 'outcome', read: (frame, report) => readWorkerFrame(frame, 'claude', report) },
    final: { key: 'failure', read: (frame, report) => readFinalFrame(frame, 'claude', report) },
  }

  /** Reads `fields` under the envelope's outcome key, returning the end and the drops reported. */
  function read(envelope: 'worker' | 'final', outcome: string, fields: Record<string, unknown>) {
    const drops: FieldDrop[] = []
    const { key, read: reader } = READERS[envelope]
    const end = reader({ [key]: outcome, ...fields }, (drop) => drops.push(drop))
    return { end, drops }
  }

  test('each provider error shape is kept, normalized or dropped with its reason', () => {
    for (const envelope of ['worker', 'final'] as const) {
      // Only `listed` is produced; every other shape is injected by a forged peer.
      const cases: [string, unknown, TurnEnd, FieldDrop[]][] = [
        ['listed', listed, { outcome: 'agent_turn_failed', providerError: listed }, []],
        // An unlisted kind is normalized to unknown, not dropped.
        [
          'unlisted kind',
          { kind: 'API Error: secret', result: 'x', http_status: 7 },
          {
            outcome: 'agent_turn_failed',
            providerError: { kind: 'unknown', result: null, http_status: null },
          },
          [],
        ],
        [
          'a string',
          'rate_limit',
          { outcome: 'agent_turn_failed' },
          [{ hop: envelope, field: 'provider_error', reason: 'not_an_object' }],
        ],
        [
          'an array',
          [listed],
          { outcome: 'agent_turn_failed' },
          [{ hop: envelope, field: 'provider_error', reason: 'not_an_object' }],
        ],
        [
          'null',
          null,
          { outcome: 'agent_turn_failed' },
          [{ hop: envelope, field: 'provider_error', reason: 'not_an_object' }],
        ],
      ]
      for (const [name, value, end, drops] of cases) {
        assert.deepEqual(
          read(envelope, 'agent_turn_failed', { provider_error: value }),
          { end, drops },
          `${envelope}: ${name}`,
        )
      }
      assert.deepEqual(
        read(envelope, 'agent_turn_failed', {}),
        { end: { outcome: 'agent_turn_failed' }, drops: [] },
        `${envelope}: absent`,
      )
    }
  })

  test("each reader checks a provider error against the turn's own provider", () => {
    const cases: [
      string,
      'agent_turn_failed' | 'agent_login_required',
      'claude' | 'codex',
      unknown,
      ProviderErrorDto,
    ][] = [
      // produced: session-adapters.ts:684–705
      ['a Codex failed turn', 'agent_turn_failed', 'codex', codexRateLimit, codexRateLimit],
      // produced: session-adapters.ts:289–296 and :260–262
      ['a Claude failed turn', 'agent_turn_failed', 'claude', listed, listed],
      ['a Claude login', 'agent_login_required', 'claude', login, login],
      // injected: a provider error from the other provider's route
      [
        'a Codex kind on a Claude turn',
        'agent_turn_failed',
        'claude',
        codexRateLimit,
        { kind: 'unknown', result: null, http_status: 429 },
      ],
      // injected: a provider error from the other provider's route. Codex reports no result, so a
      // Claude result is not kept.
      [
        'a Claude kind on a Codex turn',
        'agent_turn_failed',
        'codex',
        listed,
        { kind: 'unknown', result: null, http_status: 400 },
      ],
    ]
    for (const [name, outcome, provider, value, kept] of cases) {
      const frame = { provider_error: value }
      assert.deepEqual(
        readWorkerFrame({ outcome, ...frame }, provider, () => {}),
        { outcome, providerError: kept },
        `worker: ${name}`,
      )
      assert.deepEqual(
        readFinalFrame({ failure: outcome, ...frame }, provider, () => {}),
        { outcome, providerError: kept },
        `final: ${name}`,
      )
    }
  })

  // injected: no sender on a route without a provider sends one.
  test('a provider error is dropped on a route with no provider', () => {
    for (const [envelope, reader, key] of [
      ['worker', readWorkerFrame, 'outcome'],
      ['final', readFinalFrame, 'failure'],
    ] as const) {
      const drops: FieldDrop[] = []
      const end = reader(
        { [key]: 'agent_turn_failed', provider_error: listed },
        undefined,
        (drop) => drops.push(drop),
      )
      assert.deepEqual(end, { outcome: 'agent_turn_failed' })
      assert.deepEqual(drops, [{ hop: envelope, field: 'provider_error', reason: 'no_provider' }])
    }
  })

  test('each cause is kept or dropped with its reason', () => {
    for (const envelope of ['worker', 'final'] as const) {
      const unregistered: FieldDrop[] = [{ hop: envelope, field: 'cause', reason: 'unregistered' }]
      // produced: a memory kill (child-lifecycle.ts:532) and an untyped error; the rest injected.
      const cases: [string, unknown, TurnEnd, FieldDrop[]][] = [
        [
          'registered',
          'agent_memory_exhausted',
          { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
          [],
        ],
        [
          'the untyped code',
          'agent_unknown',
          { outcome: 'agent_turn_failed', cause: 'agent_unknown' },
          [],
        ],
        [
          'equal to the outcome',
          'agent_turn_failed',
          { outcome: 'agent_turn_failed', cause: 'agent_turn_failed' },
          [],
        ],
        ['unregistered', 'agent_invented_code', { outcome: 'agent_turn_failed' }, unregistered],
        ['exception text', 'API Error: secret', { outcome: 'agent_turn_failed' }, unregistered],
        ['not a string', 7, { outcome: 'agent_turn_failed' }, unregistered],
      ]
      for (const [name, value, end, drops] of cases) {
        assert.deepEqual(
          read(envelope, 'agent_turn_failed', { cause: value }),
          { end, drops },
          `${envelope}: ${name}`,
        )
      }
    }
  })

  // injected: every row carries both fields, to show which outcomes accept them.
  test('each envelope accepts fields only on the outcomes it carries them for', () => {
    const both = { provider_error: listed, cause: 'agent_timeout' }
    const kept = { providerError: listed, cause: 'agent_timeout' }

    const refused = (hop: 'worker' | 'final'): FieldDrop[] => [
      { hop, field: 'provider_error', reason: 'not_accepted' },
      { hop, field: 'cause', reason: 'not_accepted' },
    ]

    const cases: ['worker' | 'final', string, TurnEnd, FieldDrop[]][] = [
      ['worker', 'agent_login_required', { outcome: 'agent_login_required', ...kept }, []],
      ['final', 'agent_login_required', { outcome: 'agent_login_required', ...kept }, []],
      // The supervisor drops a refusal's fields; the coordinator keeps them.
      ['worker', 'agent_tool_refused', { outcome: 'agent_tool_refused' }, refused('worker')],
      ['worker', 'agent_policy_refused', { outcome: 'agent_policy_refused' }, refused('worker')],
      ['final', 'agent_tool_refused', { outcome: 'agent_tool_refused', ...kept }, []],
      ['final', 'agent_policy_refused', { outcome: 'agent_policy_refused', ...kept }, []],
      ['worker', 'resume_unavailable', { outcome: 'resume_unavailable' }, refused('worker')],
      ['final', 'resume_unavailable', { outcome: 'resume_unavailable' }, refused('final')],
      ['worker', 'done', { outcome: 'done' }, refused('worker')],
    ]
    for (const [envelope, outcome, end, drops] of cases) {
      assert.deepEqual(read(envelope, outcome, both), { end, drops }, `${envelope}: ${outcome}`)
    }
    const drops: FieldDrop[] = []
    assert.deepEqual(
      readFinalFrame({ done: true, ...both }, 'claude', (drop) => drops.push(drop)),
      { outcome: 'done' },
    )
    assert.deepEqual(drops, refused('final'))
  })

  describe('a refused tool', () => {
    // As requireCodexItem builds it (session/codex-items.ts).
    const refusedTool: RefusedToolDto = {
      event: 'item',
      type: 'mcpToolCall',
      server: 'intake',
      tool: 'read_mcp_resource',
    }
    const end: TurnEnd = { outcome: 'agent_tool_refused', refusedTool }

    // produced: a refusal in the tool worker, rebuilt by its supervisor and by the coordinator.
    test('crosses both hops and is rebuilt on the error', () => {
      const error = nse('agent_tool_refused', { refusedTool })
      const worker = workerFailure(error)
      assert.deepEqual(worker, { outcome: 'agent_tool_refused', refused_tool: refusedTool })
      const drops: FieldDrop[] = []
      const report = (drop: FieldDrop) => drops.push(drop)

      const supervised = readWorkerFrame(worker, 'codex', report)
      assert.deepEqual(supervised, end)
      const final = finalFrame(turnEndOf(turnEndError(supervised!)))
      assert.deepEqual(final, { failure: 'agent_tool_refused', refused_tool: refusedTool })
      const settled = readFinalFrame(final, 'codex', report)
      assert.deepEqual(settled, end)
      const rebuilt = turnEndError(settled!)
      assert.ok(rebuilt instanceof NativeSessionError)
      assert.deepEqual(rebuilt.refusedTool, refusedTool)
      assert.deepEqual(drops, [])
    })

    // injected: only a refusal holds one.
    test('is sent with a tool refusal only', () => {
      const failed: TurnEnd = { outcome: 'agent_turn_failed', refusedTool }
      assert.deepEqual(workerFrame(failed), { outcome: 'agent_turn_failed' })
      assert.deepEqual(finalFrame(failed), { failure: 'agent_turn_failed' })
    })

    // injected: a forged or newer peer.
    test('is checked against the lists by each reader, and dropped with its reason', () => {
      for (const [hop, key, reader] of [
        ['worker', 'outcome', readWorkerFrame],
        ['final', 'failure', readFinalFrame],
      ] as const) {
        const receive = (provider: 'claude' | 'codex', outcome: string, value: unknown) => {
          const drops: FieldDrop[] = []
          const read = reader({ [key]: outcome, refused_tool: value }, provider, (drop) =>
            drops.push(drop),
          )
          return { read, drops }
        }
        const forged = { event: 'item', type: 'mcpToolCall', server: 'secret', tool: 'secret' }
        assert.deepEqual(
          receive('codex', 'agent_tool_refused', { ...forged, arguments: 'secret' }),
          {
            read: {
              outcome: 'agent_tool_refused',
              refusedTool: {
                event: 'item',
                type: 'mcpToolCall',
                server: 'unknown',
                tool: 'unknown',
              },
            },
            drops: [],
          },
        )
        for (const [provider, value] of [
          ['claude', refusedTool],
          ['codex', 'secret'],
          ['codex', { ...refusedTool, event: 'secret' }],
        ] as const) {
          assert.deepEqual(receive(provider, 'agent_tool_refused', value), {
            read: { outcome: 'agent_tool_refused' },
            drops: [{ hop, field: 'refused_tool', reason: 'not_readable' }],
          })
        }
        assert.deepEqual(receive('codex', 'agent_turn_failed', refusedTool), {
          read: { outcome: 'agent_turn_failed' },
          drops: [{ hop, field: 'refused_tool', reason: 'not_accepted' }],
        })
      }
      const drops: FieldDrop[] = []
      const probed = readProbeAnswer(
        { terminalOutcome: 'agent_tool_refused', refused_tool: refusedTool },
        'codex',
        (drop) => drops.push(drop),
      )
      assert.deepEqual(probed, { outcome: 'agent_tool_refused', refusedTool })
      assert.deepEqual(drops, [])
    })
  })

  test('a frame that is not a turn end reads as none, with nothing dropped', () => {
    const drops: FieldDrop[] = []

    const report = (drop: FieldDrop) => drops.push(drop)

    // produced: the worker's relayed request (worker-turn.ts)
    assert.strictEqual(readWorkerFrame({ request: { mcp: '{}' } }, 'claude', report), undefined)
    // injected: a newer peer's outcome
    assert.strictEqual(
      readWorkerFrame({ outcome: 'agent_timeout', cause: 'x' }, 'claude', report),
      undefined,
    )
    // produced: the progress request (native-turn.ts:104), as the guest relays it
    assert.strictEqual(readFinalFrame({ progress: true }, 'claude', report), undefined)
    // injected: `done` as a failure
    assert.strictEqual(readFinalFrame({ failure: 'done', cause: 'x' }, 'claude', report), undefined)
    // produced: the removal receipt (guest-turn.ts:151); an empty answer is injected
    assert.strictEqual(
      readProbeAnswer({ terminalOutcome: 'worker_removed' }, 'claude', report),
      undefined,
    )
    assert.strictEqual(readProbeAnswer({}, 'claude', report), undefined)
    assert.deepEqual(drops, [])
  })

  // produced: the guest's probe answer (guest-turn.ts), with and without a detail record; detail on
  // an outcome that sends none is injected.
  test('a probe answer keeps what the final frame would', () => {
    for (const outcome of [
      'done',
      'resume_unavailable',
      'agent_login_required',
      'agent_turn_failed',
      'agent_tool_refused',
      'agent_policy_refused',
    ] as const) {
      const drops: FieldDrop[] = []
      assert.deepEqual(
        readProbeAnswer({ terminalOutcome: outcome }, 'claude', (drop) => drops.push(drop)),
        { outcome },
      )
      assert.deepEqual(drops, [])
    }
    const drops: FieldDrop[] = []
    const detail = { provider_error: listed, cause: 'agent_timeout' }

    const read = (terminalOutcome: string) =>
      readProbeAnswer({ terminalOutcome, ...detail }, 'claude', (drop) => drops.push(drop))

    assert.deepEqual(read('agent_turn_failed'), {
      outcome: 'agent_turn_failed',
      providerError: listed,
      cause: 'agent_timeout',
    })
    assert.deepEqual(drops, [])
    assert.deepEqual(read('resume_unavailable'), { outcome: 'resume_unavailable' })
    assert.deepEqual(drops, [
      { hop: 'probe', field: 'provider_error', reason: 'not_accepted' },
      { hop: 'probe', field: 'cause', reason: 'not_accepted' },
    ])
  })

  test('a dropped field is logged as a fixed event without its value', (t) => {
    const log = captureLogs(t)
    // injected: a forged peer's cause
    const end = readFinalFrame(
      { failure: 'agent_turn_failed', cause: 'API Error: secret-value' },
      'claude',
      dropReporter(),
    )
    assert.deepEqual(end, { outcome: 'agent_turn_failed' })
    assert.strictEqual(log.lines.length, 1)
    assert.containSubset(JSON.parse(log.lines[0]), {
      level: 'warn',
      event: 'turn_end_field_dropped',
      hop: 'final',
      field: 'cause',
      reason: 'unregistered',
    })
    assert.strictEqual(log.lines[0].includes('secret-value'), false)
  })

  // The refusal with both fields is injected; the others are what the readers return today.
  test('turnEndError rebuilds the error each end stands for', () => {
    assert.strictEqual(turnEndError({ outcome: 'done' }), undefined)
    assert.ok(turnEndError({ outcome: 'resume_unavailable' }) instanceof SessionResumeUnavailable)
    const failed = turnEndError({
      outcome: 'agent_tool_refused',
      providerError: listed,
      cause: 'agent_timeout',
    })
    assert.ok(failed instanceof NativeSessionError)
    assert.strictEqual(failed.code, 'agent_tool_refused')
    assert.deepEqual(failed.providerError, listed)
    assert.ok(failed.cause instanceof NativeSessionError)
    assert.strictEqual(failed.cause.code, 'agent_timeout')
    const bare = turnEndError({ outcome: 'agent_turn_failed' })
    assert.ok(bare instanceof NativeSessionError)
    assert.strictEqual(bare.providerError, undefined)
    assert.strictEqual(bare.cause, undefined)
  })
})
