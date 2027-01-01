import type { Pool, PoolClient } from 'pg'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { decodeExecutablePlan, type ExecutablePlan } from './media-plan.ts'
import { isEffectsPlan } from './effects/effects-plan.ts'
import { supportedStates, type SupportedState } from './effects/effects-state.service.ts'
import { neverMade, receivedNothing } from './effects/state-rules.ts'
import { selectSourceGuardOwner } from './guards.repository.ts'
import { selectRunPlan } from './runs.repository.ts'
import { journalledStock } from './stock-outcome.service.ts'
import {
  selectLotClaims,
  selectPartClaims,
  selectRecordClaims,
  selectRecordClaimsOfKind,
  selectUploadClaims,
  type ClaimRow,
  type ClaimSource,
  type LotClaimRow,
  type PartClaimRow,
  type RecordClaimRow,
  type UploadClaimRow,
} from './claims.repository.ts'
import { StoredDataDamaged } from '#/errors/stored-data-fault.ts'

export type { ClaimSource } from './claims.repository.ts'

/**
 * What became of a claimed step. `gone` was sent and no later run may repeat it, though its record
 * can't be used: that, or what it was on, was deleted, or it may be there unproven. `waiting` was never sent and still can be.
 */
export type ClaimOutcome = 'made' | 'gone' | 'kept' | 'unknown' | 'waiting' | 'not_made'

export interface Claim<Row extends ClaimRow = ClaimRow> {
  row: Row
  runId: string
  operationKey: string
  /** Whether no other run may make what this one claims. */
  live: boolean
  outcome: ClaimOutcome
  /** The step as its run's journal has it, or null for a plan from before effects plans. */
  state: SupportedState | null
  plan: ExecutablePlan
  /** Every step of its run, empty for a plan from before effects plans. */
  states: readonly SupportedState[]
}

/** Every claim on one key, oldest first. Only the last can be live. */
export interface ClaimChain<Row extends ClaimRow = ClaimRow> {
  claims: Claim<Row>[]
  live: Claim<Row> | null
  last: Claim<Row>
}

interface ClaimedRun {
  plan: ExecutablePlan
  /** Null for a plan from before effects plans, whose claims are never released. */
  states: SupportedState[] | null
  /** The run may still write: it holds its source, or it doesn't know what became of a step. */
  held: boolean
}

/** What became of one step of a run, claimed or not. */
export function outcomeOf(state: SupportedState): ClaimOutcome {
  if (state.certainty === 'unknown') {
    return 'unknown'
  }
  if (state.conflict === 'record_kept_as_found') {
    return 'kept'
  }
  if (state.certainty === 'confirmed') {
    return state.recordDeleted ? 'gone' : 'made'
  }
  if (neverMade(state)) {
    return 'not_made'
  }
  // A step sent and then settled by any other conflict: what it wrote was deleted, or may be there.
  return state.conflict ? 'gone' : 'waiting'
}

/** Puts the claims on one key in order, by the run each follows. */
function inOrder<Row extends ClaimRow>(rows: readonly Row[]) {
  const ordered: Row[] = []
  let next = rows.find((row) => row.replacesRunId === null)
  while (next) {
    const { runId } = next
    ordered.push(next)
    next = rows.find((row) => row.replacesRunId === runId)
  }
  if (ordered.length !== rows.length) {
    throw new DecodeError('claim_history_invalid')
  }
  return ordered
}

/**
 * Reads what a source's runs claim, and which claims are live (design D12 of
 * `bi-043-import-parity-with-cli`). It is the only reader that decides: a claim is live until its
 * run is over and certainly never made what it claims, whatever later became of what it did make.
 * Nothing about a release is stored.
 *
 * Each run is read once, so use one reader within one transaction and no longer. A reader that
 * goes on to write must hold the source's guard, which every writer of those journals holds.
 */
