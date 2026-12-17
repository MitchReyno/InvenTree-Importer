import { SessionFailureSummary } from './session-failures.ts'
import { SessionContinuation } from './session-continuation.ts'
import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Id, IsoTime, Revision, CursorSequence } from './scalars.ts'
import {
  ProcessingState,
  ProcessingStageV2,
  ProcessingQuestionSpec,
  ProcessingProposalV2,
  StartFreshEligibility,
} from './processing.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

import { AgentEffort, AgentSelection } from './agent-selection.ts'
import { SessionHistoryAttempt, SessionLatestStatus, SessionState } from './sessions.ts'
import { STEP_INSTRUCTIONS_MAX_CHARACTERS } from './step-instructions.ts'
import type { AgentSelectionDto } from './agent-selection.ts'
export {
  AgentEffort,
  AgentSelection,
  OneTurnAgentSelection,
  type AgentEffortDto,
  type AgentSelectionDto,
} from './agent-selection.ts'
/** How many sessions may run provider turns at once; waiting sessions hold no slot. */
export const SessionConcurrency = Type.Integer({ minimum: 1, maximum: 8 })
const lotsPerSession = Type.Integer({ minimum: 1, maximum: 20 })
/** How many lots of the same mode a new Research or Images session takes at most. */
export const LotsPerSession = object({ research: lotsPerSession, images: lotsPerSession })
export type AgentProviderId = AgentSelectionDto['provider']
/**
 * Each provider's default model before any settings are saved, and the first save's fallback.
 * The pickers list the providers' own models (`agents/models`); this only seeds new settings.
 */
export const DEFAULT_MODEL_BEFORE_SAVE: Record<AgentProviderId, string> = {
  claude: 'sonnet',
  codex: 'gpt-6.1-sol',
}
/** The steps that can name their own provider and model; any other step uses the default. */
export const AGENT_SETTINGS_STAGES = ['examine', 'research', 'images', 'inventory'] as const
export type AgentSettingsStage = (typeof AGENT_SETTINGS_STAGES)[number]

// Bounded by the request body; the model ID pattern and its 128-character limit are checked on
// save, which answers invalid_agent_settings.
const modelText = Type.String()
const providerFields = {
  enabled: Type.Boolean(),
  authentication: AgentSelection.properties.authentication,
  /** May be empty while the provider is off. */
  default_model: modelText,
  /** The effort sent with the default model; absent is Default, which sends none. */
  default_effort: Type.Optional(AgentEffort),
}
export const AgentProviderSettings = object(providerFields)
export const AgentStageSelection = object({
  provider: AgentSelection.properties.provider,
  model: modelText,
  /** The effort sent with this step's model; absent is Default, which sends none. */
  effort: Type.Optional(AgentEffort),
})
/** A step that is absent uses the default provider and its default model. */
export const AgentStageSelections = object({
  examine: Type.Optional(AgentStageSelection),
  research: Type.Optional(AgentStageSelection),
  images: Type.Optional(AgentStageSelection),
  inventory: Type.Optional(AgentStageSelection),
})
// Bounded here as the request body is; the 1,000-character limit itself is checked on save, which
// answers invalid_agent_settings.
const stepInstructions = Type.String({
  minLength: 1,
  maxLength: 2 * STEP_INSTRUCTIONS_MAX_CHARACTERS,
})
/** Each agent step's own instructions; a step without any is absent. Inventory has none. */
export const AgentStageInstructions = object({
  examine: Type.Optional(stepInstructions),
  research: Type.Optional(stepInstructions),
  images: Type.Optional(stepInstructions),
})
export const AGENT_TEXT_LIMITS = {
  new_batch_instructions: 8192,
  part_description_style: 500,
} as const
const agentSettingsFields = {
  providers: object({ claude: AgentProviderSettings, codex: AgentProviderSettings }),
  /** Null exactly when no provider is on. */
  default_provider: Type.Union([AgentSelection.properties.provider, Type.Null()]),
  stage_selections: AgentStageSelections,
  session_concurrency: SessionConcurrency,
  /** Sealed into each new lot group; running sessions keep theirs. */
  lots_per_session: LotsPerSession,
  /** Copied into each new batch's instructions at creation. */
  new_batch_instructions: Type.String({ maxLength: AGENT_TEXT_LIMITS.new_batch_instructions }),
  /** Operator guidance sealed into each new session of its step, after the app's own rules. */
  stage_instructions: AgentStageInstructions,
  /** Operator guidance sealed into each new session for Part descriptions. */
  part_description_style: Type.String({ maxLength: AGENT_TEXT_LIMITS.part_description_style }),
  /** Whether new batches start with Auto tags on. */
  auto_tags_default: Type.Boolean(),
  /** Web research for VM tool sessions, sealed into each new attempt. */
  web: object({ public_pages: Type.Boolean(), prefer_datasheets: Type.Boolean() }),
}
const HoldId = Type.String({ pattern: '^[0-9a-f]{32}$' })
const CredentialChoice = Type.Union([
  object({ hold_id: HoldId }),
  object({ remove: Type.Literal(true) }),
])
const ProviderChanges = object({
  subscription: Type.Optional(CredentialChoice),
  api_key: Type.Optional(CredentialChoice),
})
export const AgentSettings = object({ revision: CursorSequence, ...agentSettingsFields })
/** The whole settings object, saved under one revision. */
export const AgentSettingsUpdate = object({
  page_save: Type.Literal(1),
  credentials: Type.Optional(
    object({
      claude: Type.Optional(ProviderChanges),
      codex: Type.Optional(ProviderChanges),
    }),
  ),
  expected_revision: CursorSequence,
  /**
   * Generated by the client for each save and kept for its resends: a resend of a save that
   * already applied is answered from its receipt instead of applying again.
   */
  save_id: Id,
  ...agentSettingsFields,
})
/**
 * A resend's answer when its save had already applied: the revision it produced, not the
 * settings, which later saves may have changed. The client reads the settings after it.
 */
