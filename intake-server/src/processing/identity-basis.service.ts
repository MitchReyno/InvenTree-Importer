import type { PoolClient } from 'pg'

import { insertIdentityBasis, selectFailingProposals } from './inputs.repository.ts'

/**
 * Keeps the lots a `/7` identity rests on as it saw them, its own and each whose observation set
 * it cites, for the claim and Review gate to compare.
 */
export async function recordIdentityBasis(
  client: PoolClient,
  batchId: string,
  lotId: string,
  proposalId: string,
  citedLots: readonly string[],
) {
  await insertIdentityBasis(client, lotId, proposalId, batchId, citedLots)
}

type Scope =
  { batchId: string; proposalIds?: readonly string[] } | { proposalIds: readonly string[] }

/**
 * For each proposal in scope, which of the proposals it rests on, itself included and at any
 * depth through `proposal` sources, fail: their kept lot no longer matches Capture, or an
 * observation or observation set they cite moved on, or, with `withStale`, the proposal itself
 * has a stale row.
 * A read only; nothing is written.
 */
async function failing(client: PoolClient, scope: Scope, withStale: boolean) {
  const batchId = 'batchId' in scope ? scope.batchId : null
  const proposalIds = scope.proposalIds ? [...scope.proposalIds] : null
  const rows = await selectFailingProposals(client, batchId, proposalIds, withStale)
  return rows.rows
}

/**
 * The proposals in scope that rest, themselves or through what they rely on, on an identity
 * whose kept lot or citations no longer match Capture. Stale rows are written for every change
 * path known; this catches any they miss. A read only.
 */
export async function onBrokenBasis(client: PoolClient, scope: Scope) {
  return new Set((await failing(client, scope, false)).map((row) => row.root))
}

/**
 * The named proposals that are not current: with a stale row of their own (a stale row further
 * down reaches them through its write's cascade), or resting at any depth on a broken basis.
 * A read only, so a read-only transaction may ask it.
 */
export async function notCurrent(client: PoolClient, proposalIds: readonly string[]) {
  return new Set((await failing(client, { proposalIds }, true)).map((row) => row.root))
}

/** The identities whose own basis no longer holds, among those the given proposals rest on. */
export async function brokenBases(client: PoolClient, proposalIds: readonly string[]) {
  const rows = await failing(client, { proposalIds }, false)
  return [...new Set(rows.map((row) => row.id))].sort()
}
