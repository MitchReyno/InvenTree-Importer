import { Type, type Static } from '@sinclair/typebox'
import { Id, CursorSequence } from './scalars.ts'
import { statusLine } from './processing.ts'

export const SessionFailureCategory = Type.Union(
  (
    [
      'authentication',
      'configuration',
      'tool_policy',
      'validation',
      'evidence',
      'provider_network',
      'timeout',
      'interrupted',
      'resources',
      'internal',
    ] as const
  ).map((value) => Type.Literal(value)),
)

const text = (maximum: number) => Type.String({ maxLength: maximum })

/** Claude Code 2.1.319's assistant `error` kinds, read from the CLI. */
export const CLAUDE_ERROR_KINDS = [
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
  'billing_error',
  'rate_limit',
  'overloaded',
  'invalid_request',
  'model_not_found',
  'server_error',
  'unknown',
  'max_output_tokens',
  'cloud_credential_error',
] as const

/** Claude Code's `result` subtypes. */
export const CLAUDE_RESULT_TYPES = ['success', 'error_during_execution', 'error_max_turns'] as const

/** codex-cli 0.166.0's `CodexErrorInfo` kinds, from `codex app-server generate-json-schema`. */
export const CODEX_ERROR_KINDS = [
  'contextWindowExceeded',
  'sessionBudgetExceeded',
  'usageLimitExceeded',
  'rateLimitExceeded',
  'flexUnavailable',
  'serverOverloaded',
  'modelNotFound',
  'policyCapacityUnavailable',
  'cyberPolicy',
  'misalignmentPolicyViolation',
  'tooManyDenials',
  'internalServerError',
  'unauthorized',
  'badRequest',
  'threadRollbackFailed',
  'sandboxError',
  'other',
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts',
  'activeTurnNotSteerable',
] as const

/** codex-cli 0.166.0's `ThreadItem` types, from its app-server JSON schema. */
export const CODEX_ITEM_TYPES = [
  'userMessage',
  'hookPrompt',
  'agentMessage',
  'functionCallOutput',
  'plan',
  'reasoning',
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'subAgentActivity',
  'webSearch',
  'imageView',
  'sleep',
  'imageGeneration',
  'enteredReviewMode',
  'exitedReviewMode',
  'contextCompaction',
] as const

/** codex-cli 0.166.0's `ServerRequest` methods, from its app-server's stable JSON schema. */
export const CODEX_REQUEST_METHODS = [
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/tool/requestUserInput',
  'mcpServer/elicitation/request',
  'item/permissions/requestApproval',
  'item/tool/call',
  'account/chatgptAuthTokens/refresh',
  'attestation/generate',
  'applyPatchApproval',
  'execCommandApproval',
] as const

/** The app's MCP server, and the name Codex gives its own resource listings. */
export const REFUSED_TOOL_SERVERS = ['intake', 'codex'] as const

/** Codex's built-in MCP resource tools, the only tools a refused call is named by. */
export const REFUSED_TOOL_NAMES = [
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
] as const

/**
 * Every typed failure code a diagnostic records. `agent_unknown` stands for an untyped error,
 * whose text is never kept.
 */
export const SESSION_FAILURE_CODES = [
  'agent_login_required',
  'agent_credentials_unavailable',
  'agent_process_unavailable',
  'agent_vm_unavailable',
  'agent_version_unqualified',
  'agent_version_unavailable',
  'agent_admission_unavailable',
  'agent_admission_timeout',
  'agent_home_unavailable',
  'agent_home_customizations_refused',
  'agent_input_invalid',
  'agent_profile_retired',
  'agent_host_customization_refused',
  'agent_policy_refused',
  'agent_tool_refused',
  'agent_request_refused',
  'agent_protocol_invalid',
  'agent_process_failed',
  'agent_input_closed',
  'agent_delivery_failed',
  'agent_turn_failed',
  'agent_result_missing',
  'agent_truncated_frame',
  'agent_output_capacity',
  'agent_frame_capacity',
  'agent_memory_exhausted',
  'agent_timeout',
  'agent_cancelled',
  'agent_worker_interrupted',
  'resume_unavailable',
  'agent_reap_pending',
  'invalid_contract',
  'evidence_unavailable',
  'agent_unknown',
] as const
export type SessionFailureCode = (typeof SESSION_FAILURE_CODES)[number]