export const AgentSettingsSaveReplay = object({
  save_id: Id,
  revision: Revision,
  replayed: Type.Literal(true),
})
export const AgentSettingsSaveResult = Type.Union([AgentSettings, AgentSettingsSaveReplay])
/** The Agents page's filter chips; each applies its rule to both its rows and its count. */
export const AGENT_SESSION_FILTERS = [
  'needs_attention',
  'working',
  'waiting',
  'queued',
  'done_today',
  'all',
] as const
export type AgentSessionFilter = (typeof AGENT_SESSION_FILTERS)[number]
export const AgentSessionFilterSchema = Type.Union(
  AGENT_SESSION_FILTERS.map((filter) => Type.Literal(filter)),
)
/** An opaque position in the list's order, issued by the list itself. */
export const AgentSessionCursor = Type.String({
  minLength: 1,
  maxLength: 200,
  pattern: '^[A-Za-z0-9_-]+$',
})
/**
 * Which sessions to list. The browser's local day bounds date Done today; without them the list
 * neither counts nor filters by it.
 */
export const AgentSessionQuery = object({
  before: Type.Optional(AgentSessionCursor),
  filter: Type.Optional(AgentSessionFilterSchema),
  batch_id: Type.Optional(Id),
  day_start: Type.Optional(IsoTime),
  day_end: Type.Optional(IsoTime),
  /** Opt in to bulk-resolved batch titles, subject labels and live-lot link eligibility. */
  include_display: Type.Optional(Type.Literal('true')),
})
const time = Type.String({ maxLength: 40 })
const sessionCount = Type.Integer({ minimum: 0 })
/** An attempt before the session's current one, as its row folds it. */
export const AgentSessionEarlierAttempt = object({
  attempt_id: Id,
  /** The lot whose session page shows it: its anchor lot, which the row's session also serves. */
  job_id: Id,
  number: Type.Integer({ minimum: 1 }),
  state: ProcessingState,
  session_state: Type.Union([SessionState, Type.Null()]),
  queued_at: time,
  /** Its latest transition into its current ended state; absent while live or unrecorded. */
  ended_at: Type.Optional(time),
  failure: Type.Optional(SessionFailureSummary),
  /** It still holds a slot or the processing lane, so it counts in `slots_in_use`. */
  occupies_slot: Type.Boolean(),
})
/**
 * The most earlier attempts one row carries besides those still holding a slot, which it always
 * carries; `earlier_attempt_count` counts them all.
 */
