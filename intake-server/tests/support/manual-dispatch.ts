import { assert } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import type { ManualFixture } from './manual.ts'
import type { Pool } from 'pg'
import {
  attemptManualDispatch,
  settleRevokedDispatches,
  type AttemptOptions,
} from '#/review/runner/runner.service.ts'
import type { WriterWait } from '#/review/runner/dispatch-wait.ts'
import { applyInProcess } from './in-process-apply.ts'
import { barrier } from './test-barrier.ts'

// A started run's dispatch and the runner's attempts at it. The owned fixture has no designated
// writer, so each attempt is given the writer check's outcome as `requireDesignatedWriter`
// reports it (`tests/execution/designation.functional.test.ts`).

export type Check = 'ok' | WriterWait

/** The writer check, passing or failing as scripted, after `during` runs. */
export function writer(outcome: Check, during?: () => Promise<void>) {
  return async () => {
    await during?.()
    if (outcome !== 'ok') {
      throw new Error(outcome, { cause: new Error('fetch failed') })
    }
  }
}

export async function readRun(fixture: ManualFixture, runId: string) {
  const result = await fixture.http(`/runs/${runId}`)
  assert.strictEqual(result.status, 200, JSON.stringify(result.value))
  return result.value as ManualRunDto
}

type Capture = Awaited<ReturnType<ManualFixture['seedCapture']>>

/** What a round approves: by default the first lot of a fresh capture. */
interface Approved {
  capture?: Capture
  lots?: ('a' | 'b')[]
}

