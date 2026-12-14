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