export const MAX_EARLIER_ATTEMPTS = 20
/** The most places an actor's sessions hold at once: eight slots and the processing lane. */
const MAX_HELD_PLACES = 9
export const AgentSessionList = object({
  /** One row per session (job), its current attempt first; ordered by that attempt's queue time. */
  sessions: Type.Array(
    object({
      attempt_id: Id,
      batch_id: Id,
      job_id: Id,
      /** Null only for the batch-level Examine lead session. */
      subject_id: Type.Union([Id, Type.Null()]),
      stage: ProcessingStageV2,
      state: ProcessingState,
      /** Whether this attempt is the job's current one; a switch to another profile can end it. */
      latest_on_job: Type.Boolean(),
      attempt_number: Type.Integer({ minimum: 1 }),
      /** Null for the deterministic synthetic session profile. */
      selection: Type.Union([AgentSelection, Type.Null()]),
      settings_revision: Type.Union([Revision, Type.Null()]),
      queued_at: time,
      started_at: Type.Union([time, Type.Null()]),
      finished_at: Type.Union([time, Type.Null()]),
      /** When the attempt entered its current state, from its latest transition. */
      state_since: time,
      native_session_id: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
      actual_model: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
      progress: Type.Union([
        Type.Literal('queued'),
        Type.Literal('starting'),
        Type.Literal('responding'),
        Type.Literal('settled'),
      ]),
      occupies_lane: Type.Boolean(),
      /** Session profiles only. */
      session_state: Type.Union([SessionState, Type.Null()]),
      failure: Type.Optional(SessionFailureSummary),
      /** How the session continues from the row's job. */
      continuation: Type.Optional(SessionContinuation),
      latest_status: Type.Union([SessionLatestStatus, Type.Null()]),
      /** Its batch's agents are paused: it starts no new work until resumed. */
      paused: Type.Optional(Type.Literal(true)),
      /** Its batch is archived. */
      archived: Type.Boolean(),
      runs_on: SessionHistoryAttempt.properties.runs_on,
      /** The web setting sealed in the attempt's input; null when its profile has no web access. */
      web: SessionHistoryAttempt.properties.web,
      start_fresh: StartFreshEligibility,
      /** Newest first: at most `MAX_EARLIER_ATTEMPTS`, then any older one still holding a slot. */
      earlier_attempts: Type.Array(AgentSessionEarlierAttempt, {
        maxItems: MAX_EARLIER_ATTEMPTS + MAX_HELD_PLACES,
      }),
      earlier_attempt_count: sessionCount,
      /** Opt-in display data (`include_display=true`): batch title for this row's group. */
      batch_title: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
      /** Opt-in display data: subject label, or null for batch-level/missing subjects. */
      subject_label: Type.Optional(
        Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
      ),
      /** Opt-in display data: true only when the subject is a live (non-retired) lot in the batch. */
      subject_live_lot: Type.Optional(Type.Boolean()),
      /** The lots a lot group's session serves, its anchor lot first; `subject_id` is the row's lot. */
      lots: SessionHistoryAttempt.properties.lots,
    }),
    { maxItems: 50 },
  ),
  filter: AgentSessionFilterSchema,
  /**
   * Sessions matching each chip in the list's scope; archived batches count only under All.
   * Done today is absent without the day bounds.
   */
  counts: object({
    needs_attention: sessionCount,
    working: sessionCount,
    waiting: sessionCount,
    queued: sessionCount,
    done_today: Type.Optional(sessionCount),
    all: sessionCount,
  }),
  /** Across every session in scope, whatever the filter and page. */
  totals: object({
    /** Attempts holding a slot, a stopped one still held until its worker is reaped included. */
    slots_in_use: sessionCount,
    queued: sessionCount,
    waiting: sessionCount,
  }),
  /** Every batch in scope with sessions, newest activity first, with how many match the filter. */
  batches: Type.Array(
    object({
      batch_id: Id,
      archived: Type.Boolean(),
      /** Whether the batch's agents are paused; absent from older servers. */
      paused: Type.Optional(Type.Boolean()),
      sessions: sessionCount,
      matching: sessionCount,
      /** The earliest retained start of any of its attempts; a resumed turn doesn't move it. */
      first_started_at: Type.Union([time, Type.Null()]),
      /** Opt-in display data (`include_display=true`): the batch's current title. */
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    }),
    { maxItems: 1000 },
  ),
  /** More batches are in scope than the summary holds. */
  batches_truncated: Type.Optional(Type.Literal(true)),
  /** Every paused batch of the account, whether or not its sessions are on this page. */
  paused_batch_ids: Type.Optional(Type.Array(Id, { maxItems: 1000 })),
  /** More batches are paused than the list holds; each session row still says its own. */
  paused_truncated: Type.Optional(Type.Literal(true)),
  next_before: Type.Union([AgentSessionCursor, Type.Null()]),
  /** False when the configured profile runs no agent sessions, so an empty list means nothing. */
  sessions_supported: Type.Boolean(),
})
/** A saved instruction sent to the batch's sessions; finished ones are woken to apply it. */
export const InstructionDelivery = object({
  sessions: Type.Integer({ minimum: 0, maximum: 100000 }),
  woken: Type.Integer({ minimum: 0, maximum: 100000 }),
})
/** Pauses or resumes agent sessions; pausing cancels nothing. */
export const AgentPauseUpdate = object({ paused: Type.Boolean() })
export const AgentPause = object({ batch_id: Id, paused: Type.Boolean() })
export const AgentPauseAll = object({
  paused: Type.Boolean(),
  /** The batches the change reached. */
  batch_ids: Type.Array(Id, { maxItems: 1000 }),
})
/**
 * Why a provider's sign-in status could not be read. None of them means signed out: the session
 * worker didn't answer, the agent VM isn't connected, the provider's credential service is missing
 * or older than the status read, it is busy with a sign-in change, it didn't answer in time, or
 * (Codex) its first check since starting or since a sign-in change hasn't finished yet.
 */
