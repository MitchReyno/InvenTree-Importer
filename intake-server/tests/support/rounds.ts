import { assert } from 'vitest'
import type { ManualPreviewDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { decodeEffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  selectSupportedRecovery,
  type RecoverySelection,
} from '#/execution/effects/effects-recovery.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { answerUnknowns } from './create-answers.ts'
import { applyInProcess, type InProcessApply } from './in-process-apply.ts'
import { approve } from './batch-routes.ts'
import type { ManualFixture } from './manual.ts'

/** A currency InvenTree doesn't offer, so it refuses the stock priced in it (`stock_create_currency_unsupported.json`). */
export const REFUSED_PRICE = { mode: 'set', value: { amount: '1', currency: 'XAU' } } as const
export const TAKEN_PRICE = { mode: 'set', value: { amount: '1', currency: 'AUD' } } as const

/** Approves what a preparation shows, over HTTP. */
export const approveOf = (fixture: ManualFixture) => (preview: ManualPreviewDto) =>
  approve(fixture, preview)

/** Import rounds of a batch, prepared and approved over HTTP and applied in this process. */
export function importRounds(
  fixture: ManualFixture,
  {
    prepared,
    approve,
  }: {
    prepared: (lots?: string[]) => Promise<ManualPreviewDto>
    approve: (preview: ManualPreviewDto) => ReturnType<ManualFixture['http']>
  },
) {
  const { pool } = fixture.db
  const states = async (runId: string) => {
    const { rows } = await pool.query(
      `SELECT a.plan_bytes, a.plan_digest FROM executor_run r
       JOIN executor_approval a ON a.id = r.approval_id WHERE r.id = $1`,
      [runId],
    )
    return supportedStates(pool, runId, decodeEffectsPlan(rows[0].plan_bytes, rows[0].plan_digest))
  }
  const run = {
    states,
    apply: (runId: string, options?: InProcessApply) => applyInProcess(fixture, runId, options),
    recover: (runId: string, key: string, kind: RecoverySelection) =>
      transaction(pool, (client) =>
        selectSupportedRecovery(client, runId, key, fixture.identity.actor, kind),
      ),
  }
  const approved = async (preview: ManualPreviewDto) => {
    const { status, value } = await approve(preview)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value.run_id as string
  }
  /** Prepares, approves and applies a round of these lots, and gives what became of each step. */
  const round = async (lots?: string[], options?: InProcessApply) => {
    const runId = await approved(await prepared(lots))
    const result = await run.apply(runId, options)
    return { runId, result, states: await states(runId) }
  }
  /** A round whose creates of `fault` got no answer, and which made nothing by the operator's word. */
  const saidNotMade = async (fault: string, lots?: string[]) => {
    await fixture.fake.fault(fault)
    const { runId } = await round(lots)
    await fixture.fake.fault('none')
    await answerUnknowns(run, runId)
    return { runId, states: await states(runId) }
  }
  return { ...run, approved, round, saidNotMade }
}
