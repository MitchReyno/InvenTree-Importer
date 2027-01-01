import { IntakeRequestError } from '@invimport/contracts/client'
import type { DatasheetFetchRefusal } from '@invimport/contracts/media'
import { PROMISES } from '#/changes/promises'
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
  /** The fields the refusal names, when it names some. */
  fields?: readonly string[]
}

/** The sign-in gate's answers, given before any route runs. */
export const ACCESS_REFUSALS: ReadonlySet<string> = new Set([
  'sign_in_required',
  'access_unverified',
  'access_denied',
  'setup_required',
])

/** Whether a command was refused before any record was read or written, for want of access. */
export function refusedForAccess(error: unknown) {
  return error instanceof WritesBlocked
    ? error.reason === 'no_access'
    : error instanceof IntakeRequestError && ACCESS_REFUSALS.has(error.code)
}

/** Whether a command met saved data that can't be read, which every page words the same way. */
export function refusedForDamage(error: unknown) {
  return error instanceof IntakeRequestError && error.code === 'stored_data_damaged'
}

/** Refusals a server gives before it looks for an earlier send of the same command. */
const BEFORE_LOOKUP: ReadonlySet<string> = new Set([
  ...ACCESS_REFUSALS,
  'update_required',
  'invalid_request',
])

/**
 * Whether a refusal says nothing of an earlier send of the same command, which may have been
 * saved. `payload_conflict` says that one was: the key already holds another command.
 */
export function leavesEarlierSendUnknown(error: unknown) {
  return (
    error instanceof WritesBlocked ||
    (error instanceof IntakeRequestError &&
      (BEFORE_LOOKUP.has(error.code) || error.code === 'payload_conflict'))
  )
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
    // Definite whatever its status: a server without its sign-in settings answers 503.
    if (refusedForAccess(error)) {
      return { kind: 'rejected', code: error.code }
    }
    if (error.status >= 500) {
      return { kind: 'uncertain', code: error.code }
    }
    if (error.status === 412 || error.code === 'revision_conflict') {
      return { kind: 'conflict', code: error.code }
    }
    return {
      kind: 'rejected',
      code: error.code,
      ...(error.fields ? { fields: error.fields } : {}),
    }
  }
  return { kind: 'uncertain', code: null }
}

/** What each refusal of Fetch PDF tells the operator to do. */
const FETCH_REFUSALS: Record<DatasheetFetchRefusal, string> = {
  datasheet_url_changed:
    'Research’s datasheet address changed or is no longer on this lot. Refresh and try again.',
  datasheet_address_refused:
    'That address isn’t a public web page the server may fetch from. Download the PDF yourself and add it in Capture.',
  datasheet_redirected:
    'That address sends the reader to another one, which isn’t followed. Open it in your browser, then add the PDF in Capture.',
  datasheet_unreachable:
    'The address didn’t answer with a file. Try again, or download the PDF yourself and add it in Capture.',
  datasheet_check_failed:
    'The server couldn’t look up the name of one of its own servers, which it does before any fetch, so nothing was asked of that site. Try again, or download the PDF yourself and add it in Capture. If it goes on, the server’s log names the host.',
  datasheet_timed_out:
    'The address took too long to send the file. Try again, or download the PDF yourself and add it in Capture.',
  datasheet_not_pdf:
    'The address doesn’t serve a PDF. It may be a web page or viewer: open it, download the PDF and add it in Capture.',
  datasheet_too_large:
    'The file at that address is over 20 MiB, the most this app keeps. Add a smaller PDF in Capture.',
}

