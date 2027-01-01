import { assert, test } from 'vitest'
import {
  CLAUDE_ERROR_KINDS,
  CODEX_ERROR_KINDS,
  SESSION_FAILURE_CODES,
  START_FRESH_REFUSALS,
  failureCauseText,
  validate,
  type AgentSessionListDto,
} from './index.ts'

const id = (n: number) => `7c3e1d04-92ab-4f6e-b81d-${n.toString(16).padStart(12, '0')}`
const at = '2026-11-24T08:17:00.000Z'

const summary = {
  id: id(1),
  category: 'provider_network',
  summary: 'The provider connection or protocol failed.',
  recovery: 'Check provider availability and connection settings before explicitly retrying.',
  details_available: true,
  failed_at: '2026-11-06T01:10:00.000Z',
}

test('an overloaded Claude turn reads as plain words with its HTTP status', () => {
  const text = failureCauseText({
    code: 'agent_turn_failed',
    provider: 'claude',
    provider_error: { kind: 'overloaded', result: 'error_during_execution', http_status: 529 },
  })
  assert.strictEqual(text, "Couldn't reach Claude: the API was overloaded (HTTP 529)")
})

test('the HTTP status is added only when the provider recorded one', () => {
  const text = failureCauseText({
    code: 'agent_turn_failed',
    provider: 'codex',
    provider_error: { kind: 'serverOverloaded', result: null, http_status: null },
  })
  assert.strictEqual(text, "Couldn't reach Codex: the API was overloaded")
})

test('a cause code without a provider error reads as its own sentence', () => {
  assert.strictEqual(
    failureCauseText({ code: 'agent_tool_refused', provider: 'claude' }),
    "Stopped: the agent tried a tool it isn't allowed to use",
  )
  assert.strictEqual(
    failureCauseText({ code: 'agent_admission_unavailable', provider: 'claude' }),
    "The Claude CLI refused this session's setup",
  )
  assert.strictEqual(
    failureCauseText({ code: 'agent_output_capacity', provider: null }),
    "Stopped: the agent's reply was larger than the session allows",
  )
})

test('an unnamed provider error defers to a more specific code', () => {
  const text = failureCauseText({
    code: 'agent_protocol_invalid',
    provider: 'claude',
    provider_error: { kind: 'unknown', result: null, http_status: null },
  })
  assert.strictEqual(text, "Claude sent a reply the app couldn't read")
})

/** Each provider error kind's sentence, written out so a kind falling through to another shows. */
const KIND_SENTENCES: [provider: 'claude' | 'codex', kind: string, sentence: string][] = [
  ['claude', 'authentication_failed', "Claude couldn't sign in"],
  ['claude', 'oauth_org_not_allowed', "Claude refused the signed-in account's organisation"],
  ['claude', 'account_on_hold', "Claude's account is on hold"],
  ['claude', 'verification_required', 'Claude needs the account to be verified'],
  ['claude', 'billing_error', 'Claude refused the request because of a billing problem'],
  ['claude', 'rate_limit', "Claude's rate limit was reached"],
  ['claude', 'overloaded', "Couldn't reach Claude: the API was overloaded"],
  ['claude', 'invalid_request', 'Claude refused the request as invalid'],
  ['claude', 'model_not_found', "Claude doesn't offer the chosen model"],
  ['claude', 'server_error', "Couldn't reach Claude: the API had a server error"],
  ['claude', 'unknown', 'Claude reported an error without naming it'],
  ['claude', 'max_output_tokens', "Stopped: Claude's reply reached its output limit"],
  ['claude', 'cloud_credential_error', "Claude couldn't use its cloud credentials"],
  ['codex', 'contextWindowExceeded', "Stopped: the conversation outgrew Codex's context window"],
  ['codex', 'sessionBudgetExceeded', 'Stopped: the session used up its budget'],
  ['codex', 'usageLimitExceeded', "Codex's usage limit was reached"],
  ['codex', 'rateLimitExceeded', "Codex's rate limit was reached"],
  ['codex', 'flexUnavailable', "Codex's flex capacity wasn't available"],
  ['codex', 'serverOverloaded', "Couldn't reach Codex: the API was overloaded"],
  ['codex', 'modelNotFound', "Codex doesn't offer the chosen model"],
  ['codex', 'policyCapacityUnavailable', 'Codex had no capacity for this request'],
  ['codex', 'cyberPolicy', 'Codex refused the request under its security policy'],
  ['codex', 'misalignmentPolicyViolation', 'Codex refused the request under its usage policy'],
  ['codex', 'tooManyDenials', "Stopped: too many of the agent's actions were refused"],
  ['codex', 'internalServerError', "Couldn't reach Codex: the API had a server error"],
  ['codex', 'unauthorized', "Codex couldn't sign in"],
  ['codex', 'badRequest', 'Codex refused the request as invalid'],
  ['codex', 'threadRollbackFailed', "Codex couldn't roll the conversation back"],
  ['codex', 'sandboxError', "Codex's sandbox failed"],
  ['codex', 'other', 'Codex reported an error without naming it'],
  ['codex', 'httpConnectionFailed', "Couldn't reach Codex: the connection failed"],
  [
    'codex',
    'responseStreamConnectionFailed',
    "Couldn't reach Codex: its reply couldn't be streamed",
  ],
  ['codex', 'responseStreamDisconnected', 'Lost Codex: its reply stream disconnected'],
  ['codex', 'responseTooManyFailedAttempts', "Couldn't reach Codex: too many attempts failed"],
  ['codex', 'activeTurnNotSteerable', "Codex couldn't take a message during its turn"],
]

