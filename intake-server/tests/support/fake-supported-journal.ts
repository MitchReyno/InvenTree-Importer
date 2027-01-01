import { randomUUID } from 'node:crypto'
import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { journalResponse } from '#/execution/journal-response.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedCreateBody } from '#/execution/effects/effects-body.service.ts'
import { replyRules, supportedResponseEvidence } from '#/execution/effects/effects-evidence.ts'
import { indexedSupportedOperations } from '#/execution/effects/effects-index.service.ts'
import type { SupportedConflictReason, SupportedRecoveryKind } from '#/execution/schema.ts'

/** The run, approval, actor and command every fake run uses. */
export const RUN = '00000000-0000-4000-8000-000000000801'
const APPROVAL = '00000000-0000-4000-8000-000000000802'
const COMMAND = '00000000-0000-4000-8000-000000000803'
export const ACTOR = '00000000-0000-4000-8000-000000000804'

type Row = Record<string, unknown>

/** One write already sent, with the reply InvenTree gave or null when it was lost. */
export interface SentWrite {
  operationKey: string
  /** The fields a reply must repeat to confirm the write; an upload names none. */
  body: SupportedCreateBody
  /** The record an update was sent to, which stays its PK whatever came back. */
  updatedPk?: string
  reply: { status: number; body: unknown } | null
}

/** A read or check that InvenTree answered 404. */
export interface MissingRead {
  operationKey: string
  kind: 'read' | 'verify'
  request: Record<string, unknown>
  body: unknown
  /** The effect's own record this check found missing. */
  assesses?: string
  /** The conflict this reply settled its effect with. */
  settles?: SupportedConflictReason
  /** Digests that no longer fit what the journal kept, or none. */
  corrupt?: { request_digest?: Buffer; response_digest?: Buffer | null }
}

/**
 * What a run's journal already holds, each list oldest first, the writes before the reads. Reads
 * answered with anything but a 404 are left out: no state read looks at them.
 */
export interface Journalled {
  sent?: readonly SentWrite[]
  missing?: readonly MissingRead[]
  /** The recoveries the operator selected; none has run. */
  recoveries?: readonly SelectedRecovery[]
}

/** A recovery the operator selected, as `selectSupportedRecovery` keeps it. */
export interface SelectedRecovery {
  id: string
  operationKey: string
  kind: SupportedRecoveryKind
}

const FILE_KINDS = [
  'part_attachment',
  'datasheet_fill',
  'part_image',
  'stock_attachment',
  'manufacturer_datasheet',
]

/**
 * What the executor keeps of a write's reply (`retain`, effects-request.service.ts). A lost reply
 * leaves a PK only for an update, and a file is never confirmed by its upload.
 */
function writeEvidence(plan: EffectsPlan, kind: string, write: SentWrite) {
  const { reply, body, updatedPk } = write
  const found = reply
    ? supportedResponseEvidence(
        reply.status,
        Buffer.from(JSON.stringify(reply.body)),
        body,
        updatedPk === undefined ? 201 : 200,
        replyRules(plan.version, kind),
      )
    : { pks: [], confirmed: false }
  const onRecord = updatedPk === undefined || found.pks[0] === updatedPk
  return {
    certainty:
      found.confirmed && onRecord && !FILE_KINDS.includes(kind)
        ? ('confirmed' as const)
        : ('unknown' as const),
    remotePks: updatedPk === undefined ? found.pks : [updatedPk],
  }
}

/** Rows in the statement's own column order; a column the rows don't give fails the query. */
function select(text: string, rows: readonly Row[]) {
  const columns = text
    .slice('select '.length, text.indexOf(' from '))
    .split(', ')
    .map((column) => /"(\w+)"$/.exec(column)![1])
  return rows.map((row) =>
    columns.map((column) => {
      if (!Object.hasOwn(row, column)) {
        throw new Error(`fake_journal_unknown_column: ${column}`)
      }
      return row[column]
    }),
  )
}

/** Any fixed time: the journal keeps rows in insert order, as the real one reads them. */
const DEFAULTS: Row = { created_at: '2026-01-01 00:00:00+00' }

