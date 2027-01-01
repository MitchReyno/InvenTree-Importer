import { testId } from '@invimport/contracts/testing'
import { randomUUID } from 'node:crypto'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { snapshot } from '#/execution/authority.service.ts'
import { applySupportedEffects } from '#/execution/effects/effects-apply.service.ts'
import { retainSupportedIndex } from '#/execution/effects/effects-index.service.ts'
import {
  authorizeSupportedRequest,
  checkpointSupportedRequest,
  recordSupportedConflict,
  type SupportedJournalContext,
} from '#/execution/effects/effects-journal.service.ts'
import type { EffectOperation, EffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  selectSupportedRecovery,
  type RecoverySelection,
} from '#/execution/effects/effects-recovery.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { sha256 } from '#/digest.ts'
import { EXISTING_PART, fileBytes } from './effects-run-plan.ts'
import { ownedProfile } from './executor-run.ts'
import { approvedRows, fakeExecutor, RUN, type FakeExecutor } from './fake-executor.ts'
import { fakeInventory, type Instead } from './fake-inventory.ts'
import { newRecordsPlan, type EarlierRecords, type NewRecords } from './new-records-plan.ts'

/** A second run of the same source, approved after the first. */
export const LATER_RUN: typeof RUN = {
  ...RUN,
  runId: testId('a', 11),
  approvalId: testId('a', 12),
  commandId: testId('a', 13),
  preparationId: testId('a', 14),
}

/** The records a settled run of `newRecordsPlan` made, as a later plan of its source names them. */
export async function recordsOf(
  run: Pick<Awaited<ReturnType<typeof effectsRun>>, 'state' | 'states'>,
  { keys, transfer }: Pick<ReturnType<typeof newRecordsPlan>, 'keys' | 'transfer'>,
): Promise<EarlierRecords> {
  const made = async (key: string) => {
    const { remotePks, createIntentId } = await run.state(key)
    return { runId: RUN.runId, intentId: createIntentId!, pk: remotePks[0]! }
  }
  /** A plan that made only its Part has no other records. */
  const record = async (key: string) => {
    const planned = (await run.states()).some(({ operationKey }) => operationKey === key)
    return planned ? made(key) : null
  }
  const { artifactKey } = transfer
  return {
    part: await made(keys.createPart),
    location: await record(keys.createLocation),
    company: await record(keys.createCompany),
    file: { ...(await made(keys.file)), operationKey: keys.file, artifactKey },
  }
}

/** The bytes of whichever of the plans' files `digest` names. */
async function approvedFile(digest: string) {
  const files = [501, 502, 503].map(fileBytes)
  return files.find((bytes) => sha256(bytes).toString('hex') === digest) ?? files[0]!
}

/**
 * An approved run of an effects plan, indexed as approval leaves it, and the inventory it writes to.
 * `state` may hold the tables of a run of the plan, which are indexed already.
 */
export async function effectsRun(plan: EffectsPlan, instead?: Instead, state: FakeExecutor = {}) {
  const db = fakeExecutor({ ...state, plan })
  const { client, pool, tables } = db
  if (!tables.executor_supported_operation!.length) {
    await retainSupportedIndex(client, RUN.runId, plan)
  }
  const inventory = fakeInventory(plan, instead)
  const witnessed: { intentId: string; sent: number }[] = []
  const deps: ApplyDependencies = {
    pool,
    writer: { check: async () => undefined },
    gate: {
      requireClaim: async () => undefined,
      check: async () => undefined,
      witness: async (intentId) => {
        witnessed.push({ intentId, sent: inventory.writes().length })
      },
    },
    claimToken: randomUUID(),
    profile: {
      ...ownedProfile('http://127.0.0.1:4310', plan),
      effectsCapability: plan.capability as never,
    },
    stopped: () => false,
    mediaStore: { read: approvedFile } as unknown as ApplyDependencies['mediaStore'],
  }
  /** Runs `runId`, or only its `selected` recoveries, and reads what the journal then says. */
  const applyRun = (
    runId: string,
    runPlan: EffectsPlan,
    selected: string[] = [],
    changes: Partial<ApplyDependencies> = {},
    health = async () => undefined as void,
  ) =>
    applySupportedEffects(
      { ...deps, ...changes },
      runId,
      runPlan,
      selected,
      health,
      inventory.transport,
    )
  const states = () => supportedStates(pool, RUN.runId, plan)
  return {
    ...db,
    plan,
    inventory,
    witnessed,
    deps,
    context: { pool, runId: RUN.runId, plan, health: async () => undefined },
    apply: (selected?: string[], changes?: Partial<ApplyDependencies>) =>
      applyRun(RUN.runId, plan, selected, changes),
    applyRun,
    /** Approves another plan of the source, as its next run. */
    async approveLater(later: EffectsPlan) {
      for (const [table, rows] of Object.entries(approvedRows(later, LATER_RUN))) {
        tables[table]!.push(...rows)
      }
      tables.executor_guard![0]!.active_run = LATER_RUN.runId
      await retainSupportedIndex(client, LATER_RUN.runId, later)
    },
    recover: (key: string, kind: RecoverySelection) =>
      selectSupportedRecovery(client, RUN.runId, key, RUN.actorId, kind),
    states,
    state: async (key: string) =>
      (await states()).find(({ operationKey }) => operationKey === key)!,
    snapshot: () => snapshot(client, RUN.runId),
  }
}

/** An approved run of a plan that makes `records`. */
export async function newRecordsRun(
  records: NewRecords = {},
  instead?: Instead,
  state?: FakeExecutor,
) {
  const planned = newRecordsPlan(records)
  return { ...planned, ...(await effectsRun(planned.plan, instead, state)) }
}

/** Journals a datasheet fill that found a datasheet already on its Part, so sent nothing. */
export async function withholdDatasheet(context: SupportedJournalContext, step: EffectOperation) {
  const settle = (intentId: string, body: unknown) => {
    const reply = { status: 200, bytes: Buffer.from(JSON.stringify(body)) }
    const nothing = { pks: [], confirmed: false }
    return checkpointSupportedRequest(context, step, 'read', intentId, 'response', reply, nothing)
  }
  const part = { kind: 'get_part', pk: EXISTING_PART }
  const found = await authorizeSupportedRequest(context, step, 'read', part, undefined)
  await settle(found!.intentId, { pk: EXISTING_PART })
  const asked = { kind: 'list_part_attachments', part: EXISTING_PART, limit: '100', offset: '0' }
  const read = (await authorizeSupportedRequest(context, step, 'read', asked, undefined))!.intentId
  const file = { comment: 'Datasheet', attachment: '/media/other.pdf', link: null }
  const row = { pk: 1, model_type: 'part', model_id: Number(EXISTING_PART), ...file }
  const page = { count: 1, next: null, previous: null, results: [row] }
  await settle(read, page)
  await recordSupportedConflict(
    context.pool,
    context.runId,
    step.operationKey,
    read,
    'datasheet_present',
  )
}
