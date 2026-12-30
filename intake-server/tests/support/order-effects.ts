import type { TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { EffectsStockOperation, RecordPrior } from '#/execution/effects/effects-plan.ts'
import {
  orderManifestDigest,
  orderSpecDigest,
  orderStepKey,
  type OrderLot,
  type OrderSpec,
  type PurchaseOrderPlan,
} from '#/execution/effects/purchase-order-plan.ts'
import type { RecoverySelection } from '#/execution/effects/effects-recovery.service.ts'
import type { StageEffectsPlanInput } from '#/execution/effects/stage-effects-plan.ts'
import { exactProduct, exactQuotient } from '#/inventory/exact-decimals.ts'
import { orderLineKey, orderTag } from '#/inventory/order-requests.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { fifthEffectsFixture } from './fourth-effects.ts'
import { id } from './effects-run-plan.ts'

export const ORDER_DRAFT = id(820)
/** The supplier with an order, another one, and the first's supplier part of the held Part. */
export const SELLER = '602'
export const OTHER_SELLER = '603'
export const SUPPLIER_PART = '5601'

/** Stock with a price, which its line then has too. */
export const PRICED = {
  details: { purchase_price: '0.35', purchase_price_currency: 'AUD' },
}

const STEPS = ['create_order', 'order_note', 'issue_order', 'complete_order'] as const

type LotName = 'a' | 'b'

interface PlannedLot extends Partial<Pick<OrderLot, 'packaging'>> {
  /** False puts the stock on the order without a line of its own. */
  line?: boolean
  /** The line an earlier round made. */
  row?: string
  packSize?: string
  stock?: Partial<EffectsStockOperation>
}

interface PlannedOrder extends Omit<Partial<PurchaseOrderPlan>, 'lots'> {
  lots?: Partial<Record<LotName, PlannedLot>>
  note?: string | null
}

/**
 * The `/5` fixture with a supplier InvenTree can order from and its part of the seeded Part, and
 * automatic completion turned off, as the setup guide asks.
 */
export async function orderEffectsFixture(t: TestContext) {
  const f = await fifthEffectsFixture()
  testCleanup(t).after(() => f.dispose())
  const { fake } = f.fixture
  await fake.seedCatalogue({
    companies: [
      { pk: Number(SELLER), name: 'Mouser', is_manufacturer: false, is_supplier: true },
      { pk: Number(OTHER_SELLER), name: 'DigiKey', is_manufacturer: false, is_supplier: true },
    ],
  })
  await fake.seedMatch({
    supplierParts: [
      {
        pk: Number(SUPPLIER_PART),
        part: 144,
        sku: '603-RES',
        supplier: Number(SELLER),
        supplier_name: 'Mouser',
      },
    ],
  })
  await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)

  const lotNames = (lots: NonNullable<PlannedOrder['lots']>) =>
    (['a', 'b'] as const).filter((name) => lots[name])

  /** What planning makes of a lot: its line's amounts follow from its stock and its pack. */
  function plannedLot(name: LotName, lot: PlannedLot): OrderLot {
    const { line = true, row = null, packSize = '1', packaging = null } = lot
    const { operationKey: stockOperationKey, quantity, details } = f.stock(name, lot.stock)
    const { purchase_price: each, purchase_price_currency: currency = null } = details ?? {}
    return {
      stockOperationKey,
      supplierPart: line ? { pk: SUPPLIER_PART } : null,
      line: line
        ? {
            row,
            quantity: exactQuotient(quantity, packSize, 5)!,
            packSize,
            price: each === undefined ? null : exactProduct(each, packSize, 6),
            currency,
          }
        : null,
      packaging,
    }
  }

  /** A round's order: new, issued and received, for lot A alone, unless `fields` says otherwise. */
  function order({ lots = { a: {} }, note = null, ...fields }: PlannedOrder = {}) {
    const spec: OrderSpec = fields.spec ?? {
      supplier: { pk: SELLER },
      number: 'SO-1',
      date: '2026-12-01',
    }
    const planned: PurchaseOrderPlan = {
      manifestDigest: orderManifestDigest(),
      draftId: ORDER_DRAFT,
      specDigest: orderSpecDigest(spec),
      prior: null,
      status: 'new',
      create: fields.prior ? null : { description: 'Bench Intake: Bags', currency: 'AUD', note },
      receiving: 'receive',
      autoComplete: false,
      finishes: false,
      placeholders: [],
      ...fields,
      spec,
      lots: lotNames(lots).map((name) => plannedLot(name, lots[name]!)),
    }
    return planned
  }

  async function reserve(fields: PlannedOrder = {}, input: Partial<StageEffectsPlanInput> = {}) {
    const purchaseOrder = order(fields)
    const { lots = { a: {} } } = fields
    const operations = lotNames(lots).map((name) => f.stock(name, lots[name]!.stock))
    const { runId } = await f.reserve({ operations, purchaseOrder, ...input })
    return run(runId)
  }

  const keys = {
    ...(Object.fromEntries(STEPS.map((kind) => [kind, orderStepKey(ORDER_DRAFT, kind)])) as Record<
      (typeof STEPS)[number],
      string
    >),
    line: orderStepKey(f.capture.a.id, 'create_order_line'),
    lineB: orderStepKey(f.capture.b.id, 'create_order_line'),
    stock: f.capture.a.id,
    stockB: f.capture.b.id,
  }
  type Step = keyof typeof keys

  function run(runId: string) {
    const state = async (step: Step) =>
      (await f.states(runId)).find(({ operationKey }) => operationKey === keys[step])!
    return {
      runId,
      state,
      apply: (options: Parameters<typeof f.apply>[1] = {}) => f.apply(runId, options),
      select: (step: Step, kind: RecoverySelection) => f.recover(runId, keys[step], kind),
      recover: async (step: Step, kind: RecoverySelection) =>
        f.apply(runId, { recoveryIds: [await f.recover(runId, keys[step], kind)] }),
      /** Goes on with steps a stopped attempt never reached, as the operator chooses them. */
      async resume(...steps: Step[]) {
        for (const step of steps) {
          await f.apply(runId, {
            recoveryIds: [await f.recover(runId, keys[step], 'resume_effect')],
          })
        }
        return f.snapshot(runId)
      },
      /** Each step's end: its conflict, `refused`, or how sure the run is of it. */
      async ends(...steps: Step[]) {
        const states = await f.states(runId)
        return steps.map((step) => {
          const found = states.find(({ operationKey }) => operationKey === keys[step])!
          return found.conflict ?? (found.rejected ? 'refused' : found.certainty)
        })
      },
      /** What Review offers for a step of the run once it has stopped. */
      async offer(step: Step) {
        const states = await f.states(runId)
        const recoveryRequired = (await f.snapshot(runId)).state === 'recovery_required'
        return supportedEffectResultState(
          states.find(({ operationKey }) => operationKey === keys[step])!,
          { inactive: true, recoveryRequired },
          states,
        )
      },
      /** The order a later round of the batch says this one made. */
      async prior(): Promise<RecordPrior> {
        const { createIntentId, remotePks } = await state('create_order')
        return { runId, intentId: createIntentId!, pk: remotePks[0]! }
      },
    }
  }

  /** The order's part of each request of a kind, as `METHOD path` with every PK left out. */
  async function writes() {
    const sent = await f.requests('POST')
    return sent
      .map(({ path }) => path.replace(/[1-9][0-9]*/g, '<pk>'))
      .filter((path) => path !== '/api/barcode/')
  }

  /** An order someone, or an earlier send, left in InvenTree with this batch's tag. */
  const addTagged = (fields: Record<string, unknown> = {}) =>
    fake.addToOrders('order', {
      supplier: SELLER,
      supplier_reference: 'SO-1',
      creation_date: '2026-12-01',
      tags: [orderTag(f.source.original_key, ORDER_DRAFT)],
      ...fields,
    })

  /** A line of the order for lot A, but for `fields`. */
  const addLine = (order: string, fields: Record<string, unknown> = {}) =>
    fake.addToOrders('line', {
      order,
      part: SUPPLIER_PART,
      quantity: '17',
      reference: orderLineKey(f.stock('a').barcode),
      merge_items: false,
      auto_pricing: false,
      ...fields,
    })

  /** The only order InvenTree has. */
  async function onlyOrder() {
    const orders = await fake.orders()
    if (orders.length !== 1) {
      throw new Error(`expected one order, found ${orders.length}`)
    }
    return orders[0] as {
      pk: number
      status_text: string
      tags: string[]
      lines: { pk: number; reference: string; quantity: number; received: number }[]
    }
  }

  /** `base` reserves a whole plan of the caller's own. */
  return { ...f, base: f, addTagged, addLine, fake, order, reserve, run, writes, onlyOrder, keys }
}

export type OrderEffects = Awaited<ReturnType<typeof orderEffectsFixture>>

export class Crash extends Error {}

/** Runs `act` once, at the `skip + 1`th time an attempt reaches this point of a request. */
export function once(
  phase: 'before_authorize' | 'intent_committed' | 'response_received' | 'result_committed',
  kind: string,
  act: () => unknown,
  skip = 0,
) {
  let left = skip
  let done = false
  return async (at: string, of: string) => {
    if (done || at !== phase || of !== kind || left-- > 0) {
      return
    }
    done = true
    await act()
  }
}

/** Stops the attempt there, as a killed runner does. */
export const crash = () => {
  throw new Crash()
}
