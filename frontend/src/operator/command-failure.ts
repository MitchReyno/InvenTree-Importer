import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'

/**
 * boundary: the server history or write contract changed; an earlier attempt cannot be retried.
 * conflict: another client saved first; local input stays until explicit reload.
 * rejected: the server definitely refused; a new attempt may use a new key.
 * uncertain: the outcome is unknown; retry must reuse the exact payload and key.
 */
export type CommandFailureKind = 'boundary' | 'conflict' | 'rejected' | 'uncertain'

export interface CommandFailure {
  kind: CommandFailureKind
  code: string | null
}

export function classifyFailure(error: unknown): CommandFailure {
  // Sent before a restore: never resent, since its key and revision describe the earlier history.
  if (error instanceof HistoryChanged && error.dispatched) {
    return { kind: 'boundary', code: 'history_changed' }
  }
  if (error instanceof WritesBlocked) {
    return { kind: 'rejected', code: error.reason }
  }
  if (error instanceof IntakeRequestError) {
    if (error.status >= 500) {
      return { kind: 'uncertain', code: error.code }
    }
    if (error.status === 412 || error.code === 'revision_conflict') {
      return { kind: 'conflict', code: error.code }
    }
    return { kind: 'rejected', code: error.code }
  }
  return { kind: 'uncertain', code: null }
}

const REJECTION_MESSAGES: Record<string, string> = {
  lot_retired: 'One of these lots was split or merged. Reload to see its successor lots.',
  lot_excluded: 'One of these lots is excluded. Include it again to review or add it.',
  lot_already_approved:
    'An approved lot cannot be restructured. Its original run keeps its identity.',
  issue_not_found: 'This warning no longer applies. Reload to see current issues.',
  stale_issue: 'This warning changed since it was shown. Reload before dismissing it.',
  issue_not_dismissible: 'Blocking issues cannot be dismissed; fix the underlying fact.',
  subject_not_found: 'A selected lot or Part proposal no longer exists in this batch.',
  group_not_found: 'That evidence group no longer exists in this batch.',
  batch_archived: 'Resume this batch before changing it.',
  history_changed:
    'The database was restored before this could be applied here, so its outcome in the restored data is unknown. Your input is kept; compare it with the restored data before sending it again.',
  update_required:
    'The server updated before this could be sent. Your input is kept; reload the page before sending it again.',
  no_database: 'No database is connected right now, so changes cannot be sent. Your input is kept.',
  nsn_invalid: 'An NSN tag needs all 13 digits, such as NSN 5961-00-123-4567.',
  packaging_too_long: 'Packaging and its seal fit InvenTree’s 50 characters.',
  price_too_precise: 'InvenTree keeps a unit price to six decimal places; round it to fit.',
  price_currency_required:
    'A unit price needs a currency: its own, or the batch default currency in Batch settings.',
  tags_too_many: 'A stock item’s own tags hold at most 32; remove one first.',
  stock_field_changed:
    'A stock detail was saved since you started editing it, so nothing was saved. Load current values to keep your value or take the new one.',
  stock_base_missing: 'This stock edit didn’t say what it was edited from, so nothing was saved.',
}

/** Refusals of a stock detail edit: definite, so nothing was applied. */
const STOCK_REFUSALS = new Set([
  'nsn_invalid',
  'packaging_too_long',
  'price_too_precise',
  'price_currency_required',
  'tags_too_many',
  'stock_field_changed',
  'stock_base_missing',
])

export function isStockRefusal(code: string) {
  return STOCK_REFUSALS.has(code)
}

export function failureMessage(failure: CommandFailure): string {
  if (failure.kind === 'boundary') {
    return (
      REJECTION_MESSAGES[failure.code ?? 'history_changed'] ?? REJECTION_MESSAGES.history_changed
    )
  }
  if (failure.kind === 'conflict') {
    return 'Another client saved first. Your input is kept here and was not applied. Load the current saved values, then reapply deliberately.'
  }
  if (failure.kind === 'uncertain') {
    return 'The outcome is not confirmed. Retry sends the exact same request and key, so it cannot apply twice.'
  }
  return (
    (failure.code && REJECTION_MESSAGES[failure.code]) ??
    'The server did not accept this change. Your input is kept.'
  )
}