export function claimsReader(client: Pool | PoolClient) {
  const runs = new Map<string, ClaimedRun>()

  async function readRun(row: ClaimRow): Promise<ClaimedRun> {
    const known = runs.get(row.runId)
    if (known) {
      return known
    }
    const [approved] = await selectRunPlan(client, row.runId)
    if (!approved) {
      throw new StoredDataDamaged('run_authority_missing')
    }
    const plan = decodeExecutablePlan(approved.bytes, approved.digest)
    const states = isEffectsPlan(plan) ? await supportedStates(client, row.runId, plan) : null
    const [guard] = await selectSourceGuardOwner(client, row)
    const run = {
      plan,
      states,
      held:
        guard?.activeRun === row.runId ||
        Boolean(states?.some((state) => state.certainty === 'unknown')),
    }
    runs.set(row.runId, run)
    return run
  }

  async function earlierOutcome(row: ClaimRow, plan: ExecutablePlan): Promise<ClaimOutcome> {
    const lines = await journalledStock(client, row.runId, plan)
    const line = lines.find((item) => item.operationKey === row.operationKey)
    if (line?.certainty === 'confirmed') {
      return 'made'
    }
    return line?.certainty === 'unknown' ? 'unknown' : 'waiting'
  }

  async function readClaim<Row extends ClaimRow>(row: Row, isLast: boolean): Promise<Claim<Row>> {
    const run = await readRun(row)
    const { runId, operationKey } = row
    const named = { row, runId, operationKey, plan: run.plan, states: run.states ?? [] }
    if (!run.states) {
      return { ...named, live: true, state: null, outcome: await earlierOutcome(row, run.plan) }
    }
    const state = run.states.find((item) => item.operationKey === row.operationKey)
    if (!state) {
      throw new DecodeError('claim_history_invalid')
    }
    const released = neverMade(state)
    // A claim is followed only once released, and its run may since be recovering another step.
    const live = isLast ? run.held || !released : !released
    return { ...named, live, state, outcome: outcomeOf(state) }
  }

  async function chain<Row extends ClaimRow>(rows: readonly Row[]): Promise<ClaimChain<Row>> {
    const ordered = inOrder(rows)
    const claims: Claim<Row>[] = []
    for (const [index, row] of ordered.entries()) {
      claims.push(await readClaim(row, index === ordered.length - 1))
    }
    const last = claims.at(-1)!
    if (claims.some((claim) => claim.live && claim !== last)) {
      throw new DecodeError('claim_history_invalid')
    }
    return { claims, live: last.live ? last : null, last }
  }

  async function chains<Row extends ClaimRow>(rows: readonly Row[], keyOf: (row: Row) => string) {
    const found = new Map<string, ClaimChain<Row>>()
    for (const key of new Set(rows.map(keyOf))) {
      found.set(key, await chain(rows.filter((row) => keyOf(row) === key)))
    }
    return found
  }

  return {
    /** The claims on each of these lots that has any, by contribution key. */
    async lots(targetId: string, contributionKeys: readonly string[]) {
      const rows = contributionKeys.length
        ? await selectLotClaims(client, targetId, contributionKeys)
        : []
      return chains<LotClaimRow>(rows, (row) => row.contributionKey)
    },
    /** The claims on a lot when a run besides this one has any, so a first round reads no journal. */
    async lotOfOthers(targetId: string, contributionKey: string, runId: string) {
      const rows = await selectLotClaims(client, targetId, [contributionKey])
      return rows.some((row) => row.runId !== runId) ? chain<LotClaimRow>(rows) : null
    },
    async part(source: ClaimSource, subjectId: string): Promise<ClaimChain<PartClaimRow> | null> {
      const rows = await selectPartClaims(client, source, [subjectId])
      return rows.length ? chain(rows) : null
    },
    async record(source: ClaimSource, draftId: string): Promise<ClaimChain<RecordClaimRow> | null> {
      const rows = await selectRecordClaims(client, source, [draftId])
      return rows.length ? chain(rows) : null
    },
    /** The claims on each of these new Parts that has any, by subject. */
    async parts(source: ClaimSource, subjectIds: readonly string[]) {
      const rows = subjectIds.length ? await selectPartClaims(client, source, subjectIds) : []
      return chains<PartClaimRow>(rows, (row) => row.partSubjectId)
    },
    /** The claims on each of these drafts that has any, by draft. */
    async records(source: ClaimSource, draftIds: readonly string[]) {
      const rows = draftIds.length ? await selectRecordClaims(client, source, draftIds) : []
      return chains<RecordClaimRow>(rows, (row) => row.draftId)
    },
    /** The claims on each purchase order this source's rounds made, or tried to, by draft. */
    async orders(source: ClaimSource) {
      const rows = await selectRecordClaimsOfKind(client, source, 'purchase_order')
      return chains<RecordClaimRow>(rows, (row) => row.draftId)
    },
    /** The claims to upload this file, one chain for each Part and retained version, by its key. */
    async uploads(source: ClaimSource, blobDigest: string) {
      const rows = await selectUploadClaims(client, source, blobDigest)
      return chains<UploadClaimRow>(rows, uploadClaimKey)
    },
  }
}

/**
 * The runs of one key that made nothing by the operator's word, or sent a receive that was then
 * found to have made nothing, so what they sent may turn up.
 */
export function saidNotMade<Row extends ClaimRow>({ claims }: ClaimChain<Row>) {
  return claims.filter(
    ({ state }) =>
      state?.conflict === 'create_not_made' ||
      (state !== null && state.createIntentId !== null && receivedNothing(state)),
  )
}

export type ClaimsReader = ReturnType<typeof claimsReader>

export function uploadClaimKey(
  row: Pick<UploadClaimRow, 'partSubjectId' | 'destinationKey' | 'versionId'>,
) {
  return canonical([row.partSubjectId, row.destinationKey, row.versionId])
}