/** The inserted row by column, with what the database fills in for a column left out. */
function inserted(text: string, values: readonly unknown[]): Row {
  const [, columns, given] = /\(([^)]*)\) values \(([^)]*)\)/.exec(text)!
  const slots = given.split(', ')
  return Object.fromEntries(
    columns.split(', ').map((quoted, index) => {
      const column = quoted.replaceAll('"', '')
      const slot = /^\$(\d+)$/.exec(slots[index])
      return [column, slot ? values[Number(slot[1]) - 1] : (DEFAULTS[column] ?? null)]
    }),
  )
}

/** The journal's tables, by the names migrations 0010 and 0053 give them. */
type JournalTable = 'intent' | 'result' | 'effect' | 'assessment' | 'conflict'

/**
 * One run's journal in memory. Later reads see what was inserted, and a second intent with the same
 * run, operation, kind and attempt is refused, as migration 0010's UNIQUE constraint does. It holds
 * no link: `/4` link recovery needs recoveries and key scans that this doesn't model.
 */
class FakeJournal {
  readonly #kinds: Map<string, string>
  readonly #recoveries: readonly SelectedRecovery[]
  readonly #tables: Record<JournalTable, Row[]> = {
    intent: [],
    result: [],
    effect: [],
    assessment: [],
    conflict: [],
  }

  constructor(plan: EffectsPlan, { sent = [], missing = [], recoveries = [] }: Journalled = {}) {
    this.#recoveries = recoveries
    this.#kinds = new Map(indexedSupportedOperations(plan).map(({ key, kind }) => [key, kind]))
    for (const write of sent) {
      const { operationKey, body, updatedPk, reply } = write
      const kind = this.#kinds.get(operationKey)!
      const request = { kind, ...(updatedPk === undefined ? {} : { updatedPk }), body }
      const intent = this.#exchange(operationKey, 'create', request, reply)
      const { certainty, remotePks } = writeEvidence(plan, kind, write)
      this.insert('effect', { ...intent, certainty, remote_pks: remotePks })
    }
    for (const { operationKey, kind, request, body, corrupt, assesses, settles } of missing) {
      const reply = { status: 404, body }
      const intent = this.#exchange(operationKey, kind, request, reply, corrupt)
      if (assesses !== undefined) {
        this.insert('assessment', {
          ...DEFAULTS,
          ...intent,
          id: randomUUID(),
          create_intent_id: this.#written(operationKey).id,
          outcome: 'missing_or_changed',
          remote_pk: assesses,
          metadata_intent_id: null,
          verified_digest: null,
          observed_model_id: null,
        })
      }
      if (settles) {
        this.insert('conflict', { ...intent, reason: settles })
      }
    }
  }

  insert(table: JournalTable, row: Row) {
    if (table === 'intent') {
      if (this.#kinds.get(row.operation_key as string) === 'link_stock_barcode') {
        throw new Error('fake_journal_link_unmodelled')
      }
      const same = ['run_id', 'operation_key', 'kind', 'attempt'] as const
      if (
        this.#tables.intent.some((held) => same.every((column) => held[column] === row[column]))
      ) {
        throw new Error('executor_supported_intent_run_id_operation_key_kind_attempt_key')
      }
    }
    // Migration 0010: a receipt references the effect of the create it looked for.
    const held = this.#tables.effect.some((effect) => effect.intent_id === row.create_intent_id)
    if (table === 'assessment' && !held) {
      throw new Error('executor_supported_assessment_create_intent_id_fkey')
    }
    this.#tables[table].push(row)
  }

  rows(table: JournalTable): readonly Row[] {
    return this.#tables[table]
  }

  /** One journalled request and its reply; returns the intent's own columns for rows about it. */
  #exchange(
    operationKey: string,
    kind: 'read' | 'create' | 'verify',
    request: Record<string, unknown>,
    reply: { status: number; body: unknown } | null,
    corrupt: MissingRead['corrupt'] = {},
  ): Row {
    const requestBytes = Buffer.from(canonical(request))
    const { response_digest: badReply, ...badRequest } = corrupt
    const intent = { intent_id: randomUUID(), run_id: RUN, operation_key: operationKey }
    const earlier = this.#tables.intent.filter(
      (row) => row.operation_key === operationKey && row.kind === kind,
    )
    this.insert('intent', {
      ...DEFAULTS,
      ...intent,
      id: intent.intent_id,
      recovery_id: null,
      kind,
      attempt: earlier.length + 1,
      request_bytes: requestBytes,
      request_digest: sha256(requestBytes),
      ...badRequest,
    })
    const kept = journalResponse(reply && Buffer.from(JSON.stringify(reply.body)))
    this.insert('result', {
      ...intent,
      outcome: reply ? 'response' : 'transport_loss',
      status: reply?.status ?? null,
      response_bytes: kept.responseBytes,
      response_digest: badReply === undefined ? kept.responseDigest : badReply,
    })
    return intent
  }

  #written(operationKey: string) {
    const write = this.#tables.intent.find(
      (row) => row.operation_key === operationKey && row.kind === 'create',
    )
    if (!write) {
      throw new Error('fake_journal_check_before_write')
    }
    return write
  }

  /** Intents joined to their results and effects, oldest first. */
  #joined() {
    const about = (table: JournalTable, intent: Row) =>
      this.#tables[table].find((row) => row.intent_id === intent.id)
    const none = { outcome: null, status: null, response_bytes: null, response_digest: null }
    return this.#tables.intent.map((intent): Row => ({
      ...none,
      certainty: null,
      remote_pks: null,
      ...about('result', intent),
      ...about('effect', intent),
      ...intent,
    }))
  }

  /** The journal reads the executor and `supportedStates` make. */
  routes(): Route[] {
    return [
      {
        match: /from "executor_supported_intent" left join "executor_supported_effect"/,
        // The check before a create names its effect; the state read takes the run's every one.
        reply: (values, text) =>
          select(
            text,
            this.#joined().filter(
              (row) =>
                row.kind === 'create' &&
                (!text.includes('"operation_key" = ') || values.includes(row.operation_key)),
            ),
          ),
      },
      {
        // `selectOpenWrites`: one operation's writes with no result.
        match: /from "executor_supported_intent" left join .*"intent_id" is null/,
        reply: ([, operationKey], text) =>
          select(
            text,
            this.#joined().filter(
              (row) =>
                row.kind === 'create' && row.operation_key === operationKey && row.outcome === null,
            ),
          ),
      },
      {
        // `selectPreviousSupportedIntents`: one operation's intents of one kind.
        match: /from "executor_supported_intent" where/,
        reply: ([, operationKey, kind], text) =>
          select(
            text,
            this.#tables.intent.filter(
              (row) => row.operation_key === operationKey && row.kind === kind,
            ),
          ),
      },
      {
        match: /from "executor_supported_intent" inner join .*"status" = /,
        reply: (_values, text) =>
          select(
            text,
            this.#joined().filter((row) => row.kind !== 'create' && row.status === 404),
          ),
      },
      {
        // `selectScanReplies`: every read with a result.
        match: /from "executor_supported_intent" inner join/,
        reply: (_values, text) =>
          select(
            text,
            this.#joined().filter((row) => row.kind === 'read' && row.outcome !== null),
          ),
      },
      {
        match: 'from "executor_supported_conflict"',
        reply: (_values, text) => {
          const read = (conflict: Row) =>
            this.#joined().find((row) => row.id === conflict.intent_id)
          return select(
            text,
            this.#tables.conflict.map((row) => ({ ...read(row), ...row })),
          )
        },
      },
      {
        match: /from "executor_supported_assessment" where/,
        reply: (_values, text) => select(text, this.#tables.assessment),
      },
      {
        // `selectSupportedRecoveryKinds`: the run's selections of the given IDs.
        match: 'from "executor_supported_recovery" where',
        reply: (values, text) =>
          select(
            text,
            this.#recoveries
              .filter(({ id }) => values.includes(id))
              .map(({ operationKey, kind }) => ({ operation_key: operationKey, kind })),
          ),
      },
      // Link intents and their receipts, which this journal never holds.
      { match: /from "executor_supported_(intent|assessment)"/, reply: () => [] },
    ]
  }
}