export const PROVIDER_STATUS_UNKNOWN_REASONS = [
  'not_configured',
  'worker_unavailable',
  'vm_unreachable',
  'service_unavailable',
  'guest_outdated',
  'busy',
  'timeout',
  'checking',
] as const
const providerStatusUnknown = {
  state: Type.Literal('unknown'),
  reason: Type.Union(PROVIDER_STATUS_UNKNOWN_REASONS.map((reason) => Type.Literal(reason))),
}
/** The provider's latest session, when it used the subscription and the provider refused sign-in. */
export const ProviderSignInFailure = object({
  attempt_id: Id,
  failure_id: Id,
  failed_at: Type.String({ maxLength: 40 }),
})
const lastSignInFailure = {
  last_sign_in_failure: Type.Union([ProviderSignInFailure, Type.Null()]),
}
/**
 * When the guest established a known state. Claude's is read on every request; Codex answers from
 * its last completed check, which may be up to a minute old, or older when a newer check failed.
 */
const checkedAt = { checked_at: Type.String({ maxLength: 40 }) }
export const ClaudeProviderStatus = Type.Union([
  object({
    state: Type.Literal('saved'),
    /** Null when the token was saved by a guest image that doesn't record the time. */
    saved_at: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
    ...checkedAt,
    ...lastSignInFailure,
  }),
  object({ state: Type.Literal('not_saved'), ...checkedAt, ...lastSignInFailure }),
  object({ ...providerStatusUnknown, ...lastSignInFailure }),
])
export const CodexProviderStatus = Type.Union([
  object({
    state: Type.Union([
      Type.Literal('signed_in'),
      Type.Literal('signing_in'),
      Type.Literal('signed_out'),
    ]),
    ...checkedAt,
    /** A newer check is running; read again for its result. Never set for Claude. */
    refreshing: Type.Boolean(),
    ...lastSignInFailure,
  }),
  object({ ...providerStatusUnknown, ...lastSignInFailure }),
])
/**
 * Each VM provider's sign-in status, read without the management key. Display only: it carries no
 * token, account, key or credential revision, so nothing can be saved with it.
 */
/**
 * Each provider's latest retained session sign-in failure in the scope, read from stored session
 * state only: it never asks a provider or the VM anything.
 */
