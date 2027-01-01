import { useSystemClock } from '#test/support/clocks.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { validate, type SessionFailureDto, type SessionStateDto } from '@invimport/contracts'
import {
  NativeSessionError,
  providerError,
  recoveryFor,
  retainedCause,
  retainedProviderError,
  sessionFailure,
} from './failures/failure-model.ts'
import { decideContinuation } from '#/agents/session/continuation.service.ts'
import { nativeTurnOutcome } from './shared-vm/turns/native-outcome.ts'

useSystemClock()

describe('session-failures', () => {
  const context = {
    attemptId: randomUUID(),
    lineageId: randomUUID(),
    turn: '1',
    stage: 'turn' as const,
    provider: 'codex' as const,
  }
  test('diagnostics classify typed codes and exclude arbitrary exception data before persistence', () => {
    const secret = `Bearer private-token ${join(tmpdir(), 'private-path')} SELECT * FROM private`
    const error = new NativeSessionError('agent_tool_refused', { cause: new Error(secret) })
    const diagnostic = sessionFailure(error, {
      ...context,
      model: secret,
      providerSessionId: secret,
      cliVersion: secret,
    })
    validate('SessionFailure', diagnostic)
    assert.strictEqual(diagnostic.category, 'tool_policy')
    assert.strictEqual(diagnostic.model, null)
    assert.strictEqual(diagnostic.provider_session_id, null)
    assert.strictEqual(diagnostic.cli_version, null)
    assert.strictEqual(JSON.stringify(diagnostic).includes(secret), false)
    assert.ok(Buffer.byteLength(JSON.stringify(diagnostic)) < 16384)
    assert.strictEqual(
      sessionFailure(new Error('agent_login_required'), context).category,
      'internal',
    )
  })
  test('bounded causes handle cycles and unknown provider payloads', () => {
    const error = new NativeSessionError('agent_login_required')
    error.cause = error
    const diagnostic = sessionFailure(error, context)
    assert.strictEqual(diagnostic.category, 'authentication')
    assert.ok(diagnostic.causes.length <= 4)
    assert.strictEqual(diagnostic.truncated, true)
  })
  test('every typed session failure code has a category', () => {
    const root = join(import.meta.dirname, '.')
    const codes = new Set<string>()
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) {
        continue
      }
      const source = readFileSync(join(root, file), 'utf8')
      for (const match of source.matchAll(/(?:NativeSessionError|this\.reject)\('([a-z_]+)'/g)) {
        codes.add(match[1])
      }
    }
    assert.ok(codes.size > 20)
    for (const code of codes) {
      assert.notStrictEqual(
        sessionFailure(new NativeSessionError(code), context).category,
        'internal',
        code,
      )
    }
  })
  test('known model identifiers are retained and generic RPC refusals are not tool policy', () => {
    for (const model of ['o3', 'o4-mini', 'gpt-5.5-codex', 'claude-opus-5-5']) {
      assert.strictEqual(
        sessionFailure(new NativeSessionError('agent_turn_failed'), { ...context, model }).model,
        model,
      )
    }
    for (const model of ['o', 'other-model', '/private/model']) {
      assert.strictEqual(
        sessionFailure(new NativeSessionError('agent_turn_failed'), { ...context, model }).model,
        null,
      )
    }
    assert.strictEqual(
      sessionFailure(new NativeSessionError('agent_request_refused'), context).category,
      'provider_network',
    )
  })

  test('a provider error is retained from the fixed lists only, and never its text', () => {
    const listed = new NativeSessionError('agent_turn_failed', {
      providerError: providerError('codex', {
        kind: 'httpConnectionFailed',
        httpStatus: 503,
      }),
    })
    const diagnostic = sessionFailure(listed, context)
    validate('SessionFailure', diagnostic)
    assert.deepEqual(diagnostic.provider_error, {
      kind: 'httpConnectionFailed',
      result: null,
      http_status: 503,
    })
    // A kind from the other provider's list, an unknown result type and a bad status.
    assert.deepEqual(
      providerError('codex', { kind: 'invalid_request', result: 'success', httpStatus: 99 }),
      { kind: 'unknown', result: null, http_status: null },
    )
    assert.deepEqual(
      providerError('claude', { kind: 'rate_limit', result: 'error_max_turns', httpStatus: 1.5 }),
      { kind: 'rate_limit', result: 'error_max_turns', http_status: null },
    )
    // Without a provider error, or for an unattributed failure, there is no field.
    assert.strictEqual(
      'provider_error' in sessionFailure(new NativeSessionError('agent_turn_failed'), context),
      false,
    )
    assert.strictEqual(
      'provider_error' in sessionFailure(listed, { ...context, provider: null }),
      false,
    )
    assert.strictEqual(retainedProviderError('claude', 'invalid_request'), undefined)
    // The contract itself admits only listed values, even well-formed ones.
    for (const forged of [
      { kind: 'API Error: 400 secret', result: null, http_status: null },
      { kind: 'private_provider_text', result: null, http_status: null },
      { kind: 'invalid_request', result: 'invented_result', http_status: null },
    ]) {
      assert.throws(() => validate('SessionFailure', { ...diagnostic, provider_error: forged }))
    }
  })

  test('the failure categories cover exactly the contracts list of typed codes', async () => {
    const { SESSION_FAILURE_CODES } = await import('@invimport/contracts')
    const { categories } = await import('./failures/failure-model.ts')
    assert.deepEqual(
      Object.keys(categories).sort(),
      SESSION_FAILURE_CODES.filter((code) => code !== 'agent_unknown').sort(),
    )
  })

  test('a failure cause is the innermost informative code and the provider error, or nothing', async () => {
    const { failureCause } = await import('./failures/failures.service.ts')
    const vm = sessionFailure(
      new NativeSessionError('agent_turn_failed', {
        cause: new NativeSessionError('agent_protocol_invalid'),
      }),
      { ...context, provider: 'claude' },
    )
    assert.deepEqual(failureCause(vm), { code: 'agent_protocol_invalid', provider: 'claude' })
    const overloaded = sessionFailure(
      new NativeSessionError('agent_turn_failed', {
        providerError: providerError('claude', { kind: 'overloaded', httpStatus: 529 }),
      }),
      { ...context, provider: 'claude' },
    )
    assert.deepEqual(failureCause(overloaded), {
      code: 'agent_turn_failed',
      provider: 'claude',
      provider_error: { kind: 'overloaded', result: null, http_status: 529 },
    })
    const untyped = sessionFailure(new Error('raw text'), context)
    assert.strictEqual(failureCause(untyped), undefined)
    const legacy = { ...untyped, code: 'agent_turn_failed', causes: [] }
    assert.strictEqual(failureCause(legacy), undefined)
    // A code retained before the list existed says nothing the app can name.
    const unlisted = { ...untyped, code: 'agent_retired_code', causes: [] }
    assert.strictEqual(failureCause(unlisted), undefined)
  })

  test('a turn that failed because it ran out of memory is a resources failure about memory', () => {
    const turn = new NativeSessionError('agent_turn_failed', {
      cause: new NativeSessionError('agent_memory_exhausted'),
    })
    for (const error of [turn, new NativeSessionError('agent_memory_exhausted')]) {
      const diagnostic = sessionFailure(error, context)
      validate('SessionFailure', diagnostic)
      assert.strictEqual(diagnostic.code, error.code)
      assert.strictEqual(diagnostic.category, 'resources')
      assert.match(diagnostic.summary, /memory/)
      assert.match(diagnostic.recovery, /memory/)
      assert.notMatch(diagnostic.recovery, /provider availability/)
    }
    assert.deepEqual(sessionFailure(turn, context).causes, [
      { code: 'agent_memory_exhausted', summary: OWN_GUIDANCE.agent_memory_exhausted!.summary },
    ])
  })

  /** Every typed code's category: a remap here is a deliberate change of the operator's guidance. */
  const EXPECTED_CATEGORIES = {
    agent_login_required: 'authentication',
    agent_credentials_unavailable: 'authentication',
    agent_process_unavailable: 'configuration',
    agent_vm_unavailable: 'provider_network',
    agent_version_unqualified: 'configuration',
    agent_version_unavailable: 'configuration',
    agent_admission_unavailable: 'configuration',
    agent_admission_timeout: 'timeout',
    agent_home_unavailable: 'configuration',
    agent_home_customizations_refused: 'configuration',
    agent_input_invalid: 'configuration',
    agent_profile_retired: 'configuration',
    agent_host_customization_refused: 'configuration',
    agent_policy_refused: 'tool_policy',
    agent_tool_refused: 'tool_policy',
    agent_request_refused: 'provider_network',
    agent_protocol_invalid: 'provider_network',
    agent_process_failed: 'interrupted',
    agent_input_closed: 'interrupted',
    agent_delivery_failed: 'interrupted',
    agent_turn_failed: 'provider_network',
    agent_result_missing: 'provider_network',
    agent_truncated_frame: 'provider_network',
    agent_output_capacity: 'resources',
    agent_frame_capacity: 'resources',
    agent_memory_exhausted: 'resources',
    agent_timeout: 'timeout',
    agent_cancelled: 'interrupted',
    agent_worker_interrupted: 'interrupted',
    resume_unavailable: 'configuration',
    agent_reap_pending: 'interrupted',
    invalid_contract: 'validation',
    evidence_unavailable: 'evidence',
  } as const

  type Guidance = { summary: string; recovery: string }

  /** Each category's guidance, written out so no test takes its expectation from the code. */
  const CATEGORY_GUIDANCE: Record<SessionFailureDto['category'], Guidance> = {
    authentication: {
      summary: 'The provider needs authentication.',
      recovery:
        'Check the selected provider login or API credential, then explicitly start a fresh session.',
    },
    configuration: {
      summary: 'The native session configuration was not accepted.',
      recovery:
        'Check the supported CLI version and configuration. Start a fresh conversation after correcting it.',
    },
    tool_policy: {
      summary: 'The provider attempted an operation outside the allowed tool policy.',
      recovery:
        'Check the supported CLI configuration. Keep this conversation stopped and start a fresh session after correcting it.',
    },
    validation: {
      summary: 'The session returned an invalid result.',
      recovery: 'Review the required result fields before explicitly retrying.',
    },
    evidence: {
      summary: 'Required evidence could not be delivered.',
      recovery: 'Check that the evidence is available in this batch before explicitly retrying.',
    },
    provider_network: {
      summary: 'The provider connection or protocol failed.',
      recovery: 'Check provider availability and connection settings before explicitly retrying.',
    },
    timeout: {
      summary: 'The provider turn exceeded its time limit.',
      recovery: 'Review the session history before explicitly retrying the work.',
    },
    interrupted: {
      summary: 'The provider turn was interrupted.',
      recovery:
        'Wait until the process is confirmed stopped. Then resume the session if it can be resumed, or start a fresh one.',
    },
    resources: {
      summary: 'The session ran out of a resource it needs and was stopped.',
      recovery: 'Run the step again. If it stops the same way, review what the session was doing.',
    },
    internal: {
      summary: 'The session failed for an unclassified reason.',
      recovery:
        'Use the correlation ID to investigate. Details from arbitrary exceptions are not retained.',
    },
  }

  /** Codes whose summary and recovery are their own rather than their category's. */
  const OWN_GUIDANCE: Partial<Record<string, Guidance>> = {
    agent_profile_retired: {
      summary: 'This step was queued under an agent profile that has since been retired.',
      recovery: 'Run the step again to start it under the current profile. Its history is kept.',
    },
    agent_admission_timeout: {
      summary: "The provider CLI didn't start in time.",
      recovery:
        'The agent VM may be short of memory or CPU. Lower Sessions at once or give the VM more memory, then run the step again.',
    },
    agent_memory_exhausted: {
      summary: 'The agent was stopped because its session ran out of memory.',
      recovery:
        "Each session has a fixed memory limit, and the agent VM has its own. Loading full-size photos into scripts can exceed them. Run the step again. If it stops the same way, add a step instruction asking the agent to use the app's image tools instead of scripts, or check the VM's memory and Sessions at once.",
    },
    agent_vm_unavailable: {
      summary: 'The agent VM had no connection for this provider.',
      recovery:
        'Check that the VM and its relays are running (pnpm dev starts them), then run the step again.',
    },
    agent_process_failed: {
      summary: 'The provider CLI stopped before the turn finished.',
      recovery:
        'If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing.',
    },
  }

  /** A typed code, or `agent_unknown`, the code a guest reports for an error without one. */
  type RowCode = keyof typeof EXPECTED_CATEGORIES | 'agent_unknown'

  function expectedCategory(code: RowCode): SessionFailureDto['category'] {
    if (code === 'agent_unknown') {
      return 'internal'
    }
    return EXPECTED_CATEGORIES[code]
  }

  function expectedGuidance(code: RowCode) {
    return OWN_GUIDANCE[code] ?? CATEGORY_GUIDANCE[expectedCategory(code)]
  }

  function guidance(diagnostic: SessionFailureDto): Guidance {
    return { summary: diagnostic.summary, recovery: diagnostic.recovery }
  }

  const RESOURCES_GUIDANCE = CATEGORY_GUIDANCE.resources
  /** An overloaded provider's own words: it was reached, so nothing here is about the network. */
  const OVERLOADED_GUIDANCE = {
    summary: 'The provider had no capacity for the request.',
    recovery:
      "Wait a while, then run the step again. If it keeps happening, check the provider's status.",
  }

  test("each code has its category and its own or its category's written guidance", async () => {
    const { categories } = await import('./failures/failure-model.ts')
    assert.deepEqual(Object.keys(EXPECTED_CATEGORIES).sort(), Object.keys(categories).sort())
    for (const [code, category] of Object.entries(EXPECTED_CATEGORIES)) {
      const diagnostic = sessionFailure(new NativeSessionError(code), context)
      validate('SessionFailure', diagnostic)
      assert.strictEqual(diagnostic.code, code)
      assert.strictEqual(diagnostic.category, category, code)
      assert.deepEqual(
        guidance(diagnostic),
        expectedGuidance(code as keyof typeof EXPECTED_CATEGORIES),
        code,
      )
    }
    for (const untyped of [new Error('raw text'), new NativeSessionError('agent_unknown')]) {
      const diagnostic = sessionFailure(untyped, context)
      assert.strictEqual(diagnostic.code, 'agent_unknown')
      assert.strictEqual(diagnostic.category, 'internal')
      assert.deepEqual(guidance(diagnostic), CATEGORY_GUIDANCE.internal)
    }
  })

  /** Codes this change remapped; on a host each settles as `session-runner.ts`'s turn settlement says. */
  const HOST_REMAPPED_SETTLES = {
    // A provider crash or a failed delivery settles interrupted; anything else failed.
    agent_process_failed: 'interrupted',
    agent_delivery_failed: 'interrupted',
    agent_input_closed: 'failed',
    agent_output_capacity: 'failed',
    agent_frame_capacity: 'failed',
  } as const

  /**
   * Every failure whose guidance this change sets or newly reaches: each remapped code on a host,
   * and every cause a VM guest wraps in `agent_turn_failed`, which settles `failed` (only the two
   * codes above resume, and only unwrapped). A wrapped admission timeout is requeued instead, then
   * stored under its own code; its row stands for that stored failure.
   */
  const SETTLEMENT_ROWS = [
    ...Object.entries(HOST_REMAPPED_SETTLES).map(([code, state]) => ({
      route: 'host',
      code: code as RowCode,
      state: state as string,
    })),
    ...[...Object.keys(EXPECTED_CATEGORIES), 'agent_unknown']
      .filter((code) => code !== 'agent_turn_failed')
      .map((code) => ({
        route: 'vm',
        code: code as RowCode,
        state: 'failed',
      })),
  ]

  /**
   * What an interruption's advice says for a current session in a live batch, written out from the
   * session runner: a message resumes the `RESUMABLE` states; a stopped session needs a fresh one.
   */
  const INTERRUPTED_ADVICE: Record<SessionStateDto, string> = {
    queued: 'The session is queued to continue.',
    waiting_for_capacity: 'The session is queued to continue.',
    running:
      'Wait until the process is confirmed stopped. The session then shows how to continue it.',
    cancelling:
      'Wait until the process is confirmed stopped. The session then shows how to continue it.',
    interrupted: 'Send the session a message to continue it.',
    waiting_input: 'Send the session a message to continue it.',
    finished: 'Send the session a message to continue it.',
    failed: "This session can't continue. Start a fresh session.",
    resume_unavailable: "This session can't be resumed. Start a fresh session.",
    waiting_for_login:
      "This session can't continue. The agent is signed out. Sign the agent in again, then start a fresh session.",
    cancelled: "This session was cancelled, so it won't continue. Start a fresh session.",
  }

  /** A paused batch wakes and claims nothing (`wakePendingSessions`) until its agents resume. */
  const PAUSED_ADVICE: Partial<Record<SessionStateDto, string>> = {
    queued:
      "The batch's agents are paused. Resume the batch's agents, then the queued session continues.",
    waiting_for_capacity:
      "The batch's agents are paused. Resume the batch's agents, then the queued session continues.",
    interrupted:
      "The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it.",
    waiting_input:
      "The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it.",
    finished:
      "The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it.",
  }
  const REPLACED_ADVICE = "A newer session took over from this one, so this one won't continue."
  /** Unarchiving clears only the archive; a paused batch's agents still need Resume. */
  const ARCHIVED_AND_PAUSED =
    "The batch's agents are paused. The batch is archived. Resume the batch's agents, then press Resume archived batch, then send the session a message to continue it."
  /** Start fresh is refused in an archived batch (`start-fresh-eligibility.ts`). */
  const ARCHIVED_FRESH =
    "This session can't continue. The batch is archived. Press Resume archived batch, then start a fresh session."

  /**
   * A message resumes only the states `RESUMABLE` lists in `session-runner.ts`, and these need a
   * fresh session.
   */
  const RESUMES_ON_MESSAGE = new Set(['interrupted', 'waiting_input', 'finished'])
  const NEEDS_FRESH_SESSION = new Set([
    'failed',
    'resume_unavailable',
    'waiting_for_login',
    'cancelled',
  ])

  type Batch = { paused?: boolean; archived?: boolean; job?: 'current' | 'moved_on' | 'unclaimed' }

  /** The continuation of a session of one job, as `continuation.ts` decides it. */
  function continuationOf(state: SessionStateDto, batch: Batch = {}) {
    return decideContinuation({
      sessionState: state,
      attemptState: 'running',
      job: batch.job ?? 'current',
      paused: batch.paused ?? false,
      archived: batch.archived ?? false,
      group: null,
      freshRefusal: null,
      // A lot whose send the inbox takes and that nothing parks.
      gates: {
        lots: [{ jobId: 'job', lotId: null, reads: true, waits: [] }],
        claim: [],
        wakes: false,
        idles: false,
        settling: false,
      },
    })
  }

  /** Fails when advice offers resuming a session that can't, or only says it might. */
  function assertHonestResumeAdvice(advice: string, state: SessionStateDto, label: string) {
    assert.notMatch(advice, /can be resumed/i, `${label} makes resuming conditional`)
    assert.strictEqual(
      /send the session a message/i.test(advice),
      RESUMES_ON_MESSAGE.has(state),
      `${label}: a message resumes ${state} only if RESUMABLE lists it`,
    )
    if (NEEDS_FRESH_SESSION.has(state)) {
      assert.match(advice, /start a fresh session/i, `${label} needs a fresh session`)
    }
  }

  test("each changed failure's guidance is its own category's and offers resuming only where it can happen", () => {
    for (const row of SETTLEMENT_ROWS) {
      const error =
        row.route === 'host'
          ? new NativeSessionError(row.code)
          : new NativeSessionError('agent_turn_failed', { cause: new NativeSessionError(row.code) })
      const diagnostic = sessionFailure(error, context)
      const label = `${row.route} ${row.code} (${row.state})`
      const category = expectedCategory(row.code)
      assert.strictEqual(diagnostic.category, category, label)
      // The stored text is the writer's, unchanged; the read shows the settled state's.
      assert.deepEqual(guidance(diagnostic), expectedGuidance(row.code), label)
      for (const [other, text] of Object.entries(CATEGORY_GUIDANCE)) {
        if (other !== category) {
          assert.notDeepEqual(guidance(diagnostic), text, `${label} has ${other} guidance`)
        }
      }
      const state = row.state as SessionStateDto
      const shown = recoveryFor(diagnostic, continuationOf(state))
      if (category === 'interrupted') {
        assert.strictEqual(shown, INTERRUPTED_ADVICE[state], label)
        assertHonestResumeAdvice(shown, state, label)
      } else {
        assert.strictEqual(shown, diagnostic.recovery, label)
      }
    }
  })

  test("an interruption's advice follows the session's continuation, and other categories keep theirs", () => {
    const interruption = sessionFailure(new NativeSessionError('agent_worker_interrupted'), context)
    const refusal = sessionFailure(new NativeSessionError('agent_tool_refused'), context)
    for (const state of Object.keys(INTERRUPTED_ADVICE) as SessionStateDto[]) {
      const advice = recoveryFor(interruption, continuationOf(state))
      assert.strictEqual(advice, INTERRUPTED_ADVICE[state], state)
      assertHonestResumeAdvice(advice, state, state)
      assert.strictEqual(
        recoveryFor(refusal, continuationOf(state)),
        CATEGORY_GUIDANCE.tool_policy.recovery,
        state,
      )
    }
    // A failure with no continuation keeps what it stored.
    assert.strictEqual(recoveryFor(interruption, undefined), CATEGORY_GUIDANCE.interrupted.recovery)
  })

  test("an interruption's advice names each batch gate in order and never offers a replaced session", () => {
    const interruption = sessionFailure(new NativeSessionError('agent_process_failed'), context)
    for (const state of Object.keys(INTERRUPTED_ADVICE) as SessionStateDto[]) {
      assert.strictEqual(
        recoveryFor(interruption, continuationOf(state, { paused: true })),
        PAUSED_ADVICE[state] ?? INTERRUPTED_ADVICE[state],
        state,
      )
      for (const batch of [{}, { paused: true }, { archived: true }]) {
        const replaced = recoveryFor(
          interruption,
          continuationOf(state, { ...batch, job: 'moved_on' }),
        )
        assert.strictEqual(replaced, REPLACED_ADVICE, `${state} replaced`)
        assert.notMatch(replaced, /send the session a message|start a fresh/i, state)
      }
    }
    assert.strictEqual(
      recoveryFor(interruption, continuationOf('interrupted', { paused: true, archived: true })),
      ARCHIVED_AND_PAUSED,
    )
    assert.strictEqual(
      recoveryFor(interruption, continuationOf('failed', { archived: true })),
      ARCHIVED_FRESH,
    )
  })

  test('a CLI that stopped is an interruption whose guidance names the CLI, not the provider', () => {
    const host = sessionFailure(new NativeSessionError('agent_process_failed'), context)
    // The same failure reported by a VM guest, which until this change read as provider_network.
    const vm = sessionFailure(
      new NativeSessionError('agent_turn_failed', {
        cause: new NativeSessionError('agent_process_failed'),
      }),
      context,
    )
    for (const diagnostic of [host, vm]) {
      assert.strictEqual(diagnostic.category, 'interrupted')
      assert.strictEqual(diagnostic.summary, 'The provider CLI stopped before the turn finished.')
      assert.strictEqual(diagnostic.recovery, OWN_GUIDANCE.agent_process_failed!.recovery)
    }
    assert.strictEqual(vm.code, 'agent_turn_failed')
    // A host session settles interrupted and a message resumes it; a VM one settles failed.
    assert.strictEqual(
      recoveryFor(host, continuationOf('interrupted')),
      'Send the session a message to continue it.',
    )
    assert.strictEqual(
      recoveryFor(vm, continuationOf('failed')),
      "This session can't continue. Start a fresh session.",
    )
  })

  test("output over the app's limits is a resources failure with resources guidance on either route", () => {
    for (const code of ['agent_frame_capacity', 'agent_output_capacity']) {
      const host = sessionFailure(new NativeSessionError(code), context)
      const vm = sessionFailure(
        new NativeSessionError('agent_turn_failed', { cause: new NativeSessionError(code) }),
        context,
      )
      for (const diagnostic of [host, vm]) {
        assert.strictEqual(diagnostic.category, 'resources', code)
        assert.deepEqual(guidance(diagnostic), RESOURCES_GUIDANCE, code)
      }
    }
  })

  test('a VM failed turn takes its category and guidance from the cause the guest reported', () => {
    for (const code of Object.keys(EXPECTED_CATEGORIES)) {
      if (code === 'agent_turn_failed') {
        continue
      }
      const vm = sessionFailure(
        new NativeSessionError('agent_turn_failed', { cause: new NativeSessionError(code) }),
        { ...context, provider: 'claude' },
      )
      const host = sessionFailure(new NativeSessionError(code), { ...context, provider: 'claude' })
      validate('SessionFailure', vm)
      assert.strictEqual(vm.code, 'agent_turn_failed', code)
      assert.strictEqual(vm.category, host.category, code)
      assert.deepEqual(guidance(vm), guidance(host), code)
      assert.deepEqual(
        vm.causes,
        [{ code, summary: expectedGuidance(code as RowCode).summary }],
        code,
      )
    }
  })

  test('a failed turn is described by its provider error, not by a cause beside it', () => {
    const overloaded = sessionFailure(
      new NativeSessionError('agent_turn_failed', {
        providerError: providerError('claude', { kind: 'overloaded', httpStatus: 529 }),
      }),
      { ...context, provider: 'claude' },
    )
    assert.strictEqual(overloaded.category, 'provider_network')
    assert.deepEqual(guidance(overloaded), OVERLOADED_GUIDANCE)
    assert.strictEqual(overloaded.provider_error?.kind, 'overloaded')

    // The final-frame decoder keeps both fields, so a provider error can arrive beside a cause from
    // another category; the provider error is the more specific fact and decides the category.
    const overloadedWithCause = sessionFailure(
      new NativeSessionError('agent_turn_failed', {
        providerError: providerError('claude', { kind: 'overloaded', httpStatus: 529 }),
        cause: new NativeSessionError('agent_frame_capacity'),
      }),
      { ...context, provider: 'claude' },
    )
    validate('SessionFailure', overloadedWithCause)
    assert.strictEqual(overloadedWithCause.code, 'agent_turn_failed')
    assert.deepEqual(overloadedWithCause.provider_error, {
      kind: 'overloaded',
      result: null,
      http_status: 529,
    })
    assert.deepEqual(
      overloadedWithCause.causes.map((cause) => cause.code),
      ['agent_frame_capacity'],
    )
    assert.strictEqual(overloadedWithCause.category, 'provider_network')
    assert.deepEqual(guidance(overloadedWithCause), OVERLOADED_GUIDANCE)
  })

  test('an untyped error in the guest is stored as an internal failure, without its text', async () => {
    const sentinel = `guest-sentinel ${randomUUID()}`
    // The guest maps the turn's failure, here an ordinary Error from its policy setup.
    const end = await nativeTurnOutcome({
      publishPolicy: async () => {
        throw new Error(sentinel)
      },
      run: async () => {},
    })
    assert.strictEqual(end.outcome, 'agent_turn_failed')
    assert.strictEqual(end.cause, 'agent_unknown')
    // The coordinator rebuilds the failure from the final frame's fields as it does for any turn.
    const untyped = sessionFailure(
      new NativeSessionError(end.outcome, { cause: retainedCause(end.cause) }),
      context,
    )
    validate('SessionFailure', untyped)
    assert.strictEqual(untyped.code, 'agent_turn_failed')
    assert.strictEqual(untyped.category, 'internal')
    assert.deepEqual(guidance(untyped), CATEGORY_GUIDANCE.internal)
    assert.deepEqual(
      untyped.causes.map((cause) => cause.code),
      ['agent_unknown'],
    )
    assert.strictEqual(JSON.stringify(untyped).includes(sentinel), false)
    assert.strictEqual(JSON.stringify(untyped).includes('guest-sentinel'), false)
  })

  test('the VM connection and admission timeout failures keep their categories and guidance', () => {
    const unavailable = sessionFailure(new NativeSessionError('agent_vm_unavailable'), context)
    assert.strictEqual(unavailable.category, 'provider_network')
    assert.strictEqual(unavailable.summary, 'The agent VM had no connection for this provider.')
    assert.strictEqual(
      unavailable.recovery,
      'Check that the VM and its relays are running (pnpm dev starts them), then run the step again.',
    )
    // Once its retries are spent, an admission timeout fails with its own code on either route.
    const admission = sessionFailure(new NativeSessionError('agent_admission_timeout'), context)
    assert.strictEqual(admission.category, 'timeout')
    assert.strictEqual(admission.summary, "The provider CLI didn't start in time.")
    assert.strictEqual(
      admission.recovery,
      'The agent VM may be short of memory or CPU. Lower Sessions at once or give the VM more memory, then run the step again.',
    )
  })

  test('a failure stored before a remap still validates and keeps the category it was stored with', async () => {
    const { failureCause } = await import('./failures/failures.service.ts')
    // As retained before agent_frame_capacity moved to resources.
    const stored = {
      ...sessionFailure(new NativeSessionError('agent_frame_capacity'), context),
      category: 'provider_network' as const,
      summary: 'The provider connection or protocol failed.',
      recovery: 'Check provider availability and connection settings before explicitly retrying.',
    }
    validate('SessionFailure', stored)
    assert.deepEqual(failureCause(stored), { code: 'agent_frame_capacity', provider: 'codex' })
    // Each remapped code's new category is one the contract (and an older build) already lists.
    for (const code of [
      'agent_output_capacity',
      'agent_frame_capacity',
      'agent_process_failed',
      'agent_input_closed',
      'agent_delivery_failed',
    ]) {
      validate('SessionFailure', sessionFailure(new NativeSessionError(code), context))
    }
  })
})
