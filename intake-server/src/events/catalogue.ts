/** Log levels, lowest first. */
export const LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type Level = (typeof LEVELS)[number]

/** What a declared field may hold; `error` values pass through `errorRecord`. */
export type FieldKind = 'string' | 'number' | 'boolean' | 'error'

export interface EventSpec {
  level: Level
  /** Lifecycle events are written whatever the configured minimum level. */
  always?: boolean
  fields: Readonly<Record<string, FieldKind>>
}

/** Fields a child logger may bind to every record it writes. */
export const BINDINGS = ['request_id', 'batch_id', 'lot_id', 'session_id', 'job_id'] as const
export type Binding = (typeof BINDINGS)[number]

const requestFields = {
  request_id: 'string',
  method: 'string',
  route: 'string',
  duration_ms: 'number',
} as const

const frameworkFields = { message: 'string', error: 'error', request_id: 'string' } as const

/** The `/3` work an actor still retains, and the setting that drains it. */
const drainFields = {
  running: 'number',
  queued: 'number',
  held_slots: 'number',
  held_lanes: 'number',
  setting: 'string',
} as const

/** A VM turn's or guest's wait, at a monotonic `at_ms`, paired by `sample_id` or `launch_id`. */
const timingFields = {
  at_ms: 'number',
  sample_id: 'string',
  launch_id: 'string',
  route: 'string',
  peer: 'string',
  asked_by: 'string',
  started_by: 'string',
  was_idle: 'boolean',
} as const

/**
 * Every event written through the event log, with its level and fields. The runtime allowlist is
 * authoritative: the writer drops any undeclared defined field and counts it. TypeScript's
 * excess-property check only catches an extra field written in an object literal for an event
 * that declares fields.
 */