/** Each cause code's sentence with Claude as the provider. */
const CODE_SENTENCES: [code: (typeof SESSION_FAILURE_CODES)[number], sentence: string][] = [
  ['agent_login_required', 'Claude needs you to sign in again'],
  ['agent_credentials_unavailable', "Claude's credentials weren't available"],
  ['agent_process_unavailable', "The Claude CLI couldn't be started"],
  ['agent_vm_unavailable', "Claude's agent VM connection wasn't available"],
  ['agent_version_unqualified', "The Claude CLI version isn't supported"],
  ['agent_version_unavailable', "The Claude CLI's version couldn't be read"],
  ['agent_admission_unavailable', "The Claude CLI refused this session's setup"],
  ['agent_admission_timeout', "The Claude CLI took too long to accept this session's setup"],
  ['agent_home_unavailable', "Claude's home directory wasn't available"],
  [
    'agent_home_customizations_refused',
    "Claude's home directory holds customisations the app refuses",
  ],
  ['agent_input_invalid', "The session's input was refused"],
  ['agent_profile_retired', 'This step was queued under an agent profile since retired'],
  [
    'agent_host_customization_refused',
    "The host's Claude setup holds customisations the app refuses",
  ],
  ['agent_policy_refused', "Stopped: the agent's setup didn't match the allowed tools"],
  ['agent_tool_refused', "Stopped: the agent tried a tool it isn't allowed to use"],
  ['agent_request_refused', 'Claude refused the request'],
  ['agent_protocol_invalid', "Claude sent a reply the app couldn't read"],
  ['agent_process_failed', 'The Claude process stopped unexpectedly'],
  ['agent_input_closed', 'The Claude process stopped reading its input'],
  ['agent_delivery_failed', "The turn couldn't be delivered to Claude"],
  ['agent_turn_failed', "Claude's turn failed"],
  ['agent_result_missing', 'Claude finished without a result'],
  ['agent_truncated_frame', "Claude's reply was cut off"],
  ['agent_output_capacity', "Stopped: the agent's reply was larger than the session allows"],
  ['agent_frame_capacity', 'Stopped: an agent message was larger than the session allows'],
  ['agent_memory_exhausted', 'Claude was stopped when its session ran out of memory'],
  ['agent_timeout', 'Stopped: the turn ran past its time limit'],
  ['agent_cancelled', 'The turn was cancelled'],
  ['agent_worker_interrupted', "The session's worker stopped during the turn"],
  ['resume_unavailable', "The conversation can't be resumed"],
  ['agent_reap_pending', "The agent's process hasn't been confirmed stopped"],
  ['invalid_contract', "The agent returned a result the app couldn't accept"],
  ['evidence_unavailable', "A photo the session needed couldn't be delivered"],
  ['agent_unknown', "The session failed for a reason it didn't record"],
]

test('every recorded provider error kind reads as its own sentence', () => {
  const listed = KIND_SENTENCES.map(([provider, kind]) => `${provider}:${kind}`).sort()
  const expected = [
    ...CLAUDE_ERROR_KINDS.map((kind) => `claude:${kind}`),
    ...CODEX_ERROR_KINDS.map((kind) => `codex:${kind}`),
  ].sort()
  assert.deepEqual(listed, expected)
  for (const [provider, kind, sentence] of KIND_SENTENCES) {
    const text = failureCauseText({
      code: 'agent_turn_failed',
      provider,
      provider_error: { kind, result: null, http_status: null },
    })
    assert.strictEqual(text, sentence, `${provider}:${kind}`)
  }
})

test('every cause code reads as its own sentence', () => {
  assert.deepEqual(CODE_SENTENCES.map(([code]) => code).sort(), [...SESSION_FAILURE_CODES].sort())
  for (const [code, sentence] of CODE_SENTENCES) {
    assert.strictEqual(failureCauseText({ code, provider: 'claude' }), sentence, code)
  }
  const distinct = new Set(CODE_SENTENCES.map(([, sentence]) => sentence))
  assert.strictEqual(distinct.size, CODE_SENTENCES.length)
})

test('a turn that reached its turn limit says so, and an unnamed provider error defers to its code', () => {
  assert.strictEqual(
    failureCauseText({
      code: 'agent_turn_failed',
      provider: 'claude',
      provider_error: { kind: 'unknown', result: 'error_max_turns', http_status: null },
    }),
    'Stopped: Claude reached its turn limit',
  )
})

