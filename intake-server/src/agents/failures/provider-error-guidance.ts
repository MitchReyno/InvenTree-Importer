import type {
  CLAUDE_ERROR_KINDS,
  CLAUDE_RESULT_TYPES,
  CODEX_ERROR_KINDS,
  SessionFailureDto,
} from '@invimport/contracts'

type ClaudeKind = (typeof CLAUDE_ERROR_KINDS)[number]
type ClaudeResult = (typeof CLAUDE_RESULT_TYPES)[number]
type CodexKind = (typeof CODEX_ERROR_KINDS)[number]

/** A failure's category, with its own summary and recovery where the category's say too much. */
export interface FailureGuidance {
  category: SessionFailureDto['category']
  summary?: string
  recovery?: string
}

const RUN_AGAIN_SAME_WAY = 'Run the step again. If it stops the same way,'

/** What a provider error proves, and only that: the kind's own sentence names the detail. */
const REASONS = {
  sign_in: { category: 'authentication' },
  account_refused: {
    category: 'authentication',
    summary: 'The provider refused the signed-in account.',
    recovery:
      'Check the account with the provider: its organisation, any hold and any verification it needs. Then start a fresh session, or sign in with another account first.',
  },
  access_refused: {
    category: 'authentication',
    summary: 'The provider refused access.',
    recovery:
      'Check that the selected login or API credential may use this provider and model, then start a fresh session.',
  },
  usage_limit: {
    category: 'resources',
    summary: "The provider account's usage limit was reached.",
    recovery:
      "Check the account's credit or plan with the provider. Once it has credit or its limit resets, run the step again.",
  },
  billing: {
    category: 'resources',
    summary: 'The provider refused the request because of a billing problem.',
    recovery:
      "Check the account's billing, credit and plan with the provider. Once that is settled, run the step again.",
  },
  rate_limit: {
    category: 'resources',
    summary: "The provider limited the account's requests.",
    recovery:
      "Wait a while, then run the step again. If it keeps happening, lower Sessions at once or check the account's credit and plan.",
  },
  context_window: {
    category: 'resources',
    summary: "The conversation outgrew the model's context window.",
    recovery:
      'Start a fresh session, which begins a new conversation. If that one outgrows it too, choose a model with a larger window or give the step less to read.',
  },
  session_budget: {
    category: 'resources',
    summary: 'The session used up its budget.',
    recovery: 'Start a fresh session. If it stops the same way, review what the session was doing.',
  },
  output_limit: {
    category: 'resources',
    summary: "The agent's reply reached the provider's output limit.",
    recovery: `${RUN_AGAIN_SAME_WAY} add a step instruction asking for shorter replies.`,
  },
  turn_limit: {
    category: 'resources',
    summary: 'The agent reached its turn limit.',
    recovery: `${RUN_AGAIN_SAME_WAY} review what the session was doing.`,
  },
  no_capacity: {
    category: 'provider_network',
    summary: 'The provider had no capacity for the request.',
    recovery:
      "Wait a while, then run the step again. If it keeps happening, check the provider's status.",
  },
  server_error: {
    category: 'provider_network',
    summary: 'The provider had a server error.',
    recovery:
      "Wait a while, then run the step again. If it keeps happening, check the provider's status.",
  },
  connection: { category: 'provider_network' },
  model_unavailable: {
    category: 'configuration',
    summary: "The provider doesn't offer the chosen model.",
    recovery:
      'Choose a model the account can use in Settings › Agents, then start a fresh session.',
  },
  invalid_request: {
    category: 'validation',
    summary: 'The provider refused the request as invalid.',
    recovery:
      "Start a fresh session, as the same conversation is likely to be refused again. If that is refused too, check the step's model and settings.",
  },
  policy_refused: {
    category: 'tool_policy',
    summary: 'The provider refused the request under its own policy.',
    recovery:
      "The same request is likely to be refused again. Review the step's instructions and evidence, then start a fresh session.",
  },
  actions_refused: {
    category: 'tool_policy',
    summary: "Too many of the agent's actions were refused.",
    recovery:
      'Review the session history for what the agent tried, then start a fresh session after correcting it.',
  },
  sandbox: {
    category: 'configuration',
    summary: "The provider CLI's sandbox failed.",
    recovery:
      'Check the supported CLI version and its sandbox setup, then start a fresh session after correcting it.',
  },
  conversation_control: {
    category: 'provider_network',
    summary: "The provider CLI couldn't change the conversation as asked.",
    recovery: 'Start a fresh session. If it stops the same way, check the supported CLI version.',
  },
  unnamed: {
    category: 'internal',
    summary: 'The provider reported an error without naming its cause.',
    recovery:
      "Review the session history, then run the step again. If it fails the same way, check the provider's status and the account.",
  },
} as const satisfies Record<string, FailureGuidance>

