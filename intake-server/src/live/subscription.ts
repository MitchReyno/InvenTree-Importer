import {
  LIVE_PROTOCOL,
  validate,
  type LiveCursorDto,
  type LiveSubscribeDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'

export type SubscriptionResult =
  | { accepted: true; cursors: LiveCursorDto[] }
  | { accepted: false; code: 1002 | 1008; reason: string }

/**
 * Checks a socket's subscribe message. The protocol is compared before the contract, so an
 * outdated client learns that it needs an update rather than that its message was invalid.
 */
export function readSubscription(
  text: string,
  authorized: (csrfToken: string) => boolean,
): SubscriptionResult {
  try {
    const value = strictJson(text)
    if (
      value &&
      typeof value === 'object' &&
      'protocol' in value &&
      value.protocol !== LIVE_PROTOCOL
    ) {
      return { accepted: false, code: 1002, reason: 'version_mismatch' }
    }
    validate('LiveSubscribe', value)
    const subscription = value as LiveSubscribeDto
    if (
      !authorized(subscription.csrf_token) ||
      new Set(subscription.cursors.map((cursor) => cursor.stream_id)).size !==
        subscription.cursors.length
    ) {
      return { accepted: false, code: 1008, reason: 'subscription_refused' }
    }
    return { accepted: true, cursors: subscription.cursors }
  } catch {
    return { accepted: false, code: 1008, reason: 'invalid_subscription' }
  }
}
