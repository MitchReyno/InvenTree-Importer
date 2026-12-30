import type { PoolClient } from 'pg'
import type { Route } from '@invimport/test-kit/fake-pool'
import { canonical, canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { sha256 } from '#/digest.ts'
import { attachmentOperations, encodeExecutablePlan } from '#/execution/media-plan.ts'
import { stockIndexBytes } from '#/execution/effects/effects-output.service.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import type { ExecutablePlan, MediaPlan, MediaPlanEvidence } from '#/execution/media-plan.ts'
import {
  CAPABILITY,
  contributionBarcode,
  EXECUTOR_BUILD,
  stockBytes,
  type StockPlan,
} from '#/execution/plan.ts'
import { MANUAL_WALL_START } from './clocks.ts'
import { fakeTables, type Row, type Tables } from './fake-tables.ts'

export const RUN = {
  runId: testId('a', 1),
  approvalId: testId('a', 2),
  commandId: testId('a', 3),
  preparationId: testId('a', 4),
  actorId: testId('a', 5),
}
const SOURCE = testId('b', 1)
export const ORIGIN = 'http://127.0.0.1:4310'

/** The stock line `n`: ten of Part `29` at location `43`. */
export function stockLine(n: number) {
  const contributionKey = testId('f', n)
  return {
    operationKey: testId('c', n),
    contributionKey,
    part: '29',
    location: '43',
    quantity: '10',
    barcode: contributionBarcode(SOURCE, contributionKey),
  }
}

export const STOCK_PLAN: StockPlan = {
  version: 'bench-stock-plan/1',
  deploymentId: testId('b', 2),
  targetId: testId('b', 3),
  contextId: testId('b', 4),
  epoch: testId('b', 5),
  build: EXECUTOR_BUILD,
  continuity: 'owned-fake-instance',
  capability: CAPABILITY,
  sourceId: SOURCE,
  originalSourceKey: SOURCE,
  operations: [stockLine(1), stockLine(2)],
}

const PHOTO: MediaPlanEvidence = {
  versionId: testId('d', 1),
  evidenceId: testId('d', 2),
  blobDigest: sha256('photo').toString('hex'),
  byteSize: '5',
  mediaType: 'image/png',
  kind: 'original',
  originalVersionId: testId('d', 1),
  originalDigest: sha256('photo').toString('hex'),
  recipeDigest: null,
}

/** One stock line with a photo to attach to its item. */
export const MEDIA_PLAN = {
  ...STOCK_PLAN,
  version: 'bench-media-plan/1',
  build: 'bench-media/1',
  capability: 'owned-fake-media/1',
  operations: [stockLine(1)],
  attachments: [
    {
      ...PHOTO,
      artifactKey: testId('e', 1),
      stockOperationKey: testId('c', 1),
      destination: 'stock_attachment',
    },
  ],
  mediaInputsDigest: sha256('inputs').toString('hex'),
  evidence: [PHOTO],
} as MediaPlan

/** Two stock lines, each with the photo to attach to its item. */
export const TWO_FILE_PLAN: MediaPlan = {
  ...MEDIA_PLAN,
  operations: [stockLine(1), stockLine(2)],
  attachments: [
    MEDIA_PLAN.attachments[0]!,
    {
      ...MEDIA_PLAN.attachments[0]!,
      artifactKey: testId('e', 2),
      stockOperationKey: testId('c', 2),
    },
  ],
}

/** The rows approving `plan` as a run leaves (`reserveApprovedStock`). */
export function approvedRows(plan: ExecutablePlan, ids = RUN): Tables {
  const { bytes, digest } = encodeExecutablePlan(plan)
  const payload = Buffer.from(
    canonical({ runId: ids.runId, approvalId: ids.approvalId, planDigest: digest.toString('hex') }),
  )
  const target = { target_id: plan.targetId, original_key: plan.originalSourceKey }
  return {
    executor_approval: [
      {
        id: ids.approvalId,
        preparation_id: ids.preparationId,
        actor_id: ids.actorId,
        deployment_id: plan.deploymentId,
        target_id: plan.targetId,
        context_id: plan.contextId,
        source_id: plan.sourceId,
        original_key: plan.originalSourceKey,
        plan_bytes: bytes,
        plan_digest: digest,
      },
    ],
    executor_run: [
      { id: ids.runId, approval_id: ids.approvalId, command_id: ids.commandId, ...target },
    ],
    command: [
      {
        id: ids.commandId,
        actor_id: ids.actorId,
        target_id: plan.targetId,
        target_context_id: plan.contextId,
        kind: 'apply',
        handler_version: plan.build,
        workflow_id: `stock:${ids.runId}`,
        queue_name: 'bench-apply',
        payload_bytes: payload,
        payload_digest: sha256(payload),
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    outbox: [
      {
        command_id: ids.commandId,
        available_at: '2026-01-01T00:00:00.000Z',
        delivery_attempts: 0,
        acked_at: null,
        conflict_code: null,
      },
    ],
    // The versions pinned for the plan's evidence, each with its own version's columns.
    media_approval_pin: ('evidence' in plan ? plan.evidence : []).map((version) => ({
      approval_id: ids.approvalId,
      id: version.versionId,
      evidence_id: version.evidenceId,
      kind: version.kind,
      blob_digest: Buffer.from(version.blobDigest, 'hex'),
      byte_size: version.byteSize,
      media_type: version.mediaType,
      source_version_id: version.kind === 'original' ? null : version.originalVersionId,
      recipe_digest: version.recipeDigest && Buffer.from(version.recipeDigest, 'hex'),
    })),
    executor_operation: plan.operations.map((operation) => {
      const request = stockIndexBytes(operation, stockBytes, canonical)
      return {
        run_id: ids.runId,
        operation_key: operation.operationKey,
        ...target,
        contribution_key: operation.contributionKey,
        request_bytes: request,
        request_digest: sha256(request),
        replaces_run_id: null,
      }
    }),
    executor_attachment: attachmentOperations(plan).map((attachment) => {
      const request = Buffer.from(canonical(attachment))
      return {
        run_id: ids.runId,
        artifact_key: attachment.artifactKey,
        stock_operation_key: attachment.stockOperationKey,
        request_bytes: request,
        request_digest: sha256(request),
      }
    }),
  }
}

/** The primary keys that are not `id` (`schema.ts`). */
const PRIMARY_KEYS = {
  executor_guard: ['target_id', 'original_key'],
  executor_source: ['target_id', 'source_id'],
  executor_operation: ['run_id', 'operation_key'],
  executor_attachment: ['run_id', 'artifact_key'],
  executor_result: ['intent_id'],
  executor_effect: ['intent_id'],
  executor_verification: ['intent_id'],
  executor_attachment_result: ['intent_id'],
  executor_attachment_effect: ['intent_id'],
  executor_effects_switch: ['cutover_id'],
  executor_run_retirement: ['run_id'],
  outbox: ['command_id'],
  executor_supported_operation: ['run_id', 'operation_key'],
  executor_supported_result: ['intent_id'],
  executor_supported_effect: ['intent_id'],
  executor_supported_conflict: ['intent_id'],
  executor_record_file_result: ['intent_id'],
  executor_record_file_check: ['intent_id'],
  executor_part_identity: ['target_id', 'original_key', 'part_subject_id', 'run_id'],
  executor_record_identity: ['target_id', 'original_key', 'draft_id', 'run_id'],
  executor_part_transfer: [
    'target_id',
    'original_key',
    'part_subject_id',
    'destination_key',
    'version_id',
    'blob_digest',
    'run_id',
  ],
}

/** The tables whose rows the database numbers. */
const SEQUENCED = [
  'executor_supported_intent',
  'executor_record_file_request',
  'executor_record_file',
  'executor_record_file_intent',
]

/**
 * A read of one record that a run's journal kept, newer than all these tables hold. A run they don't
 * have yet is another of the first run's source, with its steps (0010's foreign key). The first step
 * that hasn't made this read makes it: `effects-journal.service.ts` refuses a step the same one twice.
 */
export function journalRead(
  tables: Tables,
  runId: string,
  request: { kind: string; pk: string },
  reply: { status: number; body: unknown },
) {
  const intents = tables.executor_supported_intent!
  const next = nextIntent(tables, 'executor_supported_intent', request)
  const readsOf = (key: unknown) =>
    intents.filter(
      (row) => row.run_id === runId && row.operation_key === key && row.kind === 'read',
    )
  const step = stepsOf(tables, runId).find(({ operation_key }) =>
    readsOf(operation_key).every(
      (row) => !(row.request_bytes as Buffer).equals(next.request_bytes),
    ),
  )
  if (!step) {
    throw new Error('every_step_has_read_it')
  }
  intents.push({
    ...next,
    run_id: runId,
    operation_key: step.operation_key,
    recovery_id: null,
    kind: 'read',
    attempt: readsOf(step.operation_key).length + 1,
  })
  tables.executor_supported_result!.push(response(next.id, reply))
}

/** Approves the first run's plan again, as another run of its source. */
function approveAgain(tables: Tables, runId: string) {
  const n = tables.executor_run!.length
  const plan = JSON.parse(String(tables.executor_approval![0]!.plan_bytes)) as ExecutablePlan
  const rows = approvedRows(plan, {
    ...RUN,
    runId,
    approvalId: testId('5', 1000 + n),
    commandId: testId('5', 2000 + n),
    preparationId: testId('5', 3000 + n),
  })
  for (const table of ['executor_approval', 'executor_run', 'command', 'outbox']) {
    tables[table]!.push(...rows[table]!)
  }
}

/** A run's steps, once the run is there. */
function stepsOf(tables: Tables, runId: string) {
  const [first] = tables.executor_run!
  if (!tables.executor_run!.some((row) => row.id === runId)) {
    approveAgain(tables, runId)
  }
  const steps = tables.executor_supported_operation!
  if (!steps.some((row) => row.run_id === runId)) {
    const ofFirst = steps.filter((row) => row.run_id === first!.id)
    steps.push(...ofFirst.map((row) => ({ ...row, run_id: runId })))
  }
  return steps.filter((row) => row.run_id === runId)
}

/**
 * One try at a record's provenance file that ended at the read of its record. A deleted record's
 * file is over (`record_deleted`); after any other answer the upload failed, so it is tried again.
 */
export function journalFileRead(
  tables: Tables,
  runId: string,
  { model, pk }: { model: string; pk: string },
  reply: { status: number; body: unknown },
) {
  const files = tables.executor_record_file!
  const over = reply.status === 404
  const requestId = endedFileRequest(tables, runId, over ? 'done' : 'failed')
  let file = files.find(
    (row) => row.run_id === runId && row.record_model === model && row.record_pk === pk,
  )
  if (!file) {
    file = recordFileRow(tables, requestId, runId, model, pk)
    files.push(file)
  }
  const checks = tables.executor_record_file_check!
  if (checks.some((row) => row.file_id === file.id)) {
    throw new Error('record_file_over')
  }
  const intent = {
    ...nextIntent(tables, 'executor_record_file_intent', { kind: 'read', model, pk }),
    run_id: runId,
    file_id: file.id,
    kind: 'read',
  }
  tables.executor_record_file_intent!.push(intent)
  tables.executor_record_file_result!.push(response(intent.id, reply))
  if (over) {
    const outcome = 'record_deleted'
    checks.push({ intent_id: intent.id, file_id: file.id, outcome, remote_pk: null })
  }
}

const FILES_AT = '2026-01-01T01:00:00.000Z'

function endedFileRequest(tables: Tables, runId: string, endCode: 'done' | 'failed') {
  const requests = tables.executor_record_file_request!
  const sequence = requests.length + 1
  const id = testId('9', sequence)
  requests.push({
    id,
    sequence,
    run_id: runId,
    actor_id: null,
    dispatch_sequence: 1n,
    state: 'ended',
    end_code: endCode,
    stop_requested: false,
    wait_code: null,
    created_at: FILES_AT,
    ended_at: FILES_AT,
  })
  return id
}

function recordFileRow(
  tables: Tables,
  requestId: string,
  runId: string,
  model: string,
  pk: string,
): Row {
  const sequence = tables.executor_record_file!.length + 1
  const bytes = Buffer.from('{}')
  return {
    id: testId('7', sequence),
    sequence,
    run_id: runId,
    request_id: requestId,
    record_model: model,
    record_pk: pk,
    outcomes_digest: sha256(bytes),
    follows_id: null,
    name: 'provenance-00000000-000000000000.json',
    comment: 'Provenance',
    file_bytes: bytes,
    file_digest: sha256(bytes),
    created_at: FILES_AT,
  }
}

const JOURNALS = ['executor_supported_intent', 'executor_record_file_intent']

function nextIntent(tables: Tables, table: string, request: object) {
  const kept = JOURNALS.reduce((total, name) => total + tables[name]!.length, 0)
  const requestBytes = Buffer.from(canonical(request))
  return {
    id: testId(table === JOURNALS[0] ? '6' : '8', kept + 1),
    request_bytes: requestBytes,
    request_digest: sha256(requestBytes),
    created_at: new Date(Date.UTC(2026, 0, 1, 1) + kept * 1000).toISOString(),
    sequence: Math.max(0, ...tables[table]!.map((row) => Number(row.sequence))) + 1,
  }
}

function response(intentId: string, { status, body }: { status: number; body: unknown }) {
  const responseBytes = Buffer.from(JSON.stringify(body))
  return {
    intent_id: intentId,
    outcome: 'response',
    status,
    response_bytes: responseBytes,
    response_digest: sha256(responseBytes),
    response_size: BigInt(responseBytes.length),
  }
}

/** `selectSourceLooks`: both journals' reads of single records by a source's runs, oldest first. */
function sourceLooks(
  tables: Tables,
  [targetId, originalKey, statuses, pks]: [unknown, unknown, number[], string[] | null],
) {
  const runs = new Set(
    tables
      .executor_run!.filter((row) => row.target_id === targetId && row.original_key === originalKey)
      .map((row) => row.id),
  )
  const named = new Set(
    tables
      .executor_supported_recovery!.filter((row) => row.kind === 'name_record')
      .map(({ id }) => id),
  )
  const at = (row: Row) => (row.created_at ? new Date(row.created_at as string).getTime() : 0)
  return [
    ...tables
      .executor_supported_intent!.filter(
        (row) => row.kind !== 'create' && !named.has(row.recovery_id as string),
      )
      .map((row) => [row, 'executor_supported_result'] as const),
    ...tables
      .executor_record_file_intent!.filter((row) => row.kind === 'read')
      .map((row) => [row, 'executor_record_file_result'] as const),
  ]
    .filter(([row]) => runs.has(row.run_id))
    .sort(([a], [b]) => at(a) - at(b) || Number(a.sequence) - Number(b.sequence))
    .flatMap(([row, results]) => {
      const result = tables[results]!.find((item) => item.intent_id === row.id)
      const { pk } = JSON.parse(String(row.request_bytes)) as { pk?: string }
      return result && statuses.includes(Number(result.status)) && (!pks || pks.includes(pk!))
        ? [
            {
              requestBytes: row.request_bytes,
              requestDigest: row.request_digest,
              status: result.status,
              responseBytes: result.response_bytes,
              responseDigest: result.response_digest,
            },
          ]
        : []
    })
}

/** Every create of the deployment whose outcome is `wanted`, joining a journal's rows onto its deployment, for the raw SQL the table store does not run. */
function creates(
  tables: Tables,
  deploymentId: unknown,
  wanted: (outcome: unknown) => boolean = () => true,
) {
  const approvals = new Map(tables.executor_approval!.map((row) => [row.id, row]))
  const runs = new Map(tables.executor_run!.map((row) => [row.id, row]))
  const family = (intents: string, results: string, kind: string) =>
    tables[intents]!.flatMap((intent) => {
      const approval = approvals.get(runs.get(intent.run_id)?.approval_id)
      const outcome = tables[results]!.find((row) => row.intent_id === intent.id)?.outcome
      return approval?.deployment_id === deploymentId && intent.kind === kind && wanted(outcome)
        ? [
            {
              id: intent.id,
              request_digest: intent.request_digest,
              plan_digest: approval!.plan_digest,
            },
          ]
        : []
    })
  return [
    ...family('executor_intent', 'executor_result', 'create_stock'),
    ...family('executor_attachment_intent', 'executor_attachment_result', 'create_attachment'),
    ...family('executor_supported_intent', 'executor_supported_result', 'create'),
    ...family('executor_record_file_intent', 'executor_record_file_result', 'upload'),
  ]
}

export interface FakeExecutor {
  plan?: ExecutablePlan
  /** False for a plan that is not approved yet. */
  approved?: boolean
  /** The run holding the source's guard; the plan's own by default. */
  activeRun?: string | null
  origin?: string
  /** Rows added to, or replacing, the tables of a run nothing has been sent for. */
  tables?: Tables
  /** Deployments from before migration 0065. */
  retained?: string[]
  claimRoot?: string | null
  routes?: readonly Route[]
  /** The primary keys and defaults of tables `tables` adds. */
  keys?: Record<string, readonly string[]>
  defaults?: (table: string, written: number) => Row
  /** How many rows `tables` took to write, when they are another store's; new rows come after. */
  rowsWritten?: number
  /** The triggers of tables `tables` adds. */
  written?: (table: string, row: Row) => void
  /** The stock items each of the preparation's list reads found (`listReceipt`, read-journal). */
  heldStock?: readonly (readonly string[])[]
}

/** One list read of a Part's stock as preparation keeps it (`match-gate.service.ts`). */
function preparationRead(pks: readonly string[]) {
  const page = { limit: 100, offset: 0 }
  const intent = Buffer.from(
    canonicalRecord({ schema_version: 1, read: 'list_stock', filters: { part: '29' }, page }),
  )
  const receipt = Buffer.from(canonicalRecord({ outcome: 'found', count: pks.length, pks }))
  return {
    intent_bytes: intent,
    intent_digest: sha256(intent),
    receipt_bytes: receipt,
    receipt_digest: sha256(receipt),
  }
}

/** Which of `pks` another effect of `kinds` has, by its reply, its check or a kept record. */
function takenBy(tables: Tables, asked: Record<'runId' | 'key' | 'kinds' | 'pks', unknown>) {
  const others = tables.executor_supported_operation!.filter(
    (row) =>
      (asked.kinds as unknown[]).includes(row.kind) &&
      !(row.run_id === asked.runId && row.operation_key === asked.key),
  )
  const about = (table: string) =>
    tables[table]!.filter((row) =>
      others.some(
        ({ run_id, operation_key }) => run_id === row.run_id && operation_key === row.operation_key,
      ),
    )
  const kept = about('executor_supported_conflict')
    .filter((row) => row.reason === 'record_kept_as_found')
    .map((row) => row.intent_id)
  const taken = new Set([
    ...about('executor_supported_effect').flatMap((row) => row.remote_pks as string[]),
    ...about('executor_supported_assessment')
      .filter((row) => row.outcome === 'matches' || kept.includes(row.intent_id))
      .map((row) => row.remote_pk as string),
  ])
  return (asked.pks as string[]).filter((pk) => taken.has(pk)).map((pk) => ({ pk }))
}

/**
 * The executor's database holding one target, one deployment and, unless it is not `approved`,
 * one run of `plan` with an empty journal. What the code under test writes, it reads back.
 */
export function fakeExecutor({
  plan = STOCK_PLAN,
  approved = true,
  activeRun = RUN.runId,
  origin = ORIGIN,
  tables: added = {},
  retained = [],
  claimRoot = null,
  routes = [],
  keys = {},
  defaults = () => ({}),
  rowsWritten = 0,
  written: trigger,
  heldStock = [],
}: FakeExecutor = {}) {
  const deployment = {
    id: plan.deploymentId,
    epoch: plan.epoch,
    target_id: plan.targetId,
    context_id: plan.contextId,
    origin,
    continuity: plan.continuity,
    build: plan.build,
    capability: plan.capability,
  }
  const empty = Object.fromEntries(
    [
      'executor_approval',
      'executor_run',
      'command',
      'outbox',
      'media_approval_pin',
      'executor_operation',
      'executor_attachment',
      'executor_intent',
      'executor_result',
      'executor_effect',
      'executor_verification',
      'executor_recovery',
      'executor_cancel',
      'executor_attachment_recovery',
      'executor_attachment_intent',
      'executor_attachment_result',
      'executor_attachment_effect',
      'executor_attachment_verification',
      'executor_effects_cutover',
      'executor_effects_switch',
      'executor_run_retirement',
      'executor_supported_recovery',
      'executor_supported_operation',
      'executor_supported_intent',
      'executor_supported_result',
      'executor_supported_effect',
      'executor_supported_assessment',
      'executor_supported_conflict',
      'executor_part_identity',
      'executor_record_identity',
      'executor_part_transfer',
      'executor_record_file_request',
      'executor_record_file',
      'executor_record_file_intent',
      'executor_record_file_result',
      'executor_record_file_check',
    ].map((name) => [name, [] as Row[]]),
  )
  const tables: Tables = {
    ...empty,
    target: [
      {
        id: plan.targetId,
        current_context_id: plan.contextId,
        profile: 'owned-disposable',
        revision: '1',
      },
    ],
    executor_deployment: [deployment],
    executor_source: [
      { target_id: plan.targetId, source_id: plan.sourceId, original_key: plan.originalSourceKey },
    ],
    executor_guard: [
      { target_id: plan.targetId, original_key: plan.originalSourceKey, active_run: activeRun },
    ],
    executor_target_claim: claimRoot ? [{ target_id: plan.targetId, claim_root: claimRoot }] : [],
    ...(approved ? approvedRows(plan) : {}),
    ...added,
  }
  const find = (table: string, column: string, wanted: unknown) =>
    tables[table]!.filter((row) => row[column] === wanted)
  const deploymentsOf = (targetId: unknown) => find('executor_deployment', 'target_id', targetId)

  const raw: Route[] = [
    // `selectDeploymentBinding`
    {
      match: 'SELECT d.*, t.current_context_id,t.profile',
      reply: ([id]) =>
        find('executor_deployment', 'id', id).flatMap((row) =>
          find('target', 'id', row.target_id).map(({ current_context_id, profile }) => ({
            ...row,
            current_context_id,
            profile,
          })),
        ),
    },
    // `selectDeploymentBuild`
    {
      match: 'SELECT target_id,build FROM executor_deployment',
      reply: ([id]) => find('executor_deployment', 'id', id),
    },
    {
      match: 'SELECT capability FROM executor_deployment',
      reply: ([id]) => find('executor_deployment', 'id', id),
    },
    // `selectCutoverWriterState`
    {
      match: 'AS other_build',
      reply: ([targetId, build]) => {
        const cutover = find('executor_effects_cutover', 'target_id', targetId)[0]
        const switched = cutover && find('executor_effects_switch', 'cutover_id', cutover.id)[0]
        return [
          {
            deployment_id: cutover?.deployment_id ?? null,
            switched: Boolean(switched),
            other_build: deploymentsOf(targetId).some((row) => row.build !== build),
          },
        ]
      },
    },
    // `selectOtherListenerDeployment`: these fixtures' origins differ exactly when their listeners do.
    {
      match: 'executor_origin_listener(origin)<>',
      reply: ([targetId, build, given]) =>
        deploymentsOf(targetId).filter((row) => row.build !== build && row.origin !== given),
    },
    {
      match: 'FROM executor_retained_deployment WHERE deployment_id=$1',
      reply: ([id]) => (retained.includes(id as string) ? [{}] : []),
    },
    {
      match: 'FROM executor_retained_deployment r',
      reply: ([targetId]) =>
        deploymentsOf(targetId).filter((row) => retained.includes(row.id as string)),
    },
    {
      match: 'SELECT claim_root FROM executor_target_claim WHERE target_id=$1',
      reply: ([targetId]) => find('executor_target_claim', 'target_id', targetId),
    },
    {
      match: 'INSERT INTO executor_target_claim',
      reply: ([target_id, claim_root]) => {
        if (!find('executor_target_claim', 'target_id', target_id).length) {
          tables.executor_target_claim!.push({ target_id, claim_root })
        }
        return []
      },
    },
    // `selectSentCreates`
    {
      match: 'SELECT i.id,i.request_digest,a.plan_digest',
      reply: ([deploymentId], text) =>
        creates(
          tables,
          deploymentId,
          text.includes('IS DISTINCT FROM')
            ? (outcome) => outcome !== 'proven_not_sent'
            : (outcome) => outcome === 'response' || outcome === 'transport_loss',
        ),
    },
    {
      match: 'to_regclass',
      reply: () => [
        { media: 'executor_attachment_intent', supported: 'executor_supported_intent' },
      ],
    },
    // `selectSentCreateIntent`
    {
      match: 'SELECT request_bytes,request_digest,created_at FROM executor_supported_intent',
      reply: ([id, runId]) =>
        find('executor_supported_intent', 'id', id)
          .filter((row) => row.run_id === runId && row.kind === 'create')
          .map((row) => ({ ...row, created_at: new Date(row.created_at as string) })),
    },
    // `selectPreparationReads`: a run of these tables approved a preparation that kept `heldStock`.
    {
      match: 'JOIN public.manual_list_read_intent i',
      reply: () => heldStock.map(preparationRead),
    },
    {
      match: 'UNION ALL\n         SELECT i.run_id, i.request_bytes',
      reply: (values) => sourceLooks(tables, values as Parameters<typeof sourceLooks>[1]),
    },
    // `selectTakenRecords`: the records other effects of the given kinds have on the target.
    {
      match: 'AS taken(pk)',
      reply: ([, runId, key, kinds, pks]) => takenBy(tables, { runId, key, kinds, pks }),
    },
    // `selectWitnessedCreates`
    {
      match: 'SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest',
      reply: ([intentIds]) =>
        tables.executor_deployment!.flatMap((row) =>
          creates(tables, row.id)
            .filter((create) => (intentIds as string[]).includes(create.id as string))
            .map((create) => ({ ...create, deployment_id: row.id })),
        ),
    },
    // `selectApprovalPinVersions`
    {
      match: 'FROM public.media_approval_pin p JOIN public.media_version v',
      reply: ([approvalId]) => find('media_approval_pin', 'approval_id', approvalId),
    },
  ]
  let written = rowsWritten
  const fake = fakeTables(tables, [...routes, ...raw], {
    keys: { ...PRIMARY_KEYS, ...keys },
    now: () => '2026-01-01T00:02:00.000Z',
    written: trigger,
    defaults: (table) => {
      written += 1
      const at = new Date(MANUAL_WALL_START + written).toISOString()
      return {
        created_at: at,
        fenced_at: at,
        switched_at: at,
        ...(table === 'executor_cancel' ? { id: String(tables.executor_cancel!.length + 1) } : {}),
        ...(SEQUENCED.includes(table) ? { sequence: written } : {}),
        ...(table === 'executor_record_file_request'
          ? {
              state: 'queued',
              stop_requested: false,
              wait_code: null,
              end_code: null,
              ended_at: null,
            }
          : {}),
        ...defaults(table, written),
      }
    },
  })
  return {
    ...fake,
    client: fake.pool as unknown as PoolClient,
    plan,
    ...RUN,
    rowsWritten: () => written,
  }
}

/** A create the run's journal holds: its intent, and unless still in flight its result and effect. */
export function journalCreate(
  tables: Tables,
  operationKey: string,
  {
    id,
    attempt = 1,
    certainty = 'confirmed',
    remotePk = certainty === 'confirmed' ? '7101' : null,
    outcome = certainty === 'none' ? 'proven_not_sent' : remotePk ? 'response' : 'transport_loss',
    status = outcome === 'response' ? 201 : null,
    inFlight = false,
  }: {
    id: string
    attempt?: number
    certainty?: 'confirmed' | 'unknown' | 'none'
    remotePk?: string | null
    outcome?: 'response' | 'transport_loss' | 'proven_not_sent'
    status?: number | null
    inFlight?: boolean
  },
) {
  const request = tables.executor_operation!.find((row) => row.operation_key === operationKey)!
  tables.executor_intent!.push({
    id,
    run_id: RUN.runId,
    operation_key: operationKey,
    attempt,
    recovery_id: null,
    kind: 'create_stock',
    request_bytes: request.request_bytes,
    request_digest: request.request_digest,
  })
  if (inFlight) {
    return
  }
  tables.executor_result!.push({
    intent_id: id,
    outcome,
    status,
    response_bytes:
      outcome === 'response'
        ? Buffer.from(
            canonical({
              ...JSON.parse(String(request.request_bytes)),
              ...(remotePk ? { pk: remotePk } : {}),
              // An answer that differs from the approval leaves the create unknown.
              ...(certainty === 'unknown' ? { quantity: '9' } : {}),
            }),
          )
        : null,
  })
  tables.executor_effect!.push({
    intent_id: id,
    run_id: RUN.runId,
    operation_key: operationKey,
    certainty,
    remote_pk: remotePk,
  })
}

/** The owned server's receipt for the media plan's photo, as an upload or a download gives it. */
export function photoReceipt(pk = '8101', stock = '7101') {
  const { artifactKey, blobDigest, byteSize, mediaType } = MEDIA_PLAN.attachments[0]!
  return {
    capability: 'owned-fake-media/1',
    pk,
    artifact: artifactKey,
    stock,
    sha256: blobDigest,
    byte_size: byteSize,
    media_type: mediaType,
  }
}

/** One upload of the media plan's photo, as the journal keeps it (`attachment-journal.service.ts`). */
export function journalUpload(
  tables: Tables,
  id: string,
  {
    attempt = 1,
    certainty = 'unknown' as 'unknown' | 'none',
    remotePk = null as string | null,
    recoveryId = null as string | null,
  } = {},
) {
  const { artifact_key, request_bytes, request_digest } = tables.executor_attachment![0]!
  const outcome = certainty === 'none' ? 'proven_not_sent' : 'transport_loss'
  tables.executor_attachment_intent!.push({
    id,
    run_id: RUN.runId,
    artifact_key,
    attempt,
    recovery_id: recoveryId,
    kind: 'create_attachment',
    request_bytes,
    request_digest,
    created_at: `2026-01-01T00:00:0${attempt}.000Z`,
  })
  // A receipt names the attachment; only downloading it proves the file (`verifyAttachment`).
  const reply = remotePk ? Buffer.from(canonical(photoReceipt(remotePk))) : null
  tables.executor_attachment_result!.push({
    intent_id: id,
    outcome: reply ? 'response' : outcome,
    status: reply ? 201 : null,
    response_bytes: reply,
    response_digest: reply && sha256(reply),
    response_size: reply && BigInt(reply.length),
    remote_pk: remotePk,
  })
  tables.executor_attachment_effect!.push({
    intent_id: id,
    run_id: RUN.runId,
    artifact_key,
    certainty,
    remote_pk: remotePk,
  })
}

export const CUTOVER = testId('6', 1)
export const STAGE_DEPLOYMENT = testId('b', 6)

/** Fences the run's target for a stage deployment beside its own, and `switched`, switches it. */
export function fenceTarget(tables: Tables, { switched = false } = {}) {
  const [earlier] = tables.executor_deployment!
  tables.executor_deployment!.push({
    ...earlier,
    id: STAGE_DEPLOYMENT,
    epoch: testId('b', 7),
    build: STAGE_EFFECTS_BUILD,
    capability: STAGE_EFFECTS_CAPABILITY,
  })
  tables.executor_effects_cutover!.push({
    id: CUTOVER,
    target_id: earlier!.target_id,
    deployment_id: STAGE_DEPLOYMENT,
    build: STAGE_EFFECTS_BUILD,
    actor_id: RUN.actorId,
    fenced_at: '2026-01-01T00:00:00.000Z',
  })
  if (switched) {
    const switched_at = '2026-01-01T00:01:00.000Z'
    tables.executor_effects_switch!.push({ cutover_id: CUTOVER, switched_at })
  }
}

/**
 * The `attempt`th download of the photo, as a check of the upload `createId` journals it: found as
 * `bytes` on the item `stock`, or `missing`.
 */
export function journalCheck(
  tables: Tables,
  createId: string,
  attempt: number,
  { bytes = 'photo', stock = '7101', missing = false } = {},
) {
  const { artifact_key } = tables.executor_attachment![0]!
  const intent_id = testId('5', attempt)
  const created_at = `2026-01-01T00:01:0${attempt}.000Z`
  const request = Buffer.from(canonical({ kind: 'download_attachment', pk: '8101' }))
  const frame = `${JSON.stringify(photoReceipt('8101', stock))}\n${bytes}`
  const reply = Buffer.from(missing ? '{}' : frame)
  tables.executor_attachment_intent!.push({
    id: intent_id,
    run_id: RUN.runId,
    artifact_key,
    attempt,
    recovery_id: null,
    kind: 'download_attachment',
    request_bytes: request,
    request_digest: sha256(request),
    created_at,
  })
  tables.executor_attachment_result!.push({
    intent_id,
    outcome: 'response',
    status: missing ? 404 : 200,
    response_bytes: reply,
    response_digest: sha256(reply),
    response_size: BigInt(reply.length),
    remote_pk: null,
  })
  tables.executor_attachment_verification!.push({
    id: testId('4', attempt),
    intent_id,
    create_intent_id: createId,
    run_id: RUN.runId,
    artifact_key,
    outcome: missing ? 'missing_or_changed' : 'matches',
    remote_pk: '8101',
    verified_digest: missing ? null : sha256(bytes),
    observed_stock_pk: missing ? null : stock,
    observed_artifact_key: missing ? null : artifact_key,
    created_at,
  })
}
