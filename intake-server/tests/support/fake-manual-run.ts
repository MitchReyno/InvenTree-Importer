import type { ManualPreviewDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import { encodeExecutablePlan, type ExecutablePlan } from '#/execution/media-plan.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { evidencePreview } from '#/review/media/media-preview.ts'
import { recordFileCountsPreview, supportedEffectsPreview } from '#/review/effects-preview.ts'
import { fakeExecutor, ORIGIN, RUN, STOCK_PLAN, type FakeExecutor } from './fake-executor.ts'
import type { Row, Tables } from './fake-tables.ts'

export const BATCH = testId('7', 1)
export const STREAM = testId('7', 2)
const PREPARE = testId('7', 3)
/** The Part every line is stock of. */
export const PART = testId('8', 1)
const AT = '2026-01-01T00:00:00.000Z'

/** The review of line `n`. */
const review = (n: number) => testId('7', 10 + n)

/** What the operator was shown of `plan`, as `prepareSelection` retains it. */
export function previewOf(plan: ExecutablePlan, reviewBytes: Buffer): ManualPreviewDto {
  return {
    id: RUN.preparationId,
    batch_id: BATCH,
    selected_lot_ids: plan.operations.map((line) => line.operationKey),
    remaining_lot_ids: [],
    plan_sha256: encodeExecutablePlan(plan).digest.toString('hex'),
    review_fingerprint: sha256(reviewBytes).toString('hex'),
    target_revision: '1',
    capability: plan.capability,
    effects: plan.operations.map((line, index) => ({
      lot_id: line.operationKey,
      lot_label: `Lot ${index + 1}`,
      contribution_key: line.contributionKey,
      quantity: line.quantity,
      part_id: line.part,
      part_label: 'Resistor',
      location_id: line.location,
      location_label: 'Shelf',
      barcode: line.barcode,
    })),
    ...(isEffectsPlan(plan)
      ? {
          supported_effects: supportedEffectsPreview(plan),
          part_attachments: [],
          attachments: [],
          evidence: plan.evidence.map(evidencePreview),
          media_inputs_sha256: plan.mediaInputsDigest,
          ...(plan.recordFiles ? { record_file_counts: recordFileCountsPreview(plan) } : {}),
        }
      : {}),
  } as ManualPreviewDto
}

/** The manual rows a stock plan's preparation, review and approval leave. */
function manualRows(plan: ExecutablePlan): Tables {
  const { bytes: planBytes, digest: planDigest } = encodeExecutablePlan(plan)
  // Each lot and their shared Part is reviewed, and the preparation is of all of them.
  const subjects = [...plan.operations.map((line) => line.operationKey), PART]
  const reviews = subjects.map((subjectId, index) => {
    // A review as `model.ts` writes it. Of its facts, only a location draft's presence is read back.
    const facts = Buffer.from(
      canonical({
        version: 'manual-subject-review/3',
        facts: { subjectId },
        dispositions: [],
        predecessorLotIds: [],
      }),
    )
    return { subjectId, reviewId: review(index + 1), facts, digest: sha256(facts) }
  })
  const reviewBytes = Buffer.from(
    canonical(
      reviews.map(({ subjectId, reviewId, digest }) => ({
        subjectId,
        reviewId,
        digest: digest.toString('hex'),
      })),
    ),
  )
  const preview = previewOf(plan, reviewBytes)
  const response = Buffer.from(canonical({ status: 'prepared', preparation: preview }))
  const dependency = Buffer.from(canonical({ selected: preview.selected_lot_ids }))
  const bound = {
    batch_id: BATCH,
    actor_id: RUN.actorId,
    review_bytes: reviewBytes,
    review_digest: sha256(reviewBytes),
    dependency_bytes: dependency,
    dependency_digest: sha256(dependency),
    created_at: AT,
  }
  // Each distinct Part and location was read again while preparing (`observePreparation`).
  const reads = new Map<string, { model: string; pk: string; outcome: string; label: string }>()
  for (const line of plan.operations) {
    reads.set(`part:${line.part}`, {
      model: 'part',
      pk: line.part!,
      outcome: 'found',
      label: 'Resistor',
    })
    reads.set(`location:${line.location}`, {
      model: 'location',
      pk: line.location!,
      outcome: 'found',
      label: 'Shelf',
    })
  }
  const receipts = [...reads.values()].map((read, index) => {
    const receipt = Buffer.from(canonical(read))
    return { id: testId('7', 30 + index), read, receipt }
  })
  return {
    manual_prepare_command: [
      {
        ...bound,
        id: PREPARE,
        deployment_id: plan.deploymentId,
        target_id: plan.targetId,
        context_id: plan.contextId,
      },
    ],
    manual_prepare_outcome: [
      { command_id: PREPARE, response_bytes: response, response_digest: sha256(response) },
    ],
    // Empty for a round with no purchase order.
    manual_order_reading: [],
    manual_preparation: [
      {
        ...bound,
        id: RUN.preparationId,
        prepare_command_id: PREPARE,
        target_revision: '1',
        plan_bytes: planBytes,
        plan_digest: planDigest,
        preview_bytes: Buffer.from(canonical(preview)),
        match_validation_digest: null,
      },
    ],
    manual_review: reviews.map(({ subjectId, reviewId, facts, digest }) => ({
      id: reviewId,
      batch_id: BATCH,
      subject_id: subjectId,
      actor_id: RUN.actorId,
      dependency_bytes: facts,
      dependency_digest: digest,
      created_at: AT,
    })),
    manual_preparation_review: reviews.map(({ subjectId, reviewId }) => ({
      batch_id: BATCH,
      preparation_id: RUN.preparationId,
      subject_id: subjectId,
      review_id: reviewId,
    })),
    manual_preparation_lot: plan.operations.map((line, index) => ({
      batch_id: BATCH,
      preparation_id: RUN.preparationId,
      lot_id: line.operationKey,
      review_id: reviews[index]!.reviewId,
      source_id: plan.sourceId,
      contribution_key: line.contributionKey,
    })),
    manual_read_intent: receipts.map(({ id, read }) => ({
      id,
      batch_id: BATCH,
      prepare_command_id: PREPARE,
      model: read.model,
      pk: read.pk,
    })),
    manual_read_result: receipts.map(({ id, receipt }) => ({
      intent_id: id,
      outcome: 'found',
      receipt_bytes: receipt,
      receipt_digest: sha256(receipt),
    })),
    manual_approval: [
      {
        id: RUN.approvalId,
        batch_id: BATCH,
        preparation_id: RUN.preparationId,
        actor_id: RUN.actorId,
        round_number: '1',
        created_at: AT,
      },
    ],
    manual_run: [
      {
        id: RUN.runId,
        batch_id: BATCH,
        approval_id: RUN.approvalId,
        actor_id: RUN.actorId,
        stream_id: STREAM,
        revision: '1',
      },
    ],
  }
}

/** The batch's other tables, empty: this batch was filled in by hand and never restructured. */
const EMPTY = [
  'capture_selection',
  'capture_observation',
  'capture_note',
  'capture_context',
  'capture_settings_intent',
  'capture_setting_note',
  'capture_reference_draft',
  'capture_reference_draft_identity',
  'capture_catalogue_draft',
  'capture_catalogue_draft_identity',
  'capture_group_location',
  'capture_lot_lineage',
  'capture_lot_retirement',
  'capture_issue_disposition',
  'capture_instruction',
  'capture_revision',
  'capture_edit_publication',
]

/** What the database gives a new lot (`capture_lot`'s defaults). */
const LOT: Row = {
  kind: 'lot',
  origin: 'operator',
  agent_session_id: null,
  operator_edited: false,
  reexamine: false,
  excluded_reason: null,
  excluded_at: null,
  formed_at: new Date('2026-01-01T00:00:00.000Z'),
  estimated_quantity: null,
  quantity_basis: null,
  observation_set_version: '0',
  changed_revision: '1',
}

/** What the database gives a new observation (`capture_evidence_observation`'s defaults). */
const OBSERVATION: Row = {
  page: 1,
  visible_count: null,
  same_item_as: null,
  status: 'active',
  supersedes_observation_id: null,
  agent_session_id: null,
  operator_edited: false,
}

/** The batch's lots, one for each line of `plan`, and the Part they share. */
function subjectRows(plan: ExecutablePlan): Tables {
  const subject = (id: string, kind: string, label: string): Row => ({
    batch_id: BATCH,
    id,
    kind,
    label,
    revision: '1',
    agent_session_id: null,
  })
  return {
    capture_subject: [
      subject(PART, 'part', 'Resistor'),
      ...plan.operations.map((line, index) =>
        subject(line.operationKey, 'lot', `Lot ${index + 1}`),
      ),
    ],
    capture_part: [{ batch_id: BATCH, id: PART, kind: 'part' }],
    capture_lot: plan.operations.map((line) => ({
      ...LOT,
      batch_id: BATCH,
      id: line.operationKey,
      source_id: plan.sourceId,
      contribution_key: line.contributionKey,
      part_subject_id: PART,
    })),
  }
}

/** The dispatch a start leaves (`insertStartDispatch`), or a later one, of a recovery. */
export function dispatchRow({
  state = 'queued',
  safeCode = null,
  sequence = 1,
  recoveryIds = sequence > 1 ? [testId('9', 90 + sequence)] : [],
  commandId = sequence > 1 ? testId('7', 70 + sequence) : RUN.commandId,
}: {
  state?: string
  safeCode?: string | null
  sequence?: number
  recoveryIds?: string[]
  commandId?: string
} = {}): Row {
  const recovery = Buffer.from(canonical(recoveryIds))
  return {
    id: testId('7', 50 + sequence),
    sequence: String(sequence),
    run_id: RUN.runId,
    actor_id: RUN.actorId,
    command_id: commandId,
    recovery_bytes: recovery,
    recovery_digest: sha256(recovery),
    state,
    safe_code: safeCode,
    created_at: AT,
  }
}

const ABSENT = '(processing|media|capture_fill|capture_company_part|manual_match|manual_list)'
const WITHOUT_PHOTOS =
  '(processing|media|capture_evidence|capture_lot_evidence|capture_fill|capture_company_part|manual_match|manual_list)'
/** Any table under these prefixes, but for the Processing ones a test gives rows. */
function absent(prefixes: string, given: Tables) {
  const kept = Object.keys(given).filter((name) => name.startsWith('processing_'))
  const but = kept.length ? `(?!(${kept.join('|')})\\b)` : ''
  return new RegExp(`\\b${but}${prefixes}_\\w+`)
}

/**
 * The tables whose rows raise their run's revision, by the triggers of migrations 0004, 0005, 0010,
 * 0053, 0065 and the record files'; a result names its run through its intent, in the table given.
 */
const PROJECTED: Record<string, string | null> = {
  executor_intent: null,
  executor_result: 'executor_intent',
  executor_effect: null,
  executor_cancel: null,
  executor_recovery: null,
  manual_dispatch: null,
  executor_attachment_intent: null,
  executor_attachment_result: 'executor_attachment_intent',
  executor_attachment_effect: null,
  executor_attachment_recovery: null,
  executor_attachment_verification: null,
  executor_supported_intent: null,
  executor_supported_result: 'executor_supported_intent',
  executor_supported_effect: null,
  executor_supported_assessment: null,
  executor_supported_recovery: null,
  executor_supported_conflict: null,
  executor_run_retirement: null,
  executor_record_file_request: null,
}

/**
 * One approved manual run of a stock plan: its batch, preparation, reviews, target reads and the
 * executor's own rows. What its lots chose is `fakeManualBatch`'s.
 * Rows given here, or added to `tables` by a test, leave its revision as it is; what the code
 * writes raises it.
 */
export function fakeManualRun({
  plan = STOCK_PLAN,
  dispatches = [],
  tables = {},
  routes = [],
  ...state
}: FakeExecutor & { dispatches?: Row[] } = {}) {
  const photos = 'capture_evidence_observation' in tables
  const written = (table: string, row: Row) => {
    const intents = PROJECTED[table]
    if (intents === undefined) {
      return
    }
    const { tables: now } = db
    const intent = intents && now[intents]!.find((found) => found.id === row.intent_id)
    const run = now.manual_run!.find((found) => found.id === (intent ? intent.run_id : row.run_id))
    const stream = run && now.ui_stream!.find((found) => found.id === run.stream_id)
    if (run && stream) {
      run.revision = String(Number(run.revision) + 1)
      stream.head = String(Number(stream.head) + 1)
      now.ui_event!.push({
        stream_id: stream.id,
        sequence: stream.head,
        kind: 'manual_run_changed',
        public_bytes: Buffer.from(JSON.stringify({ run_id: run.id, revision: run.revision })),
      })
    }
  }
  const db = fakeExecutor({
    ...state,
    plan,
    tables: {
      ...Object.fromEntries(EMPTY.map((name) => [name, [] as Row[]])),
      ...subjectRows(plan),
      ...manualRows(plan),
      capture_batch: [
        {
          id: BATCH,
          source_id: plan.sourceId,
          actor_id: RUN.actorId,
          target_id: plan.targetId,
          target_context_id: plan.contextId,
          title: 'Bench',
          revision: '1',
          archived: false,
          stream_id: STREAM,
          updated_at: AT,
          creation_notices: null,
        },
      ],
      capture_source: [
        {
          id: plan.sourceId,
          namespace_key: `native_batch:${plan.sourceId}`,
          created_by: RUN.actorId,
        },
      ],
      manual_dispatch: dispatches,
      manual_preparation_media: [],
      manual_transfer_read_intent: [],
      manual_transfer_read_result: [],
      ui_stream: [{ id: STREAM, head: '0' }],
      ui_event: [],
      idempotency_record: [],
      ...tables,
    },
    keys: {
      idempotency_record: ['actor_id', 'action', 'resource_key', 'key'],
      ui_event: ['stream_id', 'sequence'],
      capture_revision: ['batch_id', 'revision'],
      capture_reference_draft_identity: ['batch_id', 'draft_id'],
      capture_catalogue_draft_identity: ['batch_id', 'draft_id'],
      capture_lot_lineage: ['predecessor_lot_id', 'successor_lot_id'],
      capture_lot_retirement: ['lot_id'],
      capture_lot_evidence_observation: ['lot_id', 'evidence_observation_id'],
      manual_prepare_outcome: ['command_id'],
      manual_read_result: ['intent_id'],
      manual_preparation_media: ['batch_id', 'preparation_id', 'subject_id'],
      manual_preparation_review: ['preparation_id', 'subject_id'],
      manual_preparation_lot: ['preparation_id', 'lot_id'],
    },
    written,
    defaults: (table, count) => ({
      ...(table === 'capture_batch'
        ? { revision: '1', archived: false, updated_at: new Date(AT), creation_notices: null }
        : {}),
      ...(table === 'ui_stream' ? { head: '0' } : {}),
      ...(table === 'capture_part' ? { kind: 'part' } : {}),
      ...(table === 'capture_evidence_observation' ? OBSERVATION : {}),
      ...(table === 'manual_dispatch'
        ? { sequence: String(100 + count), state: 'queued', safe_code: null }
        : {}),
      ...(table === 'manual_run' || table === 'capture_subject' ? { revision: '1' } : {}),
      ...(table === 'capture_lot' ? LOT : {}),
    }),
    routes: [
      ...routes,
      { match: 'pg_advisory_xact_lock', reply: () => [] },
      // `canReadMatches` and `canReadExecutorRuns`: no Match has run, and an executor has.
      { match: "has_table_privilege('processing_match'", reply: () => [{ match: false }] },
      { match: "has_table_privilege('executor_run'", reply: () => [{ executor: true }] },
      // `selectRunStream`
      {
        match: 'FROM public.manual_run WHERE id=$1',
        reply: ([id]) => db.tables.manual_run!.filter((row) => row.id === id),
      },
      // `shareTargetDispatches`
      { match: 'FOR SHARE OF d', reply: () => [] },
      // No agent ran, nor was a photo added unless `tables` holds some, so reading them finds nothing.
      {
        match: absent(photos ? ABSENT : WITHOUT_PHOTOS, tables),
        reply: () => [],
      },
    ] satisfies Route[],
  })
  const config: ManualConfig = {
    actorId: RUN.actorId,
    targetId: plan.targetId,
    targetContextId: plan.contextId,
    deploymentId: plan.deploymentId,
    readOrigin: ORIGIN,
  } as ManualConfig
  /** What the code published; a trigger's own events name the run's revision and no batch. */
  const events = () =>
    db.tables
      .ui_event!.map((row) => [row.kind, JSON.parse(String(row.public_bytes))])
      .filter(([, body]) => 'batch_id' in body)
  return { ...db, config, events, dispatches: () => db.tables.manual_dispatch! }
}