/** An approved run, not yet queued. */
async function approvedRun(fixture: ManualFixture, { capture, lots = ['a'] }: Approved = {}) {
  capture ??= await fixture.seedCapture()
  const scope = {
    expected_batch_revision: capture.batch.revision,
    selected_lot_ids: lots.map((lot) => capture[lot].id),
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
export async function newestDispatch(fixture: ManualFixture, runId: string) {
  const command = (
    await fixture.db.pool.query(
      'SELECT d.id,c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
      [runId],
    )
  ).rows[0]
  return {
    runId,
    dispatchId: command.id as string,
    workflowId: command.workflow_id as string,
    payload: JSON.parse(command.payload_bytes.toString('utf8')) as unknown,
    served: (await fixture.fake.records()).length,
  }
}

/** An approved and started run, and what the fake has served so far. */
export async function startedDispatch(fixture: ManualFixture, approved?: Approved) {
  const { runId } = await approvedRun(fixture, approved)
  return startRun(fixture, runId)
}

/** Starts an approved run, as the operator's Add does. */
export async function startRun(fixture: ManualFixture, runId: string) {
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
export async function recoveryDispatch(fixture: ManualFixture) {
  const { runId, lotId } = await approvedRun(fixture)
  await requestCancel(fixture, runId)
  await selectRecovery(fixture, runId, lotId)
  return { ...(await newestDispatch(fixture, runId)), lotId }
}

/** Selects the run's untouched stock line for recovery again: a new recovery dispatch. */
export async function selectRecovery(fixture: ManualFixture, runId: string, lotId: string) {
  const resumed = await fixture.http(`/runs/${runId}/recover`, {
    expected_run_revision: (await readRun(fixture, runId)).revision,
    effect_keys: [lotId],
  })
  assert.strictEqual(resumed.status, 200, JSON.stringify(resumed.value))
  return newestDispatch(fixture, runId)
}

/**
 * One pass of the runner's loop over cancelled runs, which has listed its candidates when this
 * resolves and decides them only in `finish`: the loop runs beside the worker (`runner-main.ts`),
 * so a dispatch it listed as queued can be claimed before it is decided.
 */
export async function listedPass(fixture: ManualFixture) {
  const { pool } = fixture.runner
  const listed = barrier()
  const resumed = barrier()
  const connect = async () => {
    listed.resolve()
    await resumed.promise
    return pool.connect()
  }
  const query = (...given: Parameters<Pool['query']>) => pool.query(...given)
  const waiting = new Proxy(pool, {
    get: (target, name) =>
      name === 'connect' ? connect : name === 'query' ? query : Reflect.get(target, name, target),
  })
  const settled = settleRevokedDispatches(waiting, fixture.runnerConfig)
  // A pass that lists nothing ends without connecting.
  await Promise.race([listed.promise, settled])
  const finish = () => {
    resumed.resolve()
    return settled
  }
  return { finish }
}

export type StartedDispatch = Awaited<ReturnType<typeof startedDispatch>>

/** What an operator can choose for a barcode link whose reply was lost. */
export type LinkChoice = 'resend_link' | 'settle_without_link'

/** The run's barcode link, as the run reports it. */
export async function linkEffect(fixture: ManualFixture, runId: string) {
  const links = (await readRun(fixture, runId)).supported_effects!.filter(
    (effect) => effect.kind === 'link_stock_barcode',
  )
  assert.strictEqual(links.length, 1)
  return links[0]
}

/** Chooses the link recovery the run offers, which must be `choice`, as the round's button does. */
export async function chooseLink(fixture: ManualFixture, runId: string, choice: LinkChoice) {
  const link = await linkEffect(fixture, runId)
  assert.strictEqual(link.recovery_action, choice)
  return chooseEffect(fixture, runId, link)
}

/** Chooses the recovery the run offers for one effect, as the round's button does. */
export async function chooseEffect(
  fixture: ManualFixture,
  runId: string,
  effect: { operation_key: string; recovery_action?: string | null },
) {
  const keys = effect.recovery_action === 'verify_effect' ? 'assessment_keys' : 'effect_keys'
  const chosen = await fixture.http(`/runs/${runId}/recover`, {
    expected_run_revision: (await readRun(fixture, runId)).revision,
    [keys]: [effect.operation_key],
  })
  assert.strictEqual(chosen.status, 200, JSON.stringify(chosen.value))
  return newestDispatch(fixture, runId)
}

/** The recoveries a dispatch selects: none for a start. */
export function selectedRecoveries(dispatch: StartedDispatch) {
  return (dispatch.payload as { recoveryIds?: string[] }).recoveryIds ?? []
}

/** Applies a queued dispatch and settles it as the runner does, with no child process. */
async function applyDispatch(fixture: ManualFixture, dispatch: StartedDispatch) {
  const move = (from: string, to: string) =>
    fixture.db.pool.query('UPDATE manual_dispatch SET state=$3 WHERE run_id=$1 AND state=$2', [
      dispatch.runId,
      from,
      to,
    ])
  await move('queued', 'running')
  await applyInProcess(fixture, dispatch.runId, { recoveryIds: selectedRecoveries(dispatch) })
  await move('running', 'finished')
}

/**
 * A run whose link reply was lost and whose read-back found no owner, with `choice` queued.
 * The settle is offered once the one resend was lost too. No lost link ever lands.
 */
export async function linkDispatch(fixture: ManualFixture, choice: LinkChoice) {
  const started = await startedDispatch(fixture)
  await fixture.fake.fault('link_deferred')
  await applyDispatch(fixture, started)
  if (choice === 'settle_without_link') {
    await applyDispatch(fixture, await chooseLink(fixture, started.runId, 'resend_link'))
  }
  await fixture.fake.fault('')
  await fixture.fake.dropDeferredLinks()
  return chooseLink(fixture, started.runId, choice)
}

export function attemptDispatch(
  fixture: ManualFixture,
  dispatch: StartedDispatch,
  checkWriter: () => Promise<void>,
  pool = fixture.runner.pool,
  options: Omit<AttemptOptions, 'checkWriter'> = {},
) {
  return attemptManualDispatch(pool, fixture.runnerConfig, dispatch.workflowId, dispatch.payload, {
    checkWriter,
    ...options,
  })
}

/** The run's only dispatch. */
export async function dispatchRow(fixture: ManualFixture, runId: string) {
  const rows = await dispatchRows(fixture, runId)
  assert.strictEqual(rows.length, 1)
  return rows[0]
}

/** The run's dispatches, oldest first. */
export async function dispatchRows(fixture: ManualFixture, runId: string) {
  const rows = await fixture.db.pool.query(
    'SELECT state,safe_code FROM manual_dispatch WHERE run_id=$1 ORDER BY sequence',
    [runId],
  )
  return rows.rows as { state: string; safe_code: string | null }[]
}

/** Whether an apply child's host claim is held: `ExternalGate.claim`'s `writer` directory. */
export function hostClaimed(fixture: ManualFixture) {
  return existsSync(join(fixture.runnerConfig.gateRoot, 'writer'))
}

/** Requests the fake has served since the dispatch was queued, by method and path. */
export async function sentSince(fixture: ManualFixture, dispatch: StartedDispatch) {
  return (await fixture.fake.records())
    .slice(dispatch.served)
    .map((row) => `${row.method} ${row.path}`)
}

export async function guardHolder(fixture: ManualFixture, runId: string) {
  const rows = await fixture.db.pool.query(
    'SELECT count(*)::int AS held FROM executor_guard WHERE active_run=$1',
    [runId],
  )
  return rows.rows[0].held as number
}

export async function requestCancel(fixture: ManualFixture, runId: string) {
  const cancelled = await fixture.http(`/runs/${runId}/cancel`, {
    expected_run_revision: (await readRun(fixture, runId)).revision,
  })
  assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
}