export const CATALOGUE = {
  framework_debug: { level: 'debug', fields: frameworkFields },
  framework_info: { level: 'info', fields: frameworkFields },
  framework_warn: { level: 'warn', fields: frameworkFields },
  framework_error: { level: 'error', fields: frameworkFields },

  request_completed: {
    level: 'info',
    fields: { ...requestFields, status: 'number', upgrade_refused: 'boolean' },
  },
  request_aborted: { level: 'info', fields: requestFields },
  tool_request_completed: {
    level: 'info',
    fields: { ...requestFields, status: 'number', upgrade_refused: 'boolean' },
  },
  tool_request_aborted: { level: 'info', fields: requestFields },
  request_failed: { level: 'error', fields: { ...requestFields, error: 'error' } },

  web_draining: { level: 'info', always: true, fields: {} },
  web_drain_timed_out: { level: 'error', always: true, fields: { deadline_ms: 'number' } },
  development_decoder_stopped: { level: 'error', always: true, fields: { error: 'error' } },
  media_database_close_failed: { level: 'warn', fields: { error: 'error' } },
  media_decode_interrupted: { level: 'warn', fields: { command_id: 'string', error: 'error' } },
  rendition_backfill_interrupted: {
    level: 'warn',
    fields: { batch_id: 'string', preview_id: 'string', error: 'error' },
  },
  rendition_backfill_recovered: {
    level: 'info',
    fields: { batch_id: 'string', preview_id: 'string' },
  },
  rendition_backfill_skipped: {
    level: 'warn',
    fields: { batch_id: 'string', preview_id: 'string', error: 'error' },
  },
  rendition_backfill_failed: { level: 'warn', fields: { error: 'error' } },
  rendition_backfill_resumed: { level: 'info', fields: {} },
  rendition_backfill_admission_failed: { level: 'warn', fields: { error: 'error' } },
  rendition_backfill_admission_recovered: { level: 'info', fields: {} },
  figure_render_attempt_failed: {
    level: 'warn',
    fields: { batch_id: 'string', render_id: 'string', error: 'error' },
  },
  figure_render_recovered: {
    level: 'info',
    fields: { batch_id: 'string', render_id: 'string' },
  },
  decoder_decode_failed: { level: 'warn', fields: { error: 'error' } },
  decoder_request_escaped: { level: 'error', fields: { error: 'error' } },
  renditions_backfilled: { level: 'info', fields: {} },
  renditions_skipped_mismatch: { level: 'info', fields: {} },
  figure_render: { level: 'info', fields: { outcome: 'string' } },
  apply_run_failed: { level: 'error', always: true, fields: { run_id: 'string', error: 'error' } },
  process_stopped: { level: 'error', always: true, fields: { error: 'error' } },
  web_startup_refused: { level: 'error', always: true, fields: { code: 'string', error: 'error' } },
  target_health: { level: 'info', fields: { outcome: 'string', elapsedMs: 'number' } },
  target_health_scope_failed: { level: 'warn', fields: { error: 'error' } },
  target_health_scope_recovered: { level: 'info', fields: {} },
  credential_store_failed: { level: 'warn', fields: { refusal_code: 'string', error: 'error' } },
  catalogue_read_failed: { level: 'warn', fields: { refusal_code: 'string', error: 'error' } },
  inventory_read_failed: { level: 'warn', fields: { refusal_code: 'string', error: 'error' } },
  prepare_target_read_failed: { level: 'warn', fields: { issue_code: 'string', error: 'error' } },
  credential_probe_failed: { level: 'warn', fields: { refusal_code: 'string', error: 'error' } },
  live_socket_closed: { level: 'warn', fields: { reason: 'string', error: 'error' } },
  operator_review_delivery_failed: { level: 'warn', fields: { error: 'error' } },

  match_scan_failed: { level: 'warn', fields: { error: 'error' } },
  match_scan_recovered: { level: 'info', fields: {} },
  match_settle_failed: {
    level: 'warn',
    fields: { lot_id: 'string', generation: 'string', error: 'error' },
  },
  match_settle_recovered: { level: 'info', fields: { settled: 'number', superseded: 'number' } },
  match_listen_failed: { level: 'warn', fields: { error: 'error' } },
  match_listen_recovered: { level: 'info', fields: {} },

  lot_claim_retrying: { level: 'warn', fields: { error: 'error' } },
  lot_claim_recovered: { level: 'info', fields: { batch_id: 'string', stage: 'string' } },
  failed_group_retrying: { level: 'warn', fields: { error: 'error' } },
  failed_group_recovered: {
    level: 'info',
    fields: { batch_id: 'string', attempt_id: 'string' },
  },
  examine_trigger_retrying: { level: 'warn', fields: { batch_id: 'string', error: 'error' } },
  examine_trigger_recovered: { level: 'info', fields: { batch_id: 'string' } },
  examine_trigger_skipped: { level: 'warn', fields: { batch_id: 'string', error: 'error' } },
  identity_work_retrying: { level: 'warn', fields: { error: 'error' } },
  identity_work_recovered: { level: 'info', fields: { proposal_id: 'string' } },
  raw_output_parameter_logging_unset: {
    level: 'warn',
    fields: { database_role: 'string', error: 'error' },
  },

  session_agent_stopped: {
    level: 'error',
    always: true,
    fields: { code: 'string', error: 'error' },
  },
  guest_turn_refused: { level: 'error', always: true, fields: { error: 'error' } },
  native_agent_stopped: {
    level: 'error',
    always: true,
    fields: { code: 'string', error: 'error' },
  },
  tool_request_failed: { level: 'error', fields: { ...requestFields, error: 'error' } },
  session_tool_failed: { level: 'warn', fields: { tool: 'string', error: 'error' } },
  settlement_fence_refused: { level: 'warn', fields: { attempt_id: 'string', error: 'error' } },
  session_reap_pending: {
    level: 'warn',
    fields: { attempt_id: 'string', correlation_id: 'string', error: 'error' },
  },
  session_diagnostic_unavailable: {
    level: 'warn',
    fields: { correlation_id: 'string', error: 'error' },
  },
  held_capacity_released: {
    level: 'info',
    fields: { holds: 'string', attempt_id: 'string', reason: 'string' },
  },
  agent_reap_unconfirmed: {
    level: 'warn',
    fields: { holds: 'string', attempt_id: 'string', reason: 'string' },
  },
  agent_reap_recheck_retrying: { level: 'warn', fields: { error: 'error' } },
  agent_reap_recheck_recovered: { level: 'info', fields: {} },
  instruction_relay_retrying: { level: 'warn', fields: { error: 'error' } },
  instruction_relay_recovered: { level: 'info', fields: {} },
  credential_cleanup_failed: { level: 'warn', fields: {} },
  model_catalog_pass_retrying: { level: 'warn', fields: { error: 'error' } },
  model_catalog_pass_recovered: { level: 'info', fields: {} },
  model_catalog_read_retrying: {
    level: 'warn',
    fields: { provider: 'string', authentication: 'string', error: 'error' },
  },
  model_catalog_read_recovered: {
    level: 'info',
    fields: { provider: 'string', authentication: 'string' },
  },
  vm_agent_drain_pass_retrying: { level: 'warn', fields: { error: 'error' } },
  vm_agent_drain_pass_recovered: { level: 'info', fields: {} },
  vm_agent_drain_waiting: { level: 'info', always: true, fields: drainFields },
  vm_agent_drain_complete: { level: 'info', always: true, fields: drainFields },

  vm_guest_go: { level: 'info', fields: timingFields },
  vm_guest_greeted: { level: 'info', fields: timingFields },
  vm_turn_acquiring: { level: 'info', fields: timingFields },
  vm_turn_admitted: { level: 'info', fields: timingFields },
  vm_lane_outdated: { level: 'warn', fields: { route: 'string', seen: 'string' } },
  vm_turn_capacity: { level: 'info', fields: { memory_mib: 'number', turns: 'number' } },
  vm_view_release_failed: { level: 'warn', fields: { attempt_id: 'string', error: 'error' } },
  turn_end_field_dropped: {
    level: 'warn',
    fields: { hop: 'string', field: 'string', reason: 'string' },
  },

  raw_output_disabled: { level: 'info', fields: { sqlstate: 'string' } },
  raw_output_store_refused: { level: 'warn', fields: { sqlstate: 'string' } },
  raw_output_parameter_logging: { level: 'warn', fields: { sqlstate: 'string' } },
  raw_output_storage_full: { level: 'warn', fields: { sqlstate: 'string' } },
  raw_output_store_failed: { level: 'warn', fields: { sqlstate: 'string' } },
  raw_output_logging_unsafe: { level: 'warn', fields: { sqlstate: 'string' } },
  raw_output_sweep_failed: { level: 'warn', fields: { sqlstate: 'string' } },
  raw_output_connection_unavailable: {
    level: 'warn',
    fields: { sqlstate: 'string', error: 'error' },
  },
  raw_output_queue_full: { level: 'warn', fields: { dropped: 'number' } },
  raw_output_dropped: { level: 'warn', fields: { hop: 'string', reason: 'string' } },
  raw_output_events_dropped: { level: 'warn', fields: { dropped: 'number' } },

  model_catalog_unavailable: { level: 'warn', fields: { error: 'error' } },
  provider_status_read_retrying: { level: 'warn', fields: { error: 'error' } },
  provider_status_read_recovered: { level: 'info', fields: {} },
  guest_catalog_read_retrying: { level: 'warn', fields: { error: 'error' } },
  guest_catalog_read_recovered: { level: 'info', fields: {} },
  claude_token_check_unavailable: { level: 'warn', fields: { error: 'error' } },
  codex_account_check_retrying: { level: 'warn', fields: { error: 'error' } },
  codex_account_check_recovered: { level: 'info', fields: {} },
  provider_status_unavailable: { level: 'warn', fields: { error: 'error' } },
  credential_commands_unavailable: { level: 'warn', fields: { error: 'error' } },
  claude_replaced_removal_unfinished: { level: 'warn', fields: { error: 'error' } },
  codex_replaced_removal_unfinished: { level: 'warn', fields: { error: 'error' } },
  credential_removal_in_use: { level: 'warn', fields: {} },
  credential_removal_given_up: { level: 'warn', fields: {} },
  codex_logout_failed: { level: 'warn', fields: { error: 'error' } },
  credential_removal_retrying: { level: 'warn', fields: { error: 'error' } },
  credential_removal_recovered: { level: 'info', fields: {} },
} as const satisfies Record<string, EventSpec>

export type EventCode = keyof typeof CATALOGUE

type ValueOf<K extends FieldKind> = K extends 'string'
  ? string | null
  : K extends 'number'
    ? number | null
    : K extends 'boolean'
      ? boolean
      : unknown

/** The fields an event may carry, each optional and typed by its declared kind. */
export type FieldsOf<E extends EventCode> = {
  -readonly [
    F in keyof (typeof CATALOGUE)[E]['fields']
  ]?: (typeof CATALOGUE)[E]['fields'][F] extends FieldKind
    ? ValueOf<(typeof CATALOGUE)[E]['fields'][F]>
    : never
}

export function eventSpec(event: EventCode): EventSpec {
  return CATALOGUE[event]
}
