import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { gapsFillKey } from '#/execution/effects/stage-effects-scope.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartPlan } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { madeByEarlierRounds } from './earlier-rounds.service.ts'
import type { ManualMaterial } from './model.ts'

useSystemClock()

const [LOT, OTHER, BATCH] = [testId('a', 1), testId('a', 2), testId('c', 1)]
const PART = '144'
const SENT = new Date('2026-01-02T10:00:00.000Z')
const minutes = (count: number) => new Date(SENT.getTime() + count * 60_000)

/** Round 3 of a lot, which made these steps of its plan, and the times the lot's fields were confirmed. */
async function rounds(plan: EffectsPlan, made: string[], confirmed: Record<string, Date> = {}) {
  const { client, tables } = await effectsRun(plan, undefined, {
    routes: [
      { match: /from "manual_run"/, reply: () => [[RUN.runId, '3']] },
      {
        match: 'FROM public.capture_fill_confirmation',
        reply: () =>
          Object.entries(confirmed).map(([field, confirmed_at]) => ({
            lot_id: LOT,
            part_pk: PART,
            field,
            confirmed_at,
          })),
      },
    ],
  })
  for (const [index, operation_key] of made.entries()) {
    const id = testId('d', index + 1)
    const request = Buffer.from('{}')
    const row = { run_id: RUN.runId, operation_key, kind: 'create', attempt: 1, recovery_id: null }
    tables.executor_supported_intent!.push({
      ...row,
      id,
      request_bytes: request,
      request_digest: sha256(request),
      created_at: SENT,
      sequence: index,
    })
    tables.executor_supported_effect!.push({
      intent_id: id,
      run_id: RUN.runId,
      operation_key,
      certainty: 'confirmed',
      remote_pks: [String(900 + index)],
    })
    const file = plan.gapsFills?.find((fill) => gapsFillKey(fill) === operation_key)
    if (file?.kind === 'datasheet') {
      // An upload is confirmed only by a check that read the file back.
      tables.executor_supported_assessment!.push({
        id: testId('e', index + 1),
        intent_id: testId('e', index + 1),
        create_intent_id: id,
        run_id: RUN.runId,
        operation_key,
        outcome: 'matches',
        remote_pk: String(900 + index),
        metadata_intent_id: testId('e', index + 1),
        verified_digest: Buffer.from(file.version.blobDigest, 'hex'),
        observed_model_id: PART,
        created_at: SENT,
      })
    }
  }
  const effects = [
    { lot_id: LOT, contribution_key: plan.operations[0]!.contributionKey },
    { lot_id: OTHER, contribution_key: testId('f', 9) },
  ] as ManualMaterial['effects']
  return madeByEarlierRounds(client as unknown as PoolClient, plan.targetId, BATCH, { effects })
}

describe('earlier-rounds.service', () => {
  test('a lot’s values and company parts are found by what they are, in the round that made them', async () => {
    const changes = everyChange()
    const of = await rounds(changesPlan(changes).plan, changes.map(existingPartChangeKey), {
      manufacturer: minutes(-1),
      supplier: minutes(1),
    })
    const made = { runId: RUN.runId, round: '3', confirmedSince: false }
    const maker = { role: 'manufacturer', name: 'Acme', number: 'MPN-1' } as const
    const company = { draft_id: DRAFTS.acme.draftId }
    const supplier = {
      role: 'supplier',
      name: 'Mouser',
      number: 'SKU-1',
      company: { pk: '72' },
    } as const

    assert.deepEqual(of(LOT).parameter(PART, '201', '4.7 kΩ'), made)
    assert.isUndefined(of(LOT).parameter(PART, '201', '10 kΩ'))
    assert.isUndefined(of(LOT).parameter('145', '201', '4.7 kΩ'))
    assert.deepEqual(of(LOT).company(PART, { ...maker, company }), made)
    assert.isUndefined(of(LOT).company(PART, { ...maker, company: { pk: '71' } }))
    assert.isUndefined(of(LOT).company(PART, { ...maker, company, number: 'MPN-2' }))
    // Confirmed again since the round sent it.
    assert.deepEqual(of(LOT).company(PART, supplier), { ...made, confirmedSince: true })
    assert.isUndefined(of(OTHER).parameter(PART, '201', '4.7 kΩ'))
  })

  test('a step its round didn’t confirm made nothing', async () => {
    const [value, ...others] = everyChange()
    const of = await rounds(
      changesPlan([value!, ...others]).plan,
      others.map(existingPartChangeKey),
    )
    assert.isUndefined(of(LOT).parameter(PART, '201', '4.7 kΩ'))

    const none = await rounds(changesPlan([value!]).plan, [])
    assert.isUndefined(none(LOT).parameter(PART, '201', '4.7 kΩ'))
  })

  test('gaps a round filled count too, a datasheet by its file', async () => {
    const { plan, fills } = existingPartPlan()
    const of = await rounds(plan, [gapsFillKey(fills.newParameter), gapsFillKey(fills.datasheet)])
    const { blobDigest } = fills.datasheet.version

    assert.isDefined(of(LOT).parameter(PART, '201', '4.7 kΩ'))
    assert.isUndefined(of(LOT).parameter(PART, '202', 'Yes'))
    assert.isDefined(of(LOT).datasheet(PART, blobDigest))
    assert.isUndefined(of(LOT).datasheet(PART, sha256('another').toString('hex')))
  })
})