const literals = (values: readonly string[]) =>
  Type.Union([...new Set(values)].map((value) => Type.Literal(value)))

/** The provider's own structured error for a failed turn, from a fixed list: never its text. */
export const SessionProviderError = Type.Object(
  {
    kind: literals(['unknown', ...CLAUDE_ERROR_KINDS, ...CODEX_ERROR_KINDS]),
    result: Type.Union([literals(CLAUDE_RESULT_TYPES), Type.Null()]),
    http_status: Type.Union([Type.Integer({ minimum: 100, maximum: 599 }), Type.Null()]),
  },
  { additionalProperties: false },
)

/**
 * What a session refused of Codex's, from fixed lists: an unlisted name is `unknown`. The server
 * and tool are given for an MCP tool call only, and its arguments and result never are.
 */
export const SessionRefusedTool = Type.Object(
  {
    event: literals(['item', 'request']),
    type: literals(['unknown', ...CODEX_ITEM_TYPES, ...CODEX_REQUEST_METHODS]),
    server: Type.Union([literals(['unknown', ...REFUSED_TOOL_SERVERS]), Type.Null()]),
    tool: Type.Union([literals(['unknown', ...REFUSED_TOOL_NAMES]), Type.Null()]),
  },
  { additionalProperties: false },
)

/**
 * What went wrong, from the allowlists only: the most specific typed code behind the failure and
 * the provider's error where one was recorded. Absent when neither says more than "the turn
 * failed", as for failures recorded before causes were kept.
 */
export const SessionFailureCause = Type.Object(
  {
    code: Type.Union(SESSION_FAILURE_CODES.map((code) => Type.Literal(code))),
    provider: Type.Union([Type.Literal('codex'), Type.Literal('claude'), Type.Null()]),
    provider_error: Type.Optional(SessionProviderError),
  },
  { additionalProperties: false },
)

const failureFields = {
  id: Id,
  category: SessionFailureCategory,
  summary: text(256),
  /** What the operator can do next; carried here so it shows without the details read. */
  recovery: text(512),
  details_available: Type.Boolean(),
}

export const SessionFailureSummary = Type.Object(
  {
    ...failureFields,
    /** When the failure was recorded. Absent from summaries read before it was carried. */
    failed_at: Type.Optional(text(40)),
    cause: Type.Optional(SessionFailureCause),
    /** The failed attempt's last status line, which may be older than any loaded history. */
    last_status: Type.Optional(
      Type.Object({ text: statusLine, at: text(40) }, { additionalProperties: false }),
    ),
  },
  { additionalProperties: false },
)
export const SessionFailure = Type.Object(
  {
    ...failureFields,
    attempt_id: Id,
    lineage_id: Id,
    turn: CursorSequence,
    timestamp: text(40),
    correlation_id: Id,
    code: text(80),
    stage: Type.Union([Type.Literal('startup'), Type.Literal('turn'), Type.Literal('reap')]),
    provider: Type.Union([Type.Literal('codex'), Type.Literal('claude'), Type.Null()]),
    model: Type.Union([text(128), Type.Null()]),
    cli_version: Type.Union([text(40), Type.Null()]),
    provider_session_id: Type.Union([text(128), Type.Null()]),
    causes: Type.Array(
      Type.Object({ code: text(80), summary: text(256) }, { additionalProperties: false }),
      { maxItems: 4 },
    ),
    truncated: Type.Boolean(),
    /**
     * The provider's own structured error for a failed turn, from a fixed list: never its text.
     * Absent from failures retained before it existed and from turns settled from a journal.
     */
    provider_error: Type.Optional(SessionProviderError),
    /** What a Codex turn was refused for; absent when admission's MCP server check refused it or the journal settled it. */
    refused_tool: Type.Optional(SessionRefusedTool),
  },
  { additionalProperties: false },
)
export type SessionFailureDto = Static<typeof SessionFailure>
export type SessionFailureSummaryDto = Static<typeof SessionFailureSummary>
export type SessionFailureCauseDto = Static<typeof SessionFailureCause>
export const sessionFailureSchemas = { SessionFailure, SessionFailureSummary, SessionFailureCause }