test('a failure summary carries its sanitized cause and last status', () => {
  validate('SessionFailureSummary', {
    ...summary,
    failed_at: at,
    cause: {
      code: 'agent_turn_failed',
      provider: 'claude',
      provider_error: { kind: 'overloaded', result: null, http_status: 529 },
    },
    last_status: { text: 'Reading the batch and fetching photos', at },
  })
  validate('SessionFailureSummary', summary)
  assert.throws(() =>
    validate('SessionFailureSummary', {
      ...summary,
      cause: { code: 'an unlisted code', provider: 'claude' },
    }),
  )
  assert.throws(() =>
    validate('SessionFailureSummary', {
      ...summary,
      cause: { code: 'agent_timeout', provider: 'claude', text: 'raw provider text' },
    }),
  )
})

test('a retained diagnostic never stores the summary-only fields or an unlisted refused name', () => {
  const { failed_at: _recorded, ...stored } = summary
  const diagnostic = {
    ...stored,
    attempt_id: id(2),
    lineage_id: id(3),
    turn: '1',
    timestamp: at,
    correlation_id: id(4),
    code: 'agent_turn_failed',
    stage: 'turn',
    provider: 'claude',
    model: null,
    cli_version: null,
    provider_session_id: null,
    causes: [],
    truncated: false,
  }
  validate('SessionFailure', diagnostic)
  const refused_tool = { event: 'item', type: 'mcpToolCall', server: 'intake', tool: 'unknown' }
  validate('SessionFailure', { ...diagnostic, refused_tool })
  for (const change of [
    { tool: 'raw tool name' },
    { server: 'raw server name' },
    { type: 'rawType' },
    { arguments: {} },
  ]) {
    assert.throws(() =>
      validate('SessionFailure', { ...diagnostic, refused_tool: { ...refused_tool, ...change } }),
    )
  }
  assert.throws(() =>
    validate('SessionFailure', { ...diagnostic, cause: { code: 'agent_timeout', provider: null } }),
  )
})

test('Start fresh eligibility is allowed or names one refusal', () => {
  const job = (start_fresh: unknown) => ({
    attempt_id: id(5),
    batch_id: id(6),
    job_id: id(7),
    subject_id: id(8),
    stage: 'research',
    state: 'failed',
    latest_on_job: true,
    attempt_number: 3,
    selection: null,
    settings_revision: null,
    queued_at: at,
    started_at: at,
    finished_at: at,
    state_since: at,
    native_session_id: null,
    actual_model: null,
    progress: 'settled',
    occupies_lane: false,
    session_state: 'failed',
    failure: summary,
    latest_status: null,
    archived: false,
    runs_on: 'agent_vm',
    web: { public_pages: true, prefer_datasheets: false },
    start_fresh,
    continuation: { action: 'fresh', needs: [], stopped: 'failed' },
    earlier_attempts: [
      {
        attempt_id: id(9),
        job_id: id(7),
        number: 2,
        state: 'superseded',
        session_state: 'failed',
        queued_at: at,
        ended_at: at,
        failure: summary,
        occupies_slot: false,
      },
    ],
    earlier_attempt_count: 2,
  })
  const list = (start_fresh: unknown): AgentSessionListDto =>
    ({
      sessions: [job(start_fresh)],
      filter: 'needs_attention',
      counts: { needs_attention: 1, working: 0, waiting: 0, queued: 0, done_today: 0, all: 3 },
      totals: { slots_in_use: 0, queued: 0, waiting: 0 },
      batches: [
        { batch_id: id(6), archived: false, sessions: 3, matching: 1, first_started_at: at },
      ],
      paused_batch_ids: [],
      next_before: null,
    }) as AgentSessionListDto
  validate('AgentSessionList', list({ allowed: true }))
  for (const reason of START_FRESH_REFUSALS) {
    validate('AgentSessionList', list({ allowed: false, reason }))
  }
  assert.throws(() => validate('AgentSessionList', list({ allowed: false })))
  assert.throws(() => validate('AgentSessionList', list({ allowed: false, reason: 'busy' })))
  // The server doesn't send each batch's pause state or a decision's settings revision yet.
  const later = list({ allowed: true, settings_revision: '12' })
  later.batches = later.batches.map((batch) => ({ ...batch, paused: true }))
  validate('AgentSessionList', later)
  validate(
    'AgentSessionList',
    list({ allowed: false, reason: 'batch_archived', settings_revision: null }),
  )
  assert.throws(() => validate('AgentSessionList', list({ allowed: true, settings_revision: 'x' })))
})

test('the session query takes a filter, a batch and the day bounds', () => {
  validate('AgentSessionQuery', {
    filter: 'done_today',
    batch_id: id(6),
    day_start: '2026-11-24T00:00:00.000+11:00',
    day_end: '2026-11-25T00:00:00.000+11:00',
    before: 'WyIyMDI2LTExLTI0VDA4OjE3OjAwLjAwMFoiXQ',
  })
  assert.throws(() => validate('AgentSessionQuery', { filter: 'running' }))
  assert.throws(() => validate('AgentSessionQuery', { before: 'not a cursor!' }))
})