const REJECTION_MESSAGES: Record<string, string> = {
  lot_retired: 'One of these lots was split or merged. Reload to see its successor lots.',
  subject_retired: 'One of these lots was split or merged. Reload to see its successor lots.',
  lot_excluded: 'One of these lots is excluded. Include it again to review or add it.',
  lot_already_approved:
    'A lot that is already approved can’t be changed this way. Its original run keeps its identity.',
  location_proposal_stale:
    'Match’s proposed location changed, so nothing was saved. Look at what it proposes now, then confirm again.',
  lot_said_not_made: `An earlier round’s stock for this lot was settled as not made. ${PROMISES.looked_for()}, so the lot can’t be split or merged.`,
  impact_changed:
    'This would now do something else than its preview said, so nothing was applied. Preview it again.',
  region_changed:
    'A region changed after you chose, or its photo was deleted or restored, so nothing was saved. Choose again.',
  proposal_changed:
    'What the agents propose here changed since it was shown, so nothing was saved. Check the values below, then confirm again.',
  proposed_values_unavailable:
    'What the agents propose can’t be read now, so nothing was saved. Try again shortly.',
  issue_not_found: 'This warning no longer applies. Reload to see current issues.',
  stale_issue: 'This warning changed since it was shown. Reload before dismissing it.',
  issue_not_dismissible: 'Blocking issues cannot be dismissed; fix the underlying fact.',
  subject_not_found: 'A selected lot or Part proposal no longer exists in this batch.',
  group_not_found: 'That evidence group no longer exists in this batch.',
  flag_closed:
    'This was already settled, by the agent or in another window, so nothing was changed.',
  flag_not_found: 'This is no longer flagged on the lot, so nothing was changed.',
  batch_archived: 'Resume this batch before changing it.',
  stored_data_damaged:
    'This needs saved data that can’t be read, so this attempt saved nothing. Trying again won’t help until it is repaired; the server’s log says what is wrong. If an earlier attempt got no answer, check whether it was saved.',
  history_changed:
    'The database was restored before this could be applied here, so its outcome in the restored data is unknown. Your input is kept; compare it with the restored data before sending it again.',
  update_required:
    'The server updated before this could be sent. Your input is kept; reload the page before sending it again.',
  no_access: 'Bench Intake can’t confirm your access, so this wasn’t sent. Your input is kept.',
  // TODO(#1457): of a repeat these are untrue when the first send, whose reply was lost, was saved.
  sign_in_required: 'Your session has ended, so this wasn’t saved. Your input is kept.',
  access_unverified:
    'InvenTree can’t confirm your access, so this wasn’t saved. Your input is kept.',
  setup_required:
    'This server isn’t fully set up, so this wasn’t saved. Your input is kept; try again once it is.',
  access_denied:
    'This page’s access was out of date, so this wasn’t saved. Your input is kept; try again.',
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
  catalogue_draft_changed:
    'This draft was changed since you started editing it, so nothing was saved. Load current values to keep your value or take the new one.',
  catalogue_draft_base_missing:
    'This draft edit didn’t say what it was edited from, so nothing was saved.',
  catalogue_draft_in_use:
    'A Part or another draft still uses this draft. Choose something else there first, then retire it.',
  catalogue_draft_not_found:
    'This draft was retired since you opened it. Reload to see the batch’s drafts.',
  catalogue_draft_exists:
    'A draft with this identity already exists in this batch. Reload, then try again.',
  catalogue_draft_kind_changed:
    'This draft is a different kind of record now. Reload, then try again.',
  catalogue_draft_duplicate:
    'Another draft in this batch already names this record, and InvenTree would refuse a second one. Use that draft instead.',
  supplier_draft_missing:
    'That supplier is no longer one of this batch’s new ones. Reload, then choose again.',
  catalogue_draft_reference_invalid:
    'A draft this names was retired or is the wrong kind of record. Reload, then choose again.',
  company_draft_name_taken:
    'This batch already has a new company with this name, as a supplier or a manufacturer, and a batch’s new suppliers and manufacturers can’t share a name. Use one company for both, or rename one.',
  category_draft_cycle: 'A category can’t sit under itself or one of its own subcategories.',
  template_checkbox_units: 'A checkbox template has no units. Clear the units or untick Checkbox.',
  record_field_changed:
    'This field was saved since you started editing it, so nothing was saved. Load current values to keep your choice or take the new one.',
  record_base_missing: 'This edit didn’t say what it was edited from, so nothing was saved.',
  parameter_category_incompatible:
    'This template isn’t linked to the Part’s category. Link it, or choose another template.',
  parameter_mapping_required:
    'Each parameter needs a link in the new category, or to be dropped. Nothing was saved.',
  mapping_observation_invalid:
    'An existing record this names is no longer read for this batch. Read it again, then try again.',
  page_range_invalid: 'The last page can’t come before the first.',
  page_range_too_long: 'Cut at most 30 pages at a time.',
  page_range_out_of_bounds: 'The document has fewer pages than that. Enter a range inside it.',
  media_capacity:
    'This batch, or this file, holds as many versions as it can, so nothing more was added.',
  purchase_order_unavailable:
    'This server can’t make purchase orders yet, so nothing was saved. Turn the order off in Batch settings.',
  order_number_too_long: 'InvenTree keeps 64 characters of an order number. Shorten it.',
  order_ended:
    'The order these settings name has ended, so nothing was saved. Turn Create a purchase order off, then on, to start a new one.',
  order_already_made:
    'This batch’s purchase order is already made, so what it was made with can’t change and it can’t be turned off.',
  order_unsettled:
    'It isn’t known yet whether InvenTree has this batch’s purchase order, so the batch keeps it. Changes › Added shows what can settle it.',
  order_unreadable:
    'InvenTree couldn’t be read to see whether this batch’s purchase order has ended, so the batch keeps it.',
  ...FETCH_REFUSALS,
  invalid_parameter_fill:
    'InvenTree couldn’t keep this value exactly as typed, so nothing was saved. Use up to 256 ordinary characters.',
  parameter_not_changed:
    'This is the value InvenTree already has, so there is nothing to change. Nothing was saved.',
  existing_part_not_used:
    'This lot doesn’t use that Part any more, so nothing was saved. Reload to see the Part it uses.',
  fill_not_decided:
    'Match no longer decides to fill what’s missing on that Part for this lot, so nothing was saved. Reload to see its decision.',
  fill_template_not_missing:
    'The Part isn’t missing this parameter any more, so nothing was saved. Reload to see what it has.',
  fill_source_mismatch:
    'Research’s value has changed since it was shown, so nothing was saved. Reload, then compare it again.',
  invalid_company_part_number:
    'InvenTree couldn’t keep this number exactly as typed, so nothing was saved. Use up to 100 ordinary characters.',
  company_draft_unavailable:
    'That new manufacturer was retired from this batch, so nothing was saved. Choose another company.',
  company_role_incompatible:
    'InvenTree doesn’t have that company in this role, so nothing was saved. Choose another company.',
  capture_capacity: 'This batch holds as many of these as it can. Remove one you don’t need first.',
}

/** Whether the server, or this page before sending, definitely refused a command. */
export function isRefused(error: unknown) {
  const { kind } = classifyFailure(error)
  return kind === 'rejected' || kind === 'conflict'
}

/**
 * Whether a request may still have been saved after this failure. `unanswered`: an earlier send of
 * the same request got no answer, which a refusal that says nothing of it doesn't settle.
 */
export function outcomeUnknown(error: unknown, unanswered: boolean) {
  return !isRefused(error) || (unanswered && leavesEarlierSendUnknown(error))
}

/**
 * A command definitely refused, which may be sent again once the reason passes. Null when the
 * outcome is unknown.
 */
export function definiteRefusal(error: unknown) {
  return isRefused(error)
    ? {
        kind: 'retry' as const,
        beforeLookup: leavesEarlierSendUnknown(error),
        message: failureMessage(classifyFailure(error)),
      }
    : null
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
