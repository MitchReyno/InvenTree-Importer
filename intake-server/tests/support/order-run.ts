import type { EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import type { PurchaseOrderPlan } from '#/execution/effects/purchase-order-plan.ts'
import type { RecoverySelection } from '#/execution/effects/effects-recovery.service.ts'
import { orderStepKey } from '#/execution/effects/purchase-order-plan.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { effectsRun } from './effects-run.ts'
import type { FakeExecutor } from './fake-executor.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { evidence, EXISTING_PART, id, SOURCE } from './effects-run-plan.ts'
import { written, type Instead } from './fake-inventory.ts'
import { ORDER_DRAFT, orderLot, orderOf, orderPlan } from './order-plan.ts'

/** The lot on a Part InvenTree has, bought as the supplier part it has there. */
export const HELD_LOT = id(102)

const HELD_LINE = {
  operationKey: HELD_LOT,
  contributionKey: id(202),
  part: EXISTING_PART,
  partOperationKey: null,
  location: '61',
  locationOperationKey: null,
  quantity: '2.5',
  barcode: contributionBarcode(SOURCE, id(202)),
}

/** The run's order, its one lot's own details, and whether the lot has a photo. */
type OrderRunPlan = Partial<PurchaseOrderPlan> &
  Partial<Pick<EffectsStockOperation, 'details'>> & { photographed?: boolean }

const IMAGE = evidence(501, 'image/png')
const PHOTO = {
  ...IMAGE,
  artifactKey: id(304),
  stockOperationKey: HELD_LOT,
  destination: 'stock_attachment' as const,
}

/** An approved run in memory that receives `HELD_LOT` on its order, unless `order` says otherwise. */
export async function orderRun(
  { details, photographed, ...order }: OrderRunPlan = {},
  instead?: Instead,
  options?: FakeExecutor,
) {
  const { plan } = orderPlan(
    orderOf({ lots: [orderLot(2)], ...order }),
    {},
    {
      parts: [],
      operations: [{ ...HELD_LINE, ...(details ? { details } : {}) }],
      ...(photographed ? { evidence: [IMAGE], attachments: [PHOTO] } : {}),
    },
  )
  const run = await effectsRun(plan, instead, options)
  return {
    ...run,
    keys: {
      stock: HELD_LOT,
      order: orderStepKey(ORDER_DRAFT, 'create_order'),
      note: orderStepKey(ORDER_DRAFT, 'order_note'),
      line: orderStepKey(HELD_LOT, 'create_order_line'),
      issue: orderStepKey(ORDER_DRAFT, 'issue_order'),
      complete: orderStepKey(ORDER_DRAFT, 'complete_order'),
      photo: stockAttachmentKey(PHOTO.artifactKey),
    },
    /** Every write, by its kind or method. */
    writes: () => run.inventory.writes().map(written),
    /** Chooses one recovery and runs it alone. */
    recovered: async (key: string, kind: RecoverySelection) =>
      run.apply([await run.recover(key, kind)]),
    /** How each step ended: its conflict, or how sure the run is of it. */
    ends: async (...steps: string[]) => {
      const states = await run.states()
      return steps.map((step) => {
        const { conflict, rejected, certainty } = states.find((s) => s.operationKey === step)!
        return conflict ?? (rejected ? 'refused' : certainty)
      })
    },
  }
}
