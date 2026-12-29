import type { ManualIssueDto, ManualOrderPlanDto } from '@invimport/contracts'
import type { SupplierPartAddition } from '#/execution/effects/existing-part-changes.ts'
import {
  orderManifestDigest,
  orderSpecDigest,
  type PurchaseOrderPlan,
} from '#/execution/effects/purchase-order-plan.ts'
import { planLot, type LotPlan } from './lot-plan.ts'
import type { OrderAsk, OrderInput } from './order-facts.ts'
import type { OrderWarning } from './order-messages.ts'
import { orderPreview, type RoundPlan } from './order-preview.ts'
import { orderIssues, orderStatus, receivedIssues } from './order-state.ts'
import { linesLeft } from './order-warnings.ts'

export interface OrderOutcome {
  issues: ManualIssueDto[]
  /** Null when no lot goes on an order, which leaves the plan as it was. */
  order: PurchaseOrderPlan | null
  /** The made-up supplier parts of Parts InvenTree has. */
  additions: SupplierPartAddition[]
  preview: ManualOrderPlanDto | null
}

const only = (issues: ManualIssueDto[]): OrderOutcome => ({
  issues,
  order: null,
  additions: [],
  preview: null,
})

function planLots(ask: OrderAsk, input: OrderInput) {
  const issues: ManualIssueDto[] = []
  const lots: LotPlan[] = []
  const warnings: OrderWarning[] = []
  for (const lot of input.request.lots.filter(({ onOrder }) => onOrder)) {
    const operation = input.operations.find(({ operationKey }) => operationKey === lot.lotId)!
    const outcome = planLot(lot, operation, ask, input)
    if ('planned' in outcome) {
      lots.push(outcome.planned)
      warnings.push(...outcome.warnings)
    } else {
      issues.push(...outcome.issues)
    }
  }
  return { issues, lots, warnings }
}

/** Whether the round takes the order's last lines, and who then completes it. */
function planRound(
  ask: OrderAsk,
  input: OrderInput,
  { lots, warnings }: Pick<RoundPlan, 'lots' | 'warnings'>,
): RoundPlan {
  const received = ask.receiving === 'receive' ? lots.filter(({ line }) => line) : []
  const left = linesLeft(input, received)
  const lotsRemain = input.otherLots.some(({ state }) => state === 'remaining')
  const offered = received.length > 0 && !left.length
  const chosen = offered && (input.finishes ?? !lotsRemain)
  const closesItself =
    offered && !chosen && lotsRemain && input.reading.settings?.autoComplete === true
  return { lots, warnings, left, finishes: { offered, chosen }, closesItself }
}

function orderPlan(ask: OrderAsk, { reading }: OrderInput, round: RoundPlan): PurchaseOrderPlan {
  const { draftId, spec, prior, description, currency, note, receiving } = ask
  const madeUp = round.lots.flatMap(({ part }) =>
    part?.placeholder && 'new' in part.placeholder ? [part.placeholder.new] : [],
  )
  return {
    manifestDigest: orderManifestDigest(),
    draftId,
    spec,
    specDigest: orderSpecDigest(spec),
    prior,
    status: orderStatus(reading),
    create: prior ? null : { description, currency, note },
    receiving,
    autoComplete: reading.settings?.autoComplete === true,
    finishes: round.finishes.chosen,
    // Lots of one Part share its placeholder.
    placeholders: [...new Map(madeUp.map((item) => [item.subjectId, item])).values()],
    lots: round.lots.map(({ lot, part, line, packaging }) => ({
      stockOperationKey: lot.lotId,
      supplierPart: part?.target ?? null,
      line,
      packaging,
    })),
  }
}

function placeholderAdditions(lots: readonly LotPlan[]) {
  const added = lots.flatMap(({ part }) =>
    part?.placeholder && 'existing' in part.placeholder ? [part.placeholder.existing] : [],
  )
  return [...new Map(added.map((item) => [item.part, item])).values()]
}

/** One order, its lines and what is said of them, or every reason there can't be one. */
export function planOrder(input: OrderInput): OrderOutcome {
  const { request, reading } = input
  const { ask, lots } = request
  const received = receivedIssues(lots, reading)
  if (!ask) {
    return only(received)
  }
  const onOrder = lots.some((lot) => lot.onOrder)
  const refused = onOrder ? orderIssues(ask, reading) : []
  if (refused.length) {
    return only([...refused, ...received])
  }
  const planned = planLots(ask, input)
  const stopped = new Set(received.map(({ lot_id: lotId }) => lotId))
  const issues = [...received, ...planned.issues.filter((item) => !stopped.has(item.lot_id))]
  if (issues.length) {
    return only(issues)
  }
  const round = planRound(ask, input, planned)
  return {
    issues,
    order: onOrder ? orderPlan(ask, input, round) : null,
    additions: placeholderAdditions(round.lots),
    preview: orderPreview(ask, input, round),
  }
}