export const ProviderSignInFailures = object({
  claude: Type.Union([ProviderSignInFailure, Type.Null()]),
  codex: Type.Union([ProviderSignInFailure, Type.Null()]),
})
const readinessReason = Type.Union([
  Type.Literal('off'),
  Type.Literal('missing'),
  Type.Literal('signed_out'),
  Type.Literal('refused'),
  Type.Literal('turn_refused'),
])
export const AgentReadiness = Type.Union([
  object({ state: Type.Literal('ready') }),
  object({
    state: Type.Literal('no_provider_can_run'),
    reasons: object({ claude: readinessReason, codex: readinessReason }),
  }),
  object({
    state: Type.Literal('default_cannot_run'),
    provider: AgentSelection.properties.provider,
    reason: readinessReason,
  }),
])
export type AgentReadinessDto = Static<typeof AgentReadiness>
export type ReadinessReason = Static<typeof readinessReason>

const keyStatus = object({
  state: Type.Union([
    Type.Literal('saved'),
    Type.Literal('not_saved'),
    Type.Literal('refused'),
    Type.Literal('unknown'),
  ]),
  version_id: Type.Union([HoldId, Type.Null()]),
  saved_at: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
  checked_at: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
})
export type KeyStatusDto = Static<typeof keyStatus>
const providerCredentials = object({
  subscription: Type.Optional(Type.Union([HoldId, Type.Null()])),
  api_key: keyStatus,
})
export const ProviderStatus = object({
  credentials: Type.Optional(
    object({
      /** The agent-settings revision these credentials are at least as new as. */
      settings_revision: CursorSequence,
      claude: providerCredentials,
      codex: providerCredentials,
    }),
  ),
  claude: ClaudeProviderStatus,
  codex: CodexProviderStatus,
  /** When the guest was read; the server reuses a read for a few seconds. */
  read_at: Type.String({ maxLength: 40 }),
})
/** `refresh=true` asks for a fresh Codex check; the answer still comes from the last one. */
export const ProviderStatusQuery = object({
  credentials: Type.Optional(Type.Literal('true')),
  refresh: Type.Optional(Type.Literal('true')),
})

/**
 * How long the API waits for the agent VM on a credential command. A Codex action makes up to four
 * provider calls of 20 s each in turn, plus 10 s for the rest; Claude changes a local store.
 */
export const CREDENTIAL_COMMAND_BUDGET_MS = { claude: 15_000, codex: 90_000 } as const
/** A credential command's connection stays open this long past the API's wait, nested outside it. */
export const CREDENTIAL_SOCKET_MARGIN_MS = 5_000
/** The browser gives up this long after the API's connection would. */
export const CREDENTIAL_CLIENT_MARGIN_MS = 5_000

/**
 * Whether a Claude subscription token is saved in the agent VM, and the store's revision, which a
 * save or remove must name. Never the token.
 */