/** The rows `loadRun` and `lockRun` check a run against; both refuse any that disagree. */
function authorityRoutes(plan: EffectsPlan): Route[] {
  const planBytes = Buffer.from(canonical(plan))
  const planDigest = sha256(planBytes)
  const payload = Buffer.from(
    canonical({ runId: RUN, approvalId: APPROVAL, planDigest: planDigest.toString('hex') }),
  )
  const run: Row = {
    id: APPROVAL,
    preparation_id: APPROVAL,
    actor_id: ACTOR,
    deployment_id: plan.deploymentId,
    target_id: plan.targetId,
    context_id: plan.contextId,
    source_id: plan.sourceId,
    original_key: plan.originalSourceKey,
    plan_bytes: planBytes,
    plan_digest: planDigest,
    command_id: COMMAND,
    payload_bytes: payload,
    payload_digest: sha256(payload),
    handler_version: plan.build,
    target_context_id: plan.contextId,
    kind: 'apply',
    workflow_id: `stock:${RUN}`,
    queue_name: 'bench-apply',
  }
  const deployment = {
    id: plan.deploymentId,
    epoch: plan.epoch,
    target_id: plan.targetId,
    context_id: plan.contextId,
    current_context_id: plan.contextId,
    build: plan.build,
    continuity: plan.continuity,
    capability: plan.capability,
    profile: 'owned-disposable',
  }
  const operations = plan.operations.map((operation) => {
    const bytes = Buffer.from(canonical(operation))
    return {
      operation_key: operation.operationKey,
      contribution_key: operation.contributionKey,
      original_key: plan.originalSourceKey,
      target_id: plan.targetId,
      request_bytes: bytes,
      request_digest: sha256(bytes),
    }
  })
  const indexed = indexedSupportedOperations(plan).map(({ key, subject, kind, spec }) => {
    const bytes = Buffer.from(canonical(spec))
    return {
      run_id: RUN,
      operation_key: key,
      part_subject_id: subject,
      kind,
      spec_bytes: bytes,
      spec_digest: sha256(bytes),
    }
  })
  const pins = plan.evidence.map((version) => ({
    id: version.versionId,
    evidence_id: version.evidenceId,
    kind: version.kind,
    blob_digest: Buffer.from(version.blobDigest, 'hex'),
    byte_size: version.byteSize,
    media_type: version.mediaType,
    source_version_id: null,
    recipe_digest: null,
  }))
  const transfers = (plan.gapsFills ?? []).flatMap((fill) =>
    fill.kind === 'datasheet'
      ? [
          {
            run_id: RUN,
            operation_key: plan.effects.find((effect) => effect.kind === 'datasheet_fill')!
              .operationKey,
            artifact_key: fill.artifactKey,
          },
        ]
      : [],
  )
  const held: readonly [Route['match'], Row[]][] = [
    ['from "executor_run" inner join', [run]],
    [/from "executor_run" where .* for update/, [{ id: RUN }]],
    [/from "target" where .* for update/, [{ id: plan.targetId }]],
    ['from "executor_guard"', [{ active_run: RUN }]],
    ['from "executor_operation"', operations],
    ['from "executor_supported_operation"', indexed],
    ['from "executor_part_transfer"', transfers],
    // The earlier executor's stock uploads: a run of these plans has none.
    [/from "executor_attachment(_intent|_verification)?"/, []],
  ]
  return [
    { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
    { match: 'FROM executor_deployment d JOIN target', reply: () => [deployment] },
    { match: 'FROM public.media_approval_pin', reply: () => pins },
    { match: 'from "executor_cancel"', reply: () => [[null]] },
    ...held.map(([match, rows]): Route => ({
      match,
      reply: (_values, text) => select(text, rows),
    })),
  ]
}

/** A pool that answers only the state reads of a run of `plan` whose journal holds `journalled`. */
export function fakeJournal(plan: EffectsPlan, journalled: Journalled = {}) {
  return fakePool(new FakeJournal(plan, journalled).routes())
}

/** A pool holding one approved, uncancelled run of `plan`, for the code that journals requests. */
export function fakeJournalledRun(plan: EffectsPlan) {
  const journal = new FakeJournal(plan)
  const insert: Route = {
    match: /^insert into "executor_supported_/,
    reply: (values, text) => {
      const table = /^insert into "executor_supported_(\w+)"/.exec(text)![1] as JournalTable
      journal.insert(table, inserted(text, values))
      return []
    },
  }
  return {
    ...fakePool([insert, ...authorityRoutes(plan), ...journal.routes()]),
    /** The rows of one journal table, oldest first. */
    rowsOf: (table: JournalTable) => journal.rows(table),
  }
}
