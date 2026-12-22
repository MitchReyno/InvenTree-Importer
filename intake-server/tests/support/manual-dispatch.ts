import { assert } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import type { manualFixture } from './manual.ts'
import { attemptManualDispatch } from '#/review/runner/runner.service.ts'

// A started run's dispatch and the runner's attempts at it. The owned fixture has no designated
// writer, so each attempt is given the writer check's outcome as `requireDesignatedWriter`
// reports it (`tests/execution/designation.functional.test.ts`).

export type Fixture = Awaited<ReturnType<typeof manualFixture>>
export type Check = 'ok' | 'writer_identity_changed' | 'writer_identity_unreadable'

/** The writer check, passing or failing as scripted, after `during` runs. */
export function writer(outcome: Check, during?: () => Promise<void>) {
  return async () => {
    await during?.()
    if (outcome === 'writer_identity_unreadable') {
      throw new Error(outcome, { cause: new Error('fetch failed') })
    }
    if (outcome === 'writer_identity_changed') {
      throw new Error(outcome)
    }
  }
}

export async function readRun(fixture: Fixture, runId: string) {
  const result = await fixture.http(`/runs/${runId}`)
  assert.strictEqual(result.status, 200, JSON.stringify(result.value))
  return result.value as ManualRunDto
}

/** An approved run of a fresh capture's first lot, not yet queued. */
async function approvedRun(fixture: Fixture) {
  const capture = await fixture.seedCapture()
  const scope = {
    expected_batch_revision: capture.batch.revision,
    selected_lot_ids: [capture.a.id],
  }
  assert.strictEqual(
    (await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)).status,
    200,
  )
  const prepared = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
  assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
  const preview = prepared.value.preparation as ManualPreviewDto
  const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
    preparation_id: preview.id,
    expected_plan_sha256: preview.plan_sha256,
    expected_review_fingerprint: preview.review_fingerprint,
    selected_lot_ids: preview.selected_lot_ids,
    expected_target_revision: preview.target_revision,
  })
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  return { runId: approved.value.run_id as string, lotId: capture.a.id }
}

/** The run's newest dispatch, as its workflow receives it, and what the fake has served so far. */
async function newestDispatch(fixture: Fixture, runId: string) {
  const command = (
    await fixture.db.pool.query(
      'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
      [runId],
    )
  ).rows[0]
  return {
    runId,
    workflowId: command.workflow_id as string,
    payload: JSON.parse(command.payload_bytes.toString('utf8')) as unknown,
    served: (await fixture.fake.records()).length,
  }
}

/** An approved and started run of a fresh capture, and what the fake has served so far. */
export async function startedDispatch(fixture: Fixture) {
  const { runId } = await approvedRun(fixture)
  const queued = await fixture.http(`/runs/${runId}/start`, {
    expected_run_revision: (await readRun(fixture, runId)).revision,
  })
  assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
  return newestDispatch(fixture, runId)
}

/**
 * A run cancelled before it started, then resumed: its untouched stock line selected for recovery
 * at the cancellation version then current, as the operator's Resume does.
 */
export async function recoveryDispatch(fixture: Fixture) {
  const { runId, lotId } = await approvedRun(fixture)
  await requestCancel(fixture, runId)
  await selectRecovery(fixture, runId, lotId)
  return { ...(await newestDispatch(fixture, runId)), lotId }
}

/** Selects the run's untouched stock line for recovery again: a new recovery dispatch. */
export async function selectRecovery(fixture: Fixture, runId: string, lotId: string) {
  const resumed = await fixture.http(`/runs/${runId}/recover`, {
    expected_run_revision: (await readRun(fixture, runId)).revision,
    operation_keys: [lotId],
  })
  assert.strictEqual(resumed.status, 200, JSON.stringify(resumed.value))
  return newestDispatch(fixture, runId)
}

export type StartedDispatch = Awaited<ReturnType<typeof startedDispatch>>

export function attemptDispatch(
  fixture: Fixture,
  dispatch: StartedDispatch,
  checkWriter: () => Promise<void>,
  pool = fixture.runner.pool,
  stopping = () => false,
) {
  return attemptManualDispatch(
    pool,
    fixture.runnerConfig,
    dispatch.workflowId,
    dispatch.payload,
    checkWriter,
    stopping,
  )
}

/** The run's only dispatch. */
export async function dispatchRow(fixture: Fixture, runId: string) {
  const rows = await dispatchRows(fixture, runId)
  assert.strictEqual(rows.length, 1)
  return rows[0]
}

/** The run's dispatches, oldest first. */
export async function dispatchRows(fixture: Fixture, runId: string) {
  const rows = await fixture.db.pool.query(
    'SELECT state,safe_code FROM manual_dispatch WHERE run_id=$1 ORDER BY sequence',
    [runId],
  )
  return rows.rows as { state: string; safe_code: string | null }[]
}

/** Whether an apply child's host claim is held: `ExternalGate.claim`'s `writer` directory. */
export function hostClaimed(fixture: Fixture) {
  return existsSync(join(fixture.runnerConfig.gateRoot, 'writer'))
}

/** Requests the fake has served since the dispatch was queued, by method and path. */
export async function sentSince(fixture: Fixture, dispatch: StartedDispatch) {
  return (await fixture.fake.records())
    .slice(dispatch.served)
    .map((row) => `${row.method} ${row.path}`)
}

export async function guardHolder(fixture: Fixture, runId: string) {
  const rows = await fixture.db.pool.query(
    'SELECT count(*)::int AS held FROM executor_guard WHERE active_run=$1',
    [runId],
  )
  return rows.rows[0].held as number
}

export async function requestCancel(fixture: Fixture, runId: string) {
  const cancelled = await fixture.http(`/runs/${runId}/cancel`, {
    expected_run_revision: (await readRun(fixture, runId)).revision,
  })
  assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
}
