import type { SupportedEffectResultDto } from '@invimport/contracts'

/** What the latest look for a receipt with no answer found, by what can be done after it. */
const CHECKED: Readonly<Record<string, string>> = {
  verify_effect:
    'It isn’t known whether InvenTree received this. A check looks for the item by the lot’s barcode, and at its line. If neither shows it, it can be received once more. After a second try, it can be settled as not received, from five minutes after that try.',
  resend_receive:
    'InvenTree hasn’t received this. It can be received once more, and InvenTree won’t take it twice. If the order, its line or a setting there has changed, nothing is sent. Choosing this five minutes or more after the first try then ends it, and says why.',
  settle_not_received: 'InvenTree didn’t receive this either time it was sent.',
}

type Step = Pick<SupportedEffectResultDto, 'kind' | 'certainty' | 'remote_pks' | 'recovery_action'>

/**
 * What a receipt with no answer says, or undefined for any other step. Stock added off an order has
 * no key to look for it by, so it is never offered these.
 */
export const receiptUnknown = ({
  kind,
  certainty,
  remote_pks: pks,
  recovery_action: action,
}: Step) =>
  kind === 'create_stock' && certainty === 'unknown' && pks.length === 0 && action
    ? CHECKED[action]
    : undefined
