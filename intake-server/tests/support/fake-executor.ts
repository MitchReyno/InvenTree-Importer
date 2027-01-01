import type { PoolClient } from 'pg'
import type { Route } from '@invimport/test-kit/fake-pool'
import { canonical, canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { sha256 } from '#/digest.ts'
import { indexedSupportedOperations } from '#/execution/effects/effects-index.service.ts'
import { encodeEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { buildRealServerPlan } from '#/execution/effects/stage-effects-plan.ts'
import { linkEffectKey } from '#/execution/effects/stock-steps.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { mediaManifestDigest } from '#/review/media/media-plan.ts'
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
    partOperationKey: null,
    location: '43',
    locationOperationKey: null,
    quantity: '10',
    barcode: contributionBarcode(SOURCE, contributionKey),
    details: {},
    tags: [],
  }
}

/** Two lines of stock on an existing Part, with nothing else to make. */
export const { plan: STOCK_PLAN } = buildRealServerPlan(
  {
    deploymentId: testId('b', 2),
    targetId: testId('b', 3),
    contextId: testId('b', 4),
    epoch: testId('b', 5),
    continuity: 'owned-fake-instance',
    sourceId: SOURCE,
    originalSourceKey: SOURCE,
    mediaConfigured: false,
    mediaInputsDigest: mediaManifestDigest(new Map()),
    parts: [],
    partAttachments: [],
    locations: [],
    companies: [],
    operations: [stockLine(1), stockLine(2)],
    evidence: [],
    attachments: [],
    partImages: [],
    gapsFills: [],
  },
  'owned-fake-effects/5',
)