type Reason = keyof typeof REASONS

/** Every kind each provider lists, so a new kind doesn't compile until it is placed. */
const claudeReasons: Record<ClaudeKind, Reason> = {
  authentication_failed: 'sign_in',
  oauth_org_not_allowed: 'account_refused',
  account_on_hold: 'account_refused',
  verification_required: 'account_refused',
  billing_error: 'billing',
  rate_limit: 'rate_limit',
  overloaded: 'no_capacity',
  invalid_request: 'invalid_request',
  model_not_found: 'model_unavailable',
  server_error: 'server_error',
  unknown: 'unnamed',
  max_output_tokens: 'output_limit',
  cloud_credential_error: 'sign_in',
}

const codexReasons: Record<CodexKind, Reason> = {
  contextWindowExceeded: 'context_window',
  sessionBudgetExceeded: 'session_budget',
  usageLimitExceeded: 'usage_limit',
  rateLimitExceeded: 'rate_limit',
  flexUnavailable: 'no_capacity',
  serverOverloaded: 'no_capacity',
  modelNotFound: 'model_unavailable',
  policyCapacityUnavailable: 'no_capacity',
  cyberPolicy: 'policy_refused',
  misalignmentPolicyViolation: 'policy_refused',
  tooManyDenials: 'actions_refused',
  internalServerError: 'server_error',
  unauthorized: 'sign_in',
  badRequest: 'invalid_request',
  threadRollbackFailed: 'conversation_control',
  sandboxError: 'sandbox',
  other: 'unnamed',
  httpConnectionFailed: 'connection',
  responseStreamConnectionFailed: 'connection',
  responseStreamDisconnected: 'connection',
  responseTooManyFailedAttempts: 'connection',
  activeTurnNotSteerable: 'conversation_control',
}

/** What a result type adds when the kind names nothing; null where it only says the turn failed. */
const claudeResultReasons: Record<ClaudeResult, Reason | null> = {
  success: null,
  error_during_execution: null,
  error_max_turns: 'turn_limit',
}

/** The refusals an HTTP status names by itself. */
const refusalStatuses: Readonly<Record<number, Reason>> = {
  400: 'invalid_request',
  401: 'sign_in',
  402: 'billing',
  403: 'access_refused',
  429: 'rate_limit',
}

const PROVIDER_OVERLOADED_STATUS = 529
const FIRST_SERVER_ERROR_STATUS = 500

function serverReason(status: number | null): Reason | undefined {
  if (status === null || status < FIRST_SERVER_ERROR_STATUS) {
    return undefined
  }
  return status === PROVIDER_OVERLOADED_STATUS ? 'no_capacity' : 'server_error'
}

function listedReason<Name extends string, Value>(table: Record<Name, Value>, name: string) {
  return Object.hasOwn(table, name) ? table[name as Name] : undefined
}

function reasonFor(
  provider: 'claude' | 'codex',
  error: NonNullable<SessionFailureDto['provider_error']>,
): Reason {
  const named =
    provider === 'claude'
      ? listedReason(claudeReasons, error.kind)
      : listedReason(codexReasons, error.kind)
  const refusal = error.http_status === null ? undefined : refusalStatuses[error.http_status]
  if (named === 'connection') {
    // A refusal's status is an answer, so the connection worked; a 5xx may be a gateway's.
    return refusal ?? named
  }
  if (named && named !== 'unnamed') {
    return named
  }
  const result = error.result === null ? null : listedReason(claudeResultReasons, error.result)
  return result ?? refusal ?? serverReason(error.http_status) ?? 'unnamed'
}

/** The category and advice for a failed turn's provider error, already reduced to the lists. */
export function providerErrorGuidance(
  provider: 'claude' | 'codex',
  error: NonNullable<SessionFailureDto['provider_error']>,
): FailureGuidance {
  return REASONS[reasonFor(provider, error)]
}