export const ClaudeCredential = object({ saved: Type.Boolean(), revision: Id })
/** A subscription token's shape; API keys are refused. */
export const CLAUDE_TOKEN_PATTERN = '^sk-ant-oat01-[A-Za-z0-9_-]{10,2048}$'
/** A Claude Console API key's shape. */
export const CLAUDE_API_KEY_PATTERN = '^sk-ant-api03-[A-Za-z0-9_-]{10,2048}$'
/** An OpenAI API key's shape: any `sk-` key that is not Anthropic's. */
export const OPENAI_API_KEY_PATTERN = '^sk-(?!ant-)[A-Za-z0-9_-]{10,2048}$'
/** Saves or removes the token at `revision`. A changed revision writes nothing. */
export const ClaudeCredentialChange = Type.Union([
  object({
    idempotency_key: Id,
    action: Type.Literal('save'),
    revision: Id,
    token: Type.String({ pattern: CLAUDE_TOKEN_PATTERN }),
  }),
  object({ idempotency_key: Id, action: Type.Literal('remove'), revision: Id }),
])
/** The guest's acknowledgement: the revision the change made. */
export const ClaudeCredentialChangeResult = object({
  outcome: Type.Union([Type.Literal('saved'), Type.Literal('removed')]),
  revision: Id,
})
/** A ChatGPT device sign-in's id, as the guest's Codex reports it. */
const CodexLoginId = Type.String({ pattern: '^[a-fA-F0-9-]{36}$' })
const verificationUrl = Type.String({ pattern: '^https://', maxLength: 2048 })
const claude = Type.Literal('claude')
const codex = Type.Literal('codex')
const subscription = Type.Literal('subscription')
const apiKey = Type.Literal('api_key')
export const ProviderCheckParams = object({ provider: Type.Union([claude, codex]) })
export const ProviderCheck = object({
  authentication: Type.Union([subscription, apiKey]),
  version_id: HoldId,
})
export const ProviderCheckResult = object({
  provider: Type.Union([claude, codex]),
  ...ProviderCheck.properties,
  result: Type.Union([
    Type.Literal('accepted'),
    Type.Literal('refused'),
    Type.Literal('missing'),
    Type.Literal('checking'),
    Type.Literal('unavailable'),
  ]),
})
export type ProviderCheckDto = Static<typeof ProviderCheck>
export type ProviderCheckResultDto = Static<typeof ProviderCheckResult>
export const CredentialCheck = Type.Union([
  object({
    idempotency_key: Id,
    provider: claude,
    authentication: subscription,
    token: Type.String({ pattern: CLAUDE_TOKEN_PATTERN }),
  }),
  object({
    idempotency_key: Id,
    provider: claude,
    authentication: apiKey,
    key: Type.String({ pattern: CLAUDE_API_KEY_PATTERN }),
  }),
  object({
    idempotency_key: Id,
    provider: codex,
    authentication: apiKey,
    key: Type.String({ pattern: OPENAI_API_KEY_PATTERN }),
  }),
])
export const CredentialHold = object({
  hold_id: HoldId,
  provider: Type.Union([claude, codex]),
  authentication: Type.Union([apiKey, subscription]),
  checked_at: IsoTime,
  expires_at: IsoTime,
  checked: Type.Union([Type.Literal('provider'), Type.Literal('shape_only')]),
  model_count: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
})
export const CredentialHolds = object({ holds: Type.Array(CredentialHold, { maxItems: 16 }) })
export const CredentialRelease = object({ idempotency_key: Id, hold_id: HoldId })
export const CredentialReleased = object({ hold_id: HoldId, released: Type.Literal(true) })
export type CredentialCheckDto = Static<typeof CredentialCheck>
export type CredentialHoldDto = Static<typeof CredentialHold>
export type CredentialReleaseDto = Static<typeof CredentialRelease>
export type CredentialReleasedDto = Static<typeof CredentialReleased>
/** Starts, cancels or ends a ChatGPT sign-in. Each click has its own key. */
export const CodexHoldCommand = Type.Union([
  object({ action: Type.Literal('start'), idempotency_key: Id }),
  object({ action: Type.Literal('cancel'), idempotency_key: Id, login_id: CodexLoginId }),
])
export const CodexHoldPoll = object({ idempotency_key: Id, login_id: CodexLoginId })
export const CodexHoldStatus = Type.Union([
  object({ state: Type.Literal('held'), hold: CredentialHold }),
  object({
    state: Type.Literal('pending'),
    login_id: CodexLoginId,
    verification_url: verificationUrl,
    user_code: Type.String({ minLength: 1, maxLength: 64 }),
  }),
  object({ state: Type.Union([Type.Literal('disconnected'), Type.Literal('denied')]) }),
])
export type CodexHoldCommandDto = Static<typeof CodexHoldCommand>
export type CodexHoldPollDto = Static<typeof CodexHoldPoll>
export type CodexHoldStatusDto = Static<typeof CodexHoldStatus>
export const CodexSignInCommand = Type.Union([
  object({ idempotency_key: Id, action: Type.Literal('start') }),
  object({ idempotency_key: Id, action: Type.Literal('cancel'), login_id: CodexLoginId }),
  object({ idempotency_key: Id, action: Type.Literal('disconnect') }),
])
/**
 * The guest's acknowledgement. A started sign-in carries no user code: the dialog reads it from
 * the status poll, so a retained answer never holds one.
 */
export const CodexSignInCommandResult = Type.Union([
  object({
    state: Type.Literal('pending'),
    login_id: CodexLoginId,
    verification_url: verificationUrl,
  }),
  object({ state: Type.Literal('disconnected'), login_id: Type.Optional(CodexLoginId) }),
])
/**
 * One status poll of the sign-in dialog. It can complete an approved sign-in or end an expired
 * one, so it is a command with its own key, sent once; the next poll uses a new key.
 */
