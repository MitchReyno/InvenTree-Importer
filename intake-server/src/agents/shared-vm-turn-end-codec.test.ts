// Table tests of the turn-end codec: one fact per turn end, and per envelope what is sent and
// what is kept on receipt. The hops' wire behaviour is characterized in shared-vm-turn-end.functional.test.ts.
// Rows marked `produced` cite the code that sends that error or frame today; `injected` rows are
// input no current sender produces (a newer or forged peer, or a mutated error).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NativeSessionError, sessionFailure } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import {
  finalFrame,
  journalDetail,
  probeAnswer,
  readFinalFrame,
  readJournalDetail,
  readProbeAnswer,
  readWorkerFrame,
  turnEndError,
  turnEndOf,
  workerFailure,
  workerFrame,
  type FieldDrop,
  type TurnEnd,
} from '#/agents/shared-vm/turn-end.ts'
import type { TurnOutcome } from '#/agents/shared-vm/journal.ts'
import { describe } from 'node:test'

describe('shared-vm-turn-end-codec', () => {
  // Claude's failed result (session-adapters.ts:289–296).
  const listed = { kind: 'invalid_request', result: 'error_during_execution', http_status: 400 }
  // Claude's sign-in failure (session-adapters.ts:255–262).
  const login = { kind: 'authentication_failed', result: null, http_status: null }
  // A Codex turn error (session-adapters.ts:684–705), as codexTurnError normalizes it.
  const codexRateLimit = { kind: 'rateLimitExceeded', result: null, http_status: 429 }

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

  test('the worker, final, probe and journal envelopes send the same fields under their own keys', () => {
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
      // produced on the tool route, whose supervisor journals and reports it: child-lifecycle.ts:533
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
      // The probe answer and the journal's detail record carry the final frame's fields.
      const { failure, done: _done, ...fields } = final
      const detail = Object.keys(fields).length > 0 ? fields : undefined
      assert.deepEqual(
        probeAnswer(end),
        { terminalOutcome: failure ?? 'done', ...fields },
        `probe: ${name}`,
      )
      assert.deepEqual(journalDetail(end), detail, `journal: ${name}`)
    }
  })

  type Reader = (
    frame: Record<string, unknown>,
    report: (drop: FieldDrop) => void,
  ) => TurnEnd | undefined

  type Envelope = 'worker' | 'final' | 'probe' | 'journal'

  const ENVELOPES = ['worker', 'final', 'probe', 'journal'] as const

  /** The journal's detail record has no outcome key: the outcome comes from the journal file. */
  function journalReader(provider: 'claude' | 'codex' | undefined): Reader {
    return (frame, report) => {
      const { outcome, ...fields } = frame
      return readJournalDetail(outcome as TurnOutcome, fields, provider, report)
    }
  }

  const READERS: Record<Envelope, { key: string; read: Reader }> = {
    worker: { key: 'outcome', read: (frame, report) => readWorkerFrame(frame, 'claude', report) },
    final: { key: 'failure', read: (frame, report) => readFinalFrame(frame, 'claude', report) },
    probe: {
      key: 'terminalOutcome',
      read: (frame, report) => readProbeAnswer(frame, 'claude', report),
    },
    journal: { key: 'outcome', read: journalReader('claude') },
  }

  /** Reads `fields` under the envelope's outcome key, returning the end and the drops reported. */
  function read(envelope: Envelope, outcome: string, fields: Record<string, unknown>) {
    const drops: FieldDrop[] = []
    const { key, read: reader } = READERS[envelope]
    const end = reader({ [key]: outcome, ...fields }, (drop) => drops.push(drop))
    return { end, drops }
  }

  test('each provider error shape is kept, normalized or dropped with its reason', () => {
    for (const envelope of ENVELOPES) {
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
      unknown,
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
      assert.deepEqual(
        readProbeAnswer({ terminalOutcome: outcome, ...frame }, provider, () => {}),
        { outcome, providerError: kept },
        `probe: ${name}`,
      )
      assert.deepEqual(
        journalReader(provider)({ outcome, ...frame }, () => {}),
        { outcome, providerError: kept },
        `journal: ${name}`,
      )
    }
  })

  // injected: no sender on a route without a provider sends one.
  test('a provider error is dropped on a route with no provider', () => {
    for (const [envelope, reader, key] of [
      ['worker', readWorkerFrame, 'outcome'],
      ['final', readFinalFrame, 'failure'],
      ['probe', readProbeAnswer, 'terminalOutcome'],
      [
        'journal',
        (frame, _provider, report) => journalReader(undefined)(frame, report ?? (() => {})),
        'outcome',
      ],
    ] as const satisfies [
      Envelope,
      (...args: Parameters<typeof readFinalFrame>) => unknown,
      string,
    ][]) {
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
    for (const envelope of ENVELOPES) {
      const unregistered: FieldDrop[] = [{ hop: envelope, field: 'cause', reason: 'unregistered' }]
      // produced: a memory kill (child-lifecycle.ts:533) and an untyped error; the rest injected.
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

    const refused = (hop: Envelope): FieldDrop[] => [
      { hop, field: 'provider_error', reason: 'not_accepted' },
      { hop, field: 'cause', reason: 'not_accepted' },
    ]

    const cases: [Envelope, string, TurnEnd, FieldDrop[]][] = [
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
      // The probe answer and the journal's detail record follow the final frame.
      ['probe', 'agent_login_required', { outcome: 'agent_login_required', ...kept }, []],
      ['journal', 'agent_login_required', { outcome: 'agent_login_required', ...kept }, []],
      ['probe', 'agent_tool_refused', { outcome: 'agent_tool_refused', ...kept }, []],
      ['journal', 'agent_policy_refused', { outcome: 'agent_policy_refused', ...kept }, []],
      ['probe', 'resume_unavailable', { outcome: 'resume_unavailable' }, refused('probe')],
      ['journal', 'resume_unavailable', { outcome: 'resume_unavailable' }, refused('journal')],
      ['probe', 'done', { outcome: 'done' }, refused('probe')],
      ['journal', 'done', { outcome: 'done' }, refused('journal')],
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

  test('a frame that is not a turn end reads as none, with nothing dropped', () => {
    const drops: FieldDrop[] = []

    const report = (drop: FieldDrop) => drops.push(drop)

    // produced: the worker's relayed request (worker-turn.ts)
    assert.equal(readWorkerFrame({ request: { mcp: '{}' } }, 'claude', report), undefined)
    // injected: a newer peer's outcome
    assert.equal(
      readWorkerFrame({ outcome: 'agent_timeout', cause: 'x' }, 'claude', report),
      undefined,
    )
    // produced: the progress request (native-turn.ts:104), as the guest relays it
    assert.equal(readFinalFrame({ progress: true }, 'claude', report), undefined)
    // injected: `done` as a failure
    assert.equal(readFinalFrame({ failure: 'done', cause: 'x' }, 'claude', report), undefined)
    // produced: the removal receipt (guest-turn.ts:169); an empty answer is injected
    assert.equal(
      readProbeAnswer({ terminalOutcome: 'worker_removed' }, 'claude', report),
      undefined,
    )
    assert.equal(readProbeAnswer({}, 'claude', report), undefined)
    assert.deepEqual(drops, [])
  })

  // produced: an older guest's probe answer, which carries the journal's outcome alone.
  test('a probe answer without detail reads as its outcome, with nothing dropped', () => {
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
  })

  test('a dropped field is logged as a fixed event without its value', (t) => {
    const written: string[] = []
    const write = process.stderr.write
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    t.after(() => {
      process.stderr.write = write
    })
    // injected: a forged peer's cause
    const end = readFinalFrame(
      { failure: 'agent_turn_failed', cause: 'API Error: secret-value' },
      'claude',
    )
    process.stderr.write = write
    assert.deepEqual(end, { outcome: 'agent_turn_failed' })
    assert.equal(written.length, 1)
    assert.ok(written[0].endsWith('\n'))
    assert.deepEqual(JSON.parse(written[0]), {
      event: 'turn_end_field_dropped',
      hop: 'final',
      field: 'cause',
      reason: 'unregistered',
    })
    assert.equal(written[0].includes('secret-value'), false)
  })

  // The refusal with both fields is injected; the others are what the readers return today.
  test('turnEndError rebuilds the error each end stands for', () => {
    assert.equal(turnEndError({ outcome: 'done' }), undefined)
    assert.ok(turnEndError({ outcome: 'resume_unavailable' }) instanceof SessionResumeUnavailable)
    const failed = turnEndError({
      outcome: 'agent_tool_refused',
      providerError: listed,
      cause: 'agent_timeout',
    })
    assert.ok(failed instanceof NativeSessionError)
    assert.equal(failed.code, 'agent_tool_refused')
    assert.deepEqual(failed.providerError, listed)
    assert.ok(failed.cause instanceof NativeSessionError)
    assert.equal(failed.cause.code, 'agent_timeout')
    const bare = turnEndError({ outcome: 'agent_turn_failed' })
    assert.ok(bare instanceof NativeSessionError)
    assert.equal(bare.providerError, undefined)
    assert.equal(bare.cause, undefined)
  })

  test('a probe answer with both fields settles as a final frame with them would (injected)', () => {
    // Injected: no guest records both. Claude's failed result carries a provider error and no cause
    // (session-adapters.ts:290–297), and the turn's latch keeps one failure, never combining it
    // with the child's frame-capacity failure (turn-error.ts:143–160). The process tier runs the
    // two produced single-field answers; this pins the decoders on the pair.
    const fields = { provider_error: listed, cause: 'agent_frame_capacity' }
    const drops: FieldDrop[] = []
    const report = (drop: FieldDrop) => drops.push(drop)
    const probed = readProbeAnswer(
      { terminalOutcome: 'agent_turn_failed', ...fields },
      'claude',
      report,
    )
    const reported = readFinalFrame({ failure: 'agent_turn_failed', ...fields }, 'claude', report)
    assert.deepEqual(probed, reported)
    assert.deepEqual(drops, [])
    const context = {
      attemptId: '00000000-0000-4000-8000-000000000001',
      lineageId: '00000000-0000-4000-8000-000000000002',
      turn: '1',
      stage: 'turn' as const,
      provider: 'claude' as const,
    }
    const stored = (end: TurnEnd | undefined) => {
      const { category, code, provider_error, causes } = sessionFailure(turnEndError(end!), context)
      return { category, code, provider_error, causes }
    }
    assert.deepEqual(stored(probed), stored(reported))
    assert.equal(stored(probed).causes[0]?.code, 'agent_frame_capacity')
  })
})
