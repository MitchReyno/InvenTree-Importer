import {
  clearPending,
  hasPendingMessages,
  subscribePendingMessages,
} from '#/processing/pending-messages'
import {
  clearPendingSends,
  hasAnyPendingSend,
  subscribePendingSends,
} from '#/processing/pending-sends'
import { forgetSent, hasSentAnswers, subscribeSentAnswers } from '#/records/sent-answers'
import { clearUnsavedDrafts, hasUnsavedDrafts, subscribeUnsavedDrafts } from './unsaved-drafts'

/** Whether anything kept outside the forms is unsaved: drafts, messages and unconfirmed answers. */
export function hasUnsavedStores() {
  return hasUnsavedDrafts() || hasPendingMessages() || hasAnyPendingSend() || hasSentAnswers()
}

export function subscribeUnsavedStores(listener: () => void) {
  const stops = [
    subscribeUnsavedDrafts(listener),
    subscribePendingMessages(listener),
    subscribePendingSends(listener),
    subscribeSentAnswers(listener),
  ]
  return () => stops.forEach((stop) => stop())
}

/** The operator discarded everything unsaved, for every batch. */
export function discardUnsavedStores() {
  clearUnsavedDrafts()
  clearPending('')
  forgetSent('')
  clearPendingSends()
}
