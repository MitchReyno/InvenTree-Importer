import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { gapsFillKey } from '#/execution/effects/stage-effects-scope.ts'
import { fileExpectation } from '#/execution/effects/state-rules.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartPlan } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { RUN } from '#test/support/fake-executor.ts'
import {
  BOOK,
  datasheetPlan,
  ON,
  PAGES,
  placedKeys,
} from '#test/support/manufacturer-datasheets.ts'
import { madeByEarlierRounds } from './earlier-rounds.service.ts'
import type { ManualMaterial } from './model.ts'

useSystemClock()

const [LOT, OTHER, BATCH] = [testId('a', 1), testId('a', 2), testId('c', 1)]
const PART = '144'
const SENT = new Date('2026-01-02T10:00:00.000Z')
const minutes = (count: number) => new Date(SENT.getTime() + count * 60_000)

/**
 * Round 3 of a lot, which made these steps of its plan, and the times the lot's fields were
 * confirmed. The `kept` ones lost their reply, and the operator kept the differing record found.
 */
async function rounds(
  plan: EffectsPlan,
  made: string[],
  confirmed: Record<string, Date> = {},
  kept: string[] = [],
) {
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
    const keptAsFound = kept.includes(operation_key)
    tables.executor_supported_effect!.push({
      intent_id: id,
      run_id: RUN.runId,
      operation_key,
      certainty: keptAsFound ? 'unknown' : 'confirmed',
      remote_pks: keptAsFound ? [] : [String(900 + index)],
    })
    // An upload is confirmed only by a check that read the file back.
    const file = fileExpectation(
      plan,
      plan.effects.find((item) => item.operationKey === operation_key)!,
    )
    if (file) {
      tables.executor_supported_assessment!.push({
        id: testId('e', index + 1),
        intent_id: testId('e', index + 1),
        create_intent_id: id,
        run_id: RUN.runId,
        operation_key,
        outcome: keptAsFound ? 'missing_or_changed' : 'matches',
        remote_pk: String(900 + index),
        metadata_intent_id: testId('e', index + 1),
        verified_digest: Buffer.from(file.blobDigest, 'hex'),
        observed_model_id: file.part ?? String(900 + made.indexOf(file.partOperationKey!)),
        created_at: SENT,
      })
    }
    if (keptAsFound) {
      tables.executor_supported_conflict!.push({
        intent_id: testId('e', index + 1),
        run_id: RUN.runId,
        operation_key,
        reason: 'record_kept_as_found',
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

  test('a manufacturer part’s datasheet is found by its record, whichever way the plan named it', async () => {
    for (const on of ['held', 'added'] as const) {
      const { plan } = datasheetPlan(on)
      const [datasheet, book] = placedKeys(on)
      const target = ON[on].manufacturerPart
      const adds = 'pk' in target ? [] : [target.operationKey]
      const pk = 'pk' in target ? target.pk : '900'

      const of = await rounds(plan, [...adds, datasheet!, book!])

      assert.isTrue(of(LOT).makerDatasheet(pk, PAGES.blobDigest), on)
      assert.isFalse(of(LOT).makerDatasheet(pk, BOOK.blobDigest), on)
      assert.isFalse(of(LOT).makerDatasheet('89', PAGES.blobDigest), on)
      assert.isFalse(of(OTHER).makerDatasheet(pk, PAGES.blobDigest), on)
      const without = await rounds(plan, adds)
      assert.isFalse(without(LOT).makerDatasheet(pk, PAGES.blobDigest), on)
    }
  })

  test('a datasheet kept as found is on its manufacturer part, whatever its comment says now', async () => {
    const { plan } = datasheetPlan('held')
    const [datasheet] = placedKeys('held')
    const { manufacturerPart } = ON.held

    const of = await rounds(plan, [datasheet!], {}, [datasheet!])

    assert('pk' in manufacturerPart)
    assert.isTrue(of(LOT).makerDatasheet(manufacturerPart.pk, PAGES.blobDigest))
  })
})
