import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { journalResponse } from '#/execution/journal-response.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { indexedSupportedOperations } from '#/execution/effects/effects-index.service.ts'

/** The run, approval, actor and command every fake run uses. */
export const RUN = '00000000-0000-4000-8000-000000000801'
const APPROVAL = '00000000-0000-4000-8000-000000000802'
const COMMAND = '00000000-0000-4000-8000-000000000803'
export const ACTOR = '00000000-0000-4000-8000-000000000804'

type Row = Record<string, unknown>

/** What the journal already holds. Each reply is kept as the executor keeps it. */
export interface Journalled {
  /** Writes sent, oldest first. */
  creates?: {
    intentId: string
    operationKey: string
    certainty: 'none' | 'unknown' | 'confirmed'
    remotePks: string[]
    /** Null when the reply was lost. */
    reply: { status: number; body: unknown } | null
  }[]
  /** Reads and checks that InvenTree answered 404. */
  missing?: {
    request: unknown
    body: unknown
    /** Digests that no longer fit what the journal kept, or none. */
    corrupt?: { request_digest?: Buffer; response_digest?: Buffer | null }
  }[]
  conflicts?: { operationKey: string; reason: string }[]
}

const bytesOf = (value: unknown) => Buffer.from(JSON.stringify(value))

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

/** The inserted values by column, without the ones the database fills in. */
function inserted(text: string, values: readonly unknown[]): Row {
  const [, columns, given] = /\(([^)]*)\) values \(([^)]*)\)/.exec(text)!
  const slots = given.split(', ')
  return Object.fromEntries(
    columns.split(', ').flatMap((column, index) => {
      const slot = /^\$(\d+)$/.exec(slots[index])
      return slot ? [[column.replaceAll('"', ''), values[Number(slot[1]) - 1]]] : []
    }),
  )
}

/** The reads `supportedStates` and `provenDeleted` derive a run's state from. */
function journalRoutes({ creates = [], missing = [], conflicts = [] }: Journalled): Route[] {
  const attempts = creates.map(({ intentId, operationKey, certainty, remotePks, reply }) => {
    const kept = journalResponse(reply && bytesOf(reply.body))
    return {
      id: intentId,
      operation_key: operationKey,
      certainty,
      remote_pks: remotePks,
      outcome: reply ? 'response' : 'transport_loss',
      status: reply?.status ?? null,
      response_bytes: kept.responseBytes,
      response_digest: kept.responseDigest,
    }
  })
  const replies = missing.map(({ request, body, corrupt }) => {
    const requestBytes = bytesOf(request)
    const kept = journalResponse(bytesOf(body))
    return {
      request_bytes: requestBytes,
      request_digest: sha256(requestBytes),
      status: 404,
      response_bytes: kept.responseBytes,
      response_digest: kept.responseDigest,
      ...corrupt,
    }
  })
  return [
    {
      match: /from "executor_supported_intent" left join "executor_supported_effect"/,
      reply: (values, text) =>
        // The check before a create names its effect; the state read takes the run's every one.
        select(
          text,
          attempts.filter(
            (row) => !text.includes('"operation_key" = ') || values.includes(row.operation_key),
          ),
        ),
    },
    {
      match: /from "executor_supported_intent" inner join .*"status" = /,
      reply: (_values, text) => select(text, replies),
    },
    {
      match: 'from "executor_supported_conflict"',
      reply: (_values, text) =>
        select(
          text,
          conflicts.map(({ operationKey, reason }) => ({
            operation_key: operationKey,
            reason,
            response_bytes: null,
            kind: 'verify',
          })),
        ),
    },
    // No link intent, key scan or earlier inspection: the runs these fakes hold have none.
    { match: /from "executor_supported_(intent|assessment)"/, reply: () => [] },
  ]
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
    { match: /^(BEGIN|COMMIT)$/, reply: () => [] },
    { match: 'FROM executor_deployment d JOIN target', reply: () => [deployment] },
    { match: 'FROM public.media_approval_pin', reply: () => pins },
    { match: 'from "executor_cancel"', reply: () => [[null]] },
    ...held.map(([match, rows]): Route => ({
      match,
      reply: (_values, text) => select(text, rows),
    })),
  ]
}

/** A pool that answers only the state reads of a run whose journal holds `journalled`. */
export function fakeJournal(journalled: Journalled) {
  return fakePool(journalRoutes(journalled))
}

/**
 * A pool holding one approved, uncancelled run of `plan`, for the code that journals requests. It
 * keeps what is inserted in `written` and doesn't add it to later reads, so it suits only a path
 * whose own writes don't change the state it reads next.
 */
export function fakeJournalledRun(plan: EffectsPlan, journalled: Journalled = {}) {
  const written: { table: string; row: Row }[] = []
  const insert: Route = {
    match: /^insert into "/,
    reply: (values, text) => {
      written.push({ table: /^insert into "(\w+)"/.exec(text)![1], row: inserted(text, values) })
      return []
    },
  }
  const fake = fakePool([insert, ...authorityRoutes(plan), ...journalRoutes(journalled)])
  return {
    ...fake,
    /** The rows written to one table, oldest first. */
    rowsOf: (table: string) =>
      written.filter((entry) => entry.table === table).map(({ row }) => row),
  }
}