export const CodexSignInPoll = object({
  idempotency_key: Id,
  login_id: Type.Optional(CodexLoginId),
})
export const CodexSignInStatus = Type.Union([
  object({
    state: Type.Literal('pending'),
    login_id: CodexLoginId,
    verification_url: verificationUrl,
    user_code: Type.String({ minLength: 1, maxLength: 64 }),
  }),
  object({
    state: Type.Union([
      Type.Literal('connected'),
      Type.Literal('disconnected'),
      Type.Literal('denied'),
    ]),
  }),
])
export const NativeAgentResult = object({
  proposal: Type.Union([ProcessingProposalV2, Type.Null()]),
  question: Type.Union([ProcessingQuestionSpec, Type.Null()]),
})
export type NativeAgentResultDto = Static<typeof NativeAgentResult>
export const agentSchemas = {
  NativeAgentResult,
  AgentEffort,
  AgentSelection,
  AgentSettings,
  AgentSettingsUpdate,
  AgentSettingsSaveReplay,
  AgentSettingsSaveResult,
  AgentProviderSettings,
  AgentStageSelection,
  AgentSessionList,
  AgentSessionQuery,
  AgentSessionCursor,
  AgentPauseUpdate,
  AgentPause,
  AgentPauseAll,
  InstructionDelivery,
  AgentReadiness,
  ProviderStatus,
  ProviderStatusQuery,
  ProviderSignInFailures,
  ProviderCheckParams,
  ProviderCheck,
  ProviderCheckResult,
  CredentialCheck,
  CredentialHold,
  CredentialHolds,
  CredentialRelease,
  CredentialReleased,
  ClaudeCredential,
  ClaudeCredentialChange,
  ClaudeCredentialChangeResult,
  CodexHoldCommand,
  CodexHoldPoll,
  CodexHoldStatus,
  CodexSignInCommand,
  CodexSignInCommandResult,
  CodexSignInPoll,
  CodexSignInStatus,
}
export type InstructionDeliveryDto = Static<typeof InstructionDelivery>
export type AgentPauseUpdateDto = Static<typeof AgentPauseUpdate>
export type AgentPauseDto = Static<typeof AgentPause>
export type AgentPauseAllDto = Static<typeof AgentPauseAll>
export type AgentSettingsDto = Static<typeof AgentSettings>
export type AgentSettingsUpdateDto = Static<typeof AgentSettingsUpdate>
export type AgentSettingsSaveReplayDto = Static<typeof AgentSettingsSaveReplay>
export type AgentSettingsSaveResultDto = Static<typeof AgentSettingsSaveResult>
export type AgentProviderSettingsDto = Static<typeof AgentProviderSettings>
export type AgentStageSelectionDto = Static<typeof AgentStageSelection>
export type AgentStageInstructionsDto = Static<typeof AgentStageInstructions>
export type LotsPerSessionDto = Static<typeof LotsPerSession>
export type AgentSessionListDto = Static<typeof AgentSessionList>
export type AgentSessionQueryDto = Static<typeof AgentSessionQuery>
export type AgentSessionDto = AgentSessionListDto['sessions'][number]
export type AgentSessionEarlierAttemptDto = Static<typeof AgentSessionEarlierAttempt>
export type ProviderStatusUnknownReason = (typeof PROVIDER_STATUS_UNKNOWN_REASONS)[number]
export type ProviderSignInFailureDto = Static<typeof ProviderSignInFailure>
export type ClaudeProviderStatusDto = Static<typeof ClaudeProviderStatus>
export type CodexProviderStatusDto = Static<typeof CodexProviderStatus>
export type ProviderStatusDto = Static<typeof ProviderStatus>
export type ProviderSignInFailuresDto = Static<typeof ProviderSignInFailures>
export type ProviderStatusQueryDto = Static<typeof ProviderStatusQuery>
export type ClaudeCredentialDto = Static<typeof ClaudeCredential>
export type ClaudeCredentialChangeDto = Static<typeof ClaudeCredentialChange>
export type ClaudeCredentialChangeResultDto = Static<typeof ClaudeCredentialChangeResult>
export type CodexSignInCommandDto = Static<typeof CodexSignInCommand>
export type CodexSignInCommandResultDto = Static<typeof CodexSignInCommandResult>
export type CodexSignInPollDto = Static<typeof CodexSignInPoll>
export type CodexSignInStatusDto = Static<typeof CodexSignInStatus>
