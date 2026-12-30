import { orderName, type BatchOrder } from '#/changes/orders'
import type { CommandFailure } from '#/operator/command-failure'

const HELD: Record<string, string> = {
  supplier: 'supplier',
  order_number: 'order number',
  purchase_date: 'purchase date',
}
const listed = new Intl.ListFormat('en')

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * Why a change to the batch's order wasn't saved, for one the page puts back as it was; null for a
 * refusal about anything else. `order` is unknown to a page that hasn't read the rounds since.
 */
export function orderRefusal(
  failure: CommandFailure | null,
  order: BatchOrder | null | undefined,
): string | null {
  if (!failure?.code) {
    return null
  }
  const name = orderName(order ?? { pk: null, number: null })
  switch (failure.code) {
    case 'order_already_made': {
      const fields = (failure.fields ?? []).flatMap((field) => HELD[field] ?? [])
      return fields.length
        ? `The change to the ${listed.format(fields)} wasn’t saved, because ${name} is already made with what is shown.`
        : `The batch keeps ${name}, which InvenTree still has. To leave it, cancel or delete it there first.`
    }
    case 'order_unsettled':
      return `The batch keeps ${name} until it is known whether InvenTree has it. Changes › Added shows what can settle that.`
    case 'order_unreadable':
      return `${sentence(name)} couldn’t be read in InvenTree to see whether it has ended, so the batch keeps it. Turn it off again once InvenTree answers.`
    default:
      return null
  }
}