/** The rows approving `plan` as a run leaves (`reserveApprovedStock`). */
export function approvedRows(plan: EffectsPlan, ids = RUN): Tables {
  const { bytes, digest } = encodeEffectsPlan(plan)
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
    media_approval_pin: plan.evidence.map((version) => ({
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
      const request = Buffer.from(canonical(operation))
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
  }
}

/**
 * A run's steps, as approval indexes them. One that makes Parts, files or other records is indexed
 * by `retainSupportedIndex`, which keeps their identities too.
 */
function indexedSteps(plan: EffectsPlan): Row[] {
  if (
    [
      plan.parts,
      plan.partAttachments,
      plan.gapsFills,
      plan.locations,
      plan.companies,
      plan.catalogue ?? [],
      plan.purchaseOrder ? [plan.purchaseOrder] : [],
    ].some((made) => made.length)
  ) {
    return []
  }
  return indexedSupportedOperations(plan).map(({ key, subject, kind, spec }) => {
    const bytes = Buffer.from(canonical(spec))
    return {
      run_id: RUN.runId,
      operation_key: key,
      part_subject_id: subject,
      kind,
      spec_bytes: bytes,
      spec_digest: sha256(bytes),
    }
  })
}

/** The primary keys that are not `id` (`schema.ts`). */
const PRIMARY_KEYS = {
  executor_guard: ['target_id', 'original_key'],
  executor_source: ['target_id', 'source_id'],
  executor_operation: ['run_id', 'operation_key'],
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
  const next = nextIntent(tables, request)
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
  const plan = JSON.parse(String(tables.executor_approval![0]!.plan_bytes)) as EffectsPlan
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

function nextIntent(tables: Tables, request: object) {
  const intents = tables.executor_supported_intent!
  const sequence = Math.max(0, ...intents.map((row) => Number(row.sequence))) + 1
  const requestBytes = Buffer.from(canonical(request))
  return {
    id: testId('6', intents.length + 1),
    request_bytes: requestBytes,
    request_digest: sha256(requestBytes),
    created_at: new Date(Date.UTC(2026, 0, 1, 1) + sequence * 1000).toISOString(),
    sequence,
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

type SourceLooksValues = [
  targetId: unknown,
  originalKey: unknown,
  statuses: number[],
  pks: string[] | null,
]

/**
 * `selectSourceLooks`: the reads and checks of single records by a source's runs, oldest first. The
 * reads its provenance files' pass keeps are left to the PostgreSQL test.
 */
function sourceLooks(tables: Tables, [targetId, originalKey, statuses, pks]: SourceLooksValues) {
  const has = (table: string, id: unknown, wanted: Row) =>
    tables[table]!.some(
      (row) =>
        row.id === id && Object.entries(wanted).every(([name, value]) => row[name] === value),
    )
  return tables
    .executor_supported_intent!.filter(
      (row) =>
        row.kind !== 'create' &&
        has('executor_run', row.run_id, { target_id: targetId, original_key: originalKey }),
    )
    .sort((a, b) => Number(a.sequence) - Number(b.sequence))
    .flatMap((row) => {
      const result = tables.executor_supported_result!.find((item) => item.intent_id === row.id)
      const { pk } = JSON.parse(String(row.request_bytes)) as { pk?: string }
      const unused =
        result?.status !== 200 &&
        has('executor_supported_recovery', row.recovery_id, { kind: 'name_record' })
      return result &&
        !unused &&
        statuses.includes(Number(result.status)) &&
        (!pks || pks.includes(pk!))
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

/** Every create of the deployment, joining a journal's rows onto it, for the raw SQL the table store does not run. */
function creates(tables: Tables, deploymentId: unknown) {
  const approvals = new Map(tables.executor_approval!.map((row) => [row.id, row]))
  const runs = new Map(tables.executor_run!.map((row) => [row.id, row]))
  const family = (intents: string, kind: string) =>
    tables[intents]!.flatMap((intent) => {
      const approval = approvals.get(runs.get(intent.run_id)?.approval_id)
      return approval?.deployment_id === deploymentId && intent.kind === kind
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
    ...family('executor_supported_intent', 'create'),
    ...family('executor_record_file_intent', 'upload'),
  ]
}

export interface FakeExecutor {
  plan?: EffectsPlan
  /** False for a plan that is not approved yet. */
  approved?: boolean
  /** The run holding the source's guard; the plan's own by default. */
  activeRun?: string | null
  origin?: string
  /** Rows added to, or replacing, the tables of a run nothing has been sent for. */
  tables?: Tables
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
      'executor_cancel',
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
    ...(approved
      ? { ...approvedRows(plan), executor_supported_operation: indexedSteps(plan) }
      : {}),
    ...added,
  }
  const find = (table: string, column: string, wanted: unknown) =>
    tables[table]!.filter((row) => row[column] === wanted)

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
      reply: (values) => sourceLooks(tables, values as SourceLooksValues),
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

/**
 * A stock create the run's journal holds: its intent, and unless still in flight its result and
 * effect. A confirmed one's barcode is linked too, unless it is not `linked`.
 */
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
    linked = certainty === 'confirmed' && !inFlight,
  }: {
    id: string
    attempt?: number
    certainty?: 'confirmed' | 'unknown' | 'none'
    remotePk?: string | null
    outcome?: 'response' | 'transport_loss' | 'proven_not_sent'
    status?: number | null
    inFlight?: boolean
    linked?: boolean
  },
) {
  const line = tables.executor_supported_operation!.find(
    (row) => row.operation_key === operationKey,
  )!
  const { part, location, quantity, barcode } = JSON.parse(String(line.spec_bytes)) as Record<
    'part' | 'location' | 'quantity' | 'barcode',
    string
  >
  const send = (key: string, intentId: string, request: { kind: string; body: object }) => {
    const row = { run_id: line.run_id, operation_key: key, recovery_id: null, kind: 'create' }
    tables.executor_supported_intent!.push({
      ...nextIntent(tables, request),
      ...row,
      id: intentId,
      attempt,
    })
  }
  const settle = (key: string, intentId: string, result: Row, effect: Row) => {
    tables.executor_supported_result!.push({ ...result, intent_id: intentId })
    tables.executor_supported_effect!.push({
      ...effect,
      intent_id: intentId,
      run_id: line.run_id,
      operation_key: key,
    })
  }
  const sent = { location, part, quantity }
  send(operationKey, id, { kind: 'create_stock', body: sent })
  if (inFlight) {
    return
  }
  // An answer that differs from the approval leaves the create unknown.
  const body = {
    ...(remotePk ? { pk: Number(remotePk) } : {}),
    ...sent,
    ...(certainty === 'unknown' ? { quantity: '9' } : {}),
  }
  const reply = response(id, { status: status ?? 0, body: [body] })
  const nothing = { status: null, response_bytes: null, response_digest: null, response_size: null }
  settle(operationKey, id, outcome === 'response' ? reply : { ...nothing, outcome }, {
    certainty,
    remote_pks: remotePk ? [remotePk] : [],
  })
  if (linked) {
    const [key, linkId] = [
      linkEffectKey(operationKey),
      testId('4', tables.executor_supported_intent!.length),
    ]
    const link = { barcode, stockitem: remotePk }
    send(key, linkId, { kind: 'link_stock_barcode', body: link })
    settle(key, linkId, response(linkId, { status: 200, body: { success: 'Assigned barcode' } }), {
      certainty: 'confirmed',
      remote_pks: [remotePk],
    })
  }
}
