import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import {
  CLAUDE_ERROR_KINDS,
  CLAUDE_RESULT_TYPES,
  CODEX_ERROR_KINDS,
  CODEX_ITEM_TYPES,
  CODEX_REQUEST_METHODS,
  REFUSED_TOOL_NAMES,
  REFUSED_TOOL_SERVERS,
  type SessionFailureCode,
  type SessionFailureDto,
  continuationAdvice,
  type SessionContinuationDto,
} from '@invimport/contracts'
import { IntakeError } from '#/errors/intake-error.ts'
import { RunnerFrameError, type FrameFault } from '#/agents/shared-vm/frames.ts'
import { providerErrorGuidance } from './provider-error-guidance.ts'

type Category = SessionFailureDto['category']
/** Typed into the contracts' code list, so a code the summaries can't name doesn't compile. */
export const categories: Record<Exclude<SessionFailureCode, 'agent_unknown'>, Category> = {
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
}
const descriptions: Record<Category, { summary: string; recovery: string }> = {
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
    // Kept as stored; reads give `recoveryFor`'s advice for the session as it is then.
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

/** Only explicitly typed application failures may supply a diagnostic code. */
export type ProviderErrorDto = NonNullable<SessionFailureDto['provider_error']>

const CLAUDE_KINDS = new Set<string>(CLAUDE_ERROR_KINDS)
const CLAUDE_RESULTS = new Set<string>(CLAUDE_RESULT_TYPES)
const CODEX_KINDS = new Set<string>(CODEX_ERROR_KINDS)

const PROVIDER_ERROR_KINDS = { claude: CLAUDE_KINDS, codex: CODEX_KINDS }

/**
 * A provider error reduced to the fixed lists: an unlisted kind is `unknown`, and an unlisted
 * result type or an out-of-range status is null. Provider text never enters it.
 */
export function providerError(
  provider: 'claude' | 'codex',
  reported: { kind?: unknown; result?: unknown; httpStatus?: unknown },
): ProviderErrorDto {
  const kind = reported.kind
  const listedKind =
    typeof kind === 'string' && PROVIDER_ERROR_KINDS[provider].has(kind) ? kind : 'unknown'
  const result =
    provider === 'claude' &&
    typeof reported.result === 'string' &&
    CLAUDE_RESULTS.has(reported.result)
      ? reported.result
      : null
  const status = reported.httpStatus
  const httpStatus =
    Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599
      ? (status as number)
      : null
  return { kind: listedKind, result, http_status: httpStatus }
}

/** A provider error retained from the guest or another boundary, re-checked against the lists. */
export function retainedProviderError(
  provider: 'claude' | 'codex' | null | undefined,
  value: unknown,
): ProviderErrorDto | undefined {
  if (!provider || !value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const reported = value as Record<string, unknown>
  return providerError(provider, {
    kind: reported.kind,
    result: reported.result,
    httpStatus: reported.http_status,
  })
}

export type RefusedToolDto = NonNullable<SessionFailureDto['refused_tool']>

const REFUSED_TYPES: Record<string, ReadonlySet<string>> = {
  item: new Set<string>(CODEX_ITEM_TYPES),
  request: new Set<string>(CODEX_REQUEST_METHODS),
}
const REFUSED_SERVERS = new Set<string>(REFUSED_TOOL_SERVERS)
const REFUSED_NAMES = new Set<string>(REFUSED_TOOL_NAMES)

function listedName(value: unknown, listed: ReadonlySet<string>) {
  return typeof value === 'string' && listed.has(value) ? value : 'unknown'
}

/**
 * What a Codex turn was refused for, reduced to the fixed lists: an unlisted name, which a model
 * or provider may have written, is `unknown`. Only an MCP tool call has a server and a tool.
 */
export function refusedTool(reported: {
  event: 'item' | 'request'
  type?: unknown
  server?: unknown
  tool?: unknown
}): RefusedToolDto {
  const type = listedName(reported.type, REFUSED_TYPES[reported.event]!)
  const toolCall = type === 'mcpToolCall'
  return {
    event: reported.event,
    type,
    server: toolCall ? listedName(reported.server, REFUSED_SERVERS) : null,
    tool: toolCall ? listedName(reported.tool, REFUSED_NAMES) : null,
  }
}

/** A refused tool retained from the guest or another boundary, re-checked against the lists. */
export function retainedRefusedTool(
  provider: 'claude' | 'codex' | null | undefined,
  value: unknown,
): RefusedToolDto | undefined {
  if (provider !== 'codex' || !value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const { event, type, server, tool } = value as Record<string, unknown>
  if (event !== 'item' && event !== 'request') {
    return undefined
  }
  return refusedTool({ event, type, server, tool })
}

export class NativeSessionError extends IntakeError {
  /** The provider's own error kind, when a turn failed with one. */
  readonly providerError?: ProviderErrorDto
  /** What the session refused, when a Codex turn ended for a tool. */
  readonly refusedTool?: RefusedToolDto

  constructor(
    readonly code: string,
    options?: ErrorOptions & { providerError?: ProviderErrorDto; refusedTool?: RefusedToolDto },
  ) {
    super(code, options)
    this.providerError = options?.providerError
    this.refusedTool = options?.refusedTool
  }
}

/**
 * A turn whose VM worker is gone, with nothing to name why or only a lost connection. It reads as a
 * stopped CLI, but nothing says the turn caused it, so it isn't counted (`crashedTurnsAfter`).
 */
// TODO(#1466): a turn that ends its own VM worker looks the same, so it is resumed without a limit.
export class VmWorkerLost extends NativeSessionError {
  constructor(options?: ErrorOptions) {
    super('agent_process_failed', options)
  }
}

interface Context {
  attemptId: string
  lineageId: string
  turn: string
  stage: SessionFailureDto['stage']
  provider?: 'codex' | 'claude' | null
  model?: string | null
  providerSessionId?: string | null
  cliVersion?: string | null
}

/** Codes whose summary and recovery are more specific than their category's. */
const codeDescriptions: Partial<Record<string, { summary: string; recovery: string }>> = {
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
  agent_process_failed: {
    summary: 'The provider CLI stopped before the turn finished.',
    recovery:
      'If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing.',
  },
  agent_vm_unavailable: {
    summary: 'The agent VM had no connection for this provider.',
    recovery:
      'Check that the VM and its relays are running (pnpm dev starts them), then run the step again.',
  },
}

/** A turn still settling: its process must be confirmed gone before anything continues it. */
const SETTLING =
  'Wait until the process is confirmed stopped. The session then shows how to continue it.'

/**
 * A retained failure's advice for the session as it is now. An interruption settles in different
 * states (a host crash `interrupted`, the same crash on a VM `failed`, a cancelled attempt
 * `cancelled`), and its batch may be paused or archived or the session replaced since, so its
 * advice is the session's continuation (`continuation.ts`); other categories keep their stored
 * advice, as does a failure with no continuation to give.
 */
export function recoveryFor(
  failure: Pick<SessionFailureDto, 'category' | 'recovery'>,
  continuation: SessionContinuationDto | undefined,
) {
  if (failure.category !== 'interrupted' || continuation === undefined) {
    return failure.recovery
  }
  if (continuation.action === 'running') {
    return SETTLING
  }
  return continuationAdvice(continuation) ?? failure.recovery
}

function known(error: unknown) {
  const code: SessionFailureCode =
    error instanceof NativeSessionError && Object.hasOwn(categories, error.code)
      ? (error.code as SessionFailureCode)
      : 'agent_unknown'
  const category = code === 'agent_unknown' ? 'internal' : categories[code]
  return { code, category, ...descriptions[category], ...codeDescriptions[code] }
}

/**
 * A failure's code, with the category and guidance of what a failed turn reported: its provider's
 * error, the more specific fact, or else the cause a VM guest sent, so the turn reads as the same
 * failure on a host would.
 */
function described(
  error: unknown,
  provider: Context['provider'],
  reported: ProviderErrorDto | undefined,
) {
  const failure = known(error)
  if (failure.code !== 'agent_turn_failed') {
    return failure
  }
  if (provider && reported) {
    const guidance = providerErrorGuidance(provider, reported)
    return { ...failure, ...descriptions[guidance.category], ...guidance }
  }
  const causeCode = failureCauseCode(error)
  if (causeCode === 'agent_turn_failed') {
    return failure
  }
  const { category, summary, recovery } = known(new NativeSessionError(causeCode))
  return { ...failure, category, summary, recovery }
}

/** Construct an allowlisted record; never serialize an Error, stack or provider payload. */
export function sessionFailure(error: unknown, context: Context): SessionFailureDto {
  const reported =
    error instanceof NativeSessionError
      ? retainedProviderError(context.provider, error.providerError)
      : undefined
  const failure = described(error, context.provider, reported)
  const causes: SessionFailureDto['causes'] = []
  const seen = new Set<unknown>([error])
  let cause = error instanceof Error ? error.cause : undefined
  while (cause && causes.length < 4 && !seen.has(cause)) {
    seen.add(cause)
    const detail = known(cause)
    causes.push({ code: detail.code, summary: detail.summary })
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return {
    id: randomUUID(),
    details_available: true,
    attempt_id: context.attemptId,
    lineage_id: context.lineageId,
    turn: context.turn,
    timestamp: clock.wallNow().toISOString(),
    correlation_id: randomUUID(),
    code: failure.code,
    category: failure.category,
    summary: failure.summary,
    recovery: failure.recovery,
    stage: context.stage,
    provider: context.provider ?? null,
    model:
      context.model && /^(?:gpt-|o[1-9]|claude-)[a-zA-Z0-9.-]{0,110}$/.test(context.model)
        ? context.model
        : null,
    provider_session_id:
      context.providerSessionId && /^[0-9a-f-]{36}$/.test(context.providerSessionId)
        ? context.providerSessionId
        : null,
    cli_version:
      context.cliVersion && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(context.cliVersion)
        ? context.cliVersion
        : null,
    causes,
    truncated: Boolean(cause),
    ...(reported ? { provider_error: reported } : {}),
    ...refusedToolField(error, context.provider),
  }
}

function refusedToolField(error: unknown, provider: Context['provider']) {
  if (!(error instanceof NativeSessionError) || error.code !== 'agent_tool_refused') {
    return {}
  }
  const retained = retainedRefusedTool(provider, error.refusedTool)
  return retained ? { refused_tool: retained } : {}
}

/**
 * The most specific typed code behind a failure: a wrapped cause's, or the error's own. An
 * untyped error is `agent_unknown`, so no exception text ever leaves the process that saw it.
 */
export function failureCauseCode(error: unknown) {
  if (!(error instanceof NativeSessionError)) {
    return 'agent_unknown'
  }
  return error.cause instanceof NativeSessionError ? error.cause.code : error.code
}

/** A cause received from a guest or tool worker, kept only when it is a registered code. */
export function retainedCause(value: unknown) {
  // agent_unknown is the senders' code for an untyped error; it has no category of its own.
  const registered =
    typeof value === 'string' && (value === 'agent_unknown' || Object.hasOwn(categories, value))
  return registered ? new NativeSessionError(value as string) : undefined
}

/**
 * The failure code stored for each way a VM frame or its connection fails. A frame cut off is the
 * connection's loss too: `agent_truncated_frame` would say the provider's own reply was cut off.
 */
export const FRAME_FAILURES: Record<FrameFault, SessionFailureCode> = {
  runner_frame_limit: 'agent_frame_capacity',
  invalid_runner_frame: 'agent_protocol_invalid',
  runner_frame_truncated: 'agent_vm_unavailable',
  runner_disconnected: 'agent_vm_unavailable',
}

/** A VM frame error as the cause a session stores, or undefined for any other error. */
export function frameFailure(error: unknown) {
  return error instanceof RunnerFrameError
    ? new NativeSessionError(FRAME_FAILURES[error.code])
    : undefined
}
