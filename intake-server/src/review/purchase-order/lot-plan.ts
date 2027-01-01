import { shownSku, type ManualIssueDto } from '@invimport/contracts'
import type { EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import type { OrderLine } from '#/execution/effects/purchase-order-plan.ts'
import { sameDecimal } from '#/inventory/exact-decimals.ts'
import { supplierPartOf, type ChosenPart, type PartOutcome } from './lot-supplier-part.ts'
import type { OrderAsk, OrderInput, OrderReading, RequestedLot } from './order-facts.ts'
import { lineAmounts, earlierLineDifference } from './order-lines.ts'
import {
  lineName,
  orderName,
  quoted,
  refusal,
  warning,
  type OrderWarning,
} from './order-messages.ts'

export interface LotPlan {
  lot: RequestedLot
  part: ChosenPart | null
  line: OrderLine | null
  packaging: string | null
}

type LotOutcome =
  { issues: ManualIssueDto[] } | { issues: []; planned: LotPlan; warnings: OrderWarning[] }

function isIssue(outcome: PartOutcome): outcome is { issue: ManualIssueDto } {
  return 'issue' in outcome
}

/** What InvenTree needs of a lot it receives, and does to it without saying so. */
function receiveChecks(
  { lotId, part: partPk }: RequestedLot,
  operation: EffectsStockOperation,
  line: OrderLine,
  part: ChosenPart,
  { settings, parts }: OrderReading,
) {
  const issues: ManualIssueDto[] = []
  const warnings: OrderWarning[] = []
  if (operation.location === null && !operation.locationOperationKey) {
    issues.push(
      refusal(
        'receive_needs_location',
        'InvenTree receives stock only into a location, and this lot has none. Choose one in Capture, or set the order to link only in Batch settings.',
        lotId,
      ),
    )
  }
  if (partPk !== null && parts[partPk]?.virtual) {
    issues.push(
      refusal(
        'receive_virtual_part',
        'This lot’s Part is virtual in InvenTree, which would receive it without making any stock. Change the Part there, or exclude the lot.',
        lotId,
      ),
    )
  }
  const priced = line.price !== null && !sameDecimal(line.price, '0')
  if (priced && settings!.convertsCurrency && line.currency !== settings!.defaultCurrency) {
    issues.push(
      refusal(
        'order_converts_currency',
        `InvenTree would convert this lot’s price from ${line.currency} to ${settings!.defaultCurrency} when it is received. Turn off currency conversion for purchase orders there, or set the order to link only.`,
        lotId,
      ),
    )
  }
  if (line.price !== null && !priced) {
    warnings.push(
      warning(
        'order_zero_price_dropped',
        'InvenTree drops a price of zero when it receives stock, so this lot’s stock will have no price.',
        lotId,
      ),
    )
  }
  const packaging = operation.details?.packaging ? null : part.packaging
  if (packaging !== null) {
    warnings.push(
      warning(
        'order_uses_part_packaging',
        `This lot has no packaging, so InvenTree gives its stock the supplier part’s: ${quoted(packaging)}.`,
        lotId,
      ),
    )
  }
  return { issues, warnings, packaging }
}

/** One lot's line, or what stops it. */
export function planLot(
  lot: RequestedLot,
  operation: EffectsStockOperation,
  ask: OrderAsk,
  input: OrderInput,
): LotOutcome {
  const { current } = input.reading
  const { lotId, key } = lot
  const complete = current.state === 'held' && current.order.status === 'complete'
  const chosen = supplierPartOf(lot, ask, input)
  if (complete) {
    // Its stock only names the order, so nothing here is worth stopping for.
    const known = !isIssue(chosen) && !chosen.part?.placeholder ? chosen.part : null
    return { issues: [], planned: { lot, part: known, line: null, packaging: null }, warnings: [] }
  }
  if (isIssue(chosen)) {
    return { issues: [chosen.issue] }
  }
  const { part } = chosen
  const held =
    current.state === 'held' ? current.lines.filter((line) => line.reference === key) : []
  const [line, second] = held
  const about = current.state === 'held' ? orderName(current.order) : ''
  if (line && second) {
    const text = `${about} has two lines for this lot in InvenTree: ${lineName(line)} and ${lineName(second)}. Remove one there, then prepare again.`
    return { issues: [refusal('order_line_differs', text, lotId)] }
  }
  if (!part) {
    if (line) {
      const text = `${about} has a line for this lot in InvenTree (${lineName(line)}), and the lot now has no part number from the supplier. Remove the line there, or say in Records which part number the lot has.`
      return { issues: [refusal('order_line_differs', text, lotId)] }
    }
    const text =
      'This lot has no supplier part number, so its stock names the order and it gets no line.'
    const warnings = [warning('order_lot_without_line', text, lotId)]
    return { issues: [], planned: { lot, part, line: null, packaging: null }, warnings }
  }
  const amounts = lineAmounts(operation, part.pack)
  if (!amounts) {
    const text = `${quoted(shownSku(part.sku))} comes in packs of ${part.pack} in InvenTree, and this lot’s quantity of ${operation.quantity} or its price doesn’t divide into them exactly. Change the lot, or the pack size there.`
    return { issues: [refusal('order_pack_mismatch', text, lotId)] }
  }
  const differs = line && earlierLineDifference(line, amounts, part)
  if (differs) {
    const text = `The line ${about} has for this lot in InvenTree (${lineName(line)}) has another ${differs} than the lot. Change the line there or the lot here, so both agree.`
    return { issues: [refusal('order_line_differs', text, lotId)] }
  }
  const planned: LotPlan = {
    lot,
    part,
    line: { row: line?.pk ?? null, ...amounts },
    packaging: null,
  }
  if (ask.receiving === 'link') {
    return { issues: [], planned, warnings: [] }
  }
  const { issues, warnings, packaging } = receiveChecks(
    lot,
    operation,
    planned.line!,
    part,
    input.reading,
  )
  return issues.length ? { issues } : { issues: [], planned: { ...planned, packaging }, warnings }
}
