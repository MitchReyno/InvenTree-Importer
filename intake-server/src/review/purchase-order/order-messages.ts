import { shownSku, type ManualOrderPlanDto, type OrderWarningCode } from '@invimport/contracts'
import { shortened } from '#/review/catalogue-material.ts'
import { issue } from '#/review/issue.ts'
import type { HeldLine, HeldOrder } from '#/inventory/order-reads.ts'

/** The most characters an issue or warning holds. */
const MESSAGE_MAX_CHARACTERS = 256

/** Names of any length stay within the message, whose own words are far shorter. */
export const message = (text: string) => shortened(text, MESSAGE_MAX_CHARACTERS)

export const quoted = (text: string, most = 40) => `“${shortened(text, most)}”`

/** `“A” and “B”`, or `“A”, “B” and 3 more`. */
export function listed(texts: readonly string[]) {
  const shown = texts.slice(0, 2).map((text) => quoted(text))
  const more = texts.length - shown.length
  return more ? `${shown.join(', ')} and ${more} more` : shown.join(' and ')
}

export const orderName = ({ reference }: Pick<HeldOrder, 'reference'>) => shortened(reference, 40)

/** A line as InvenTree's page shows it: its part number and quantity. */
export function lineName({ sku, quantity }: Pick<HeldLine, 'sku' | 'quantity'>) {
  return `${quantity} × ${shortened(sku === null ? 'a deleted part number' : shownSku(sku), 40)}`
}

export type OrderWarning = ManualOrderPlanDto['warnings'][number]

export const warning = (
  code: OrderWarningCode,
  text: string,
  lotId: string | null = null,
): OrderWarning => ({
  code,
  message: message(text),
  lot_id: lotId,
})

/** A lot whose number, or lack of one, doesn't say which of its Part's supplier parts it is. */
export function unclearSupplierPart(
  lotId: string,
  numbers: readonly string[],
  held: readonly string[],
  supplier: string,
) {
  const own = numbers.length
    ? `This lot’s part number is ${listed(numbers)}`
    : 'This lot has no part number'
  const has = `its Part has ${listed(held.map(shownSku))} from ${quoted(supplier)}`
  return refusal(
    'order_supplier_part_unclear',
    `${own}, and ${has}. Say in Records which one it was bought as.`,
    lotId,
  )
}

export const refusal = (code: string, text: string, lotId: string | null = null) =>
  issue(code, message(text), lotId)

/** A lot whose choice in Records is none of what its Part has, or gets in this round. */
export function chosenPartGone(
  lotId: string,
  chosen: { pk: string } | { number: string },
  supplier: string,
) {
  const from = `from ${quoted(supplier)}`
  const text =
    'pk' in chosen
      ? `The supplier part ${from} chosen for this lot in Records is no longer on its Part in InvenTree. Choose again there.`
      : `Its Part has no ${quoted(shownSku(chosen.number))} ${from}, which was chosen for this lot in Records. Prepare it with the lot that adds it, or after that one is added, or choose again there.`
  return refusal('order_supplier_part_unclear', text, lotId)
}
