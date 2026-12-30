import { assert, describe, test } from 'vitest'
import { STOCK_DETAIL_FIELDS } from '#/execution/effects/stock-line-details.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { sentValues } from '#/execution/record-files/sent-values.ts'
import { planSteps, recordTarget, type PlanStep } from '#/execution/record-files/targets.ts'
import { cataloguePlan } from '#test/support/catalogue-plan.ts'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { datasheetPlan } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import { planRecords } from '#test/support/plan-records.ts'
import { GIVERS } from './record-basis-givers.ts'

/** A new Part, company, location and stock with every value a plan can give each. */
const everyValue = newRecordsPlan({
  version: 5,
  logo: true,
  tags: ['Passive'],
  description: 'A resistor',
  stockTags: ['NOS'],
  details: {
    batch: '9402',
    packaging: 'tube, opened',
    status: '10',
    notes: 'Bent',
    purchase_price: '1.5',
    purchase_price_currency: 'AUD',
  },
}).plan

const PRICE = { purchase_price: '1.5', purchase_price_currency: 'AUD' }
const PRICED_LINE = orderLot.line({ price: '1.5', currency: 'AUD' })

/** Between them, plans holding every kind of step. */
const PLANS: EffectsPlan[] = [
  everyValue,
  everyEffectPlan().plan,
  cataloguePlan().plan,
  changesPlan(everyChange()).plan,
  datasheetPlan('new').plan,
  orderPlan(
    orderOf({
      create: { description: 'Two bags', currency: 'AUD', note: 'Rang them' },
      lots: [orderLot(1, { line: PRICED_LINE }), orderLot(2, { line: PRICED_LINE })],
      finishes: true,
    }),
    { details: PRICE },
  ).plan,
]

const everyStep = PLANS.flatMap((plan) =>
  planSteps(plan).map((step) => ({
    step,
    kind: step.kind,
    file: recordTarget(plan, step),
    sent: Object.keys(sentValues(plan, step).sent),
  })),
)

describe('record-basis-givers', () => {
  test('the plans here hold every kind of step and every stock detail', () => {
    assert.sameMembers([...new Set(everyStep.map(({ kind }) => kind))], Object.keys(GIVERS))
    const stock = everyStep.find(({ kind }) => kind === 'create_stock')!
    assert.includeMembers(stock.sent, [...STOCK_DETAIL_FIELDS])
  })

  test('each value a step sends says who gives it, and nothing else does', () => {
    for (const [kind, givers] of Object.entries(GIVERS)) {
      const own = everyStep.filter((item) => item.kind === kind)
      assert.isTrue(
        own.every(({ file }) => (file === null) === (givers === null)),
        `${kind} has givers only if a file tells of it`,
      )
      if (givers) {
        const sent = new Set(own.flatMap((item) => item.sent))
        assert.sameMembers([...sent], Object.keys(givers.values), kind)
      }
    }
  })

  test('each name is one Records gives a lot, its Part or their records with every value set', () => {
    const { records } = planRecords(everyValue)
    for (const [kind, givers] of Object.entries(GIVERS)) {
      const credited = Object.values(givers?.values ?? {}).flatMap((giver) =>
        typeof giver === 'object' ? giver.records : [],
      )
      assert.strictEqual(credited.length > 0, givers?.shownAs !== undefined, kind)
      if (!givers?.shownAs) {
        continue
      }
      const step = everyStep.find((item) => item.kind === (kind as PlanStep['kind']))!.step
      const shown = records.find(
        ({ key, type }) => type === givers.shownAs && key.startsWith(`${givers.shownAs}:`),
      )
      assert(shown, `Records shows ${kind} as ${givers.shownAs}`)
      assert.include(shown.key, step.partSubjectId)
      const held = shown.fields.filter(({ value }) => value !== null).map(({ name }) => name)
      assert.includeMembers(held, credited, kind)
    }
  })
})
