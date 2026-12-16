import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked, type WriteBlock } from '#/lifecycle/write-gate'

/**
 * Why a credential check or sign-in call failed, by what the agent VM may now hold:
 * - `not_sent`: the page's write gate refused it before sending, so nothing is held;
 * - `boundary`: it was sent, then the page saw another database history, so its outcome belongs
 *   to the earlier one and is unknown;
 * - `refused`: the intake API answered that it holds nothing new;
 * - `unknown`: no usable answer, so a credential may be held, unsaved, until it runs out; the
 *   same request sent again may still find its answer;
 * - `spent`: the request was passed to the agent VM once and its answer was lost for good, so
 *   sending it again can never answer. What it did is as unknown.
 */
export type CredentialFailure =
  | { kind: 'not_sent'; block: WriteBlock }
  | { kind: 'boundary' }
  | { kind: 'refused'; code: string }
  | { kind: 'unknown' }
  | { kind: 'spent' }

/**
 * The intake API's answers that say the agent VM holds nothing new. Any other code, such as
 * `credential_outcome_unknown` or a server error, may follow a check that held a credential.
 */
const NOTHING_HELD = new Set([
  'access_denied',
  'invalid_request',
  'not_found',
  'payload_conflict',
  'credential_busy',
  'credential_guest_outdated',
  'credential_vm_unreachable',
  // TODO(#495): the guest can't yet say it failed before any effect, so this may follow a hold.
  'credential_unavailable',
  'credential_not_configured',
  'credential_refused',
  'credential_hold_limit',
  'credential_version_limit',
  'codex_sign_in_expired',
])

export function classifyCredentialFailure(error: unknown): CredentialFailure {
  if (error instanceof HistoryChanged) {
    return error.dispatched ? { kind: 'boundary' } : { kind: 'not_sent', block: error.reason }
  }
  if (error instanceof WritesBlocked) {
    return { kind: 'not_sent', block: error.reason }
  }
  if (error instanceof IntakeRequestError && error.code === 'credential_command_dispatched') {
    return { kind: 'spent' }
  }
  if (error instanceof IntakeRequestError && NOTHING_HELD.has(error.code)) {
    return { kind: 'refused', code: error.code }
  }
  return { kind: 'unknown' }
}

/** Why the agent VM couldn't take a sign-in change, for a refusal that is not the dialog's own. */
export function refusalReason(code: string) {
  if (code === 'credential_busy') {
    return 'The agent VM is busy with another sign-in check. Try again in a moment.'
  }
  if (code === 'credential_guest_outdated') {
    return 'The agent VM’s image is too old to check sign-ins from here. Refresh it with pnpm vm:setup.'
  }
  if (code === 'credential_not_configured') {
    return 'Intake isn’t set up to run agents in the VM, so sign-ins can’t be changed here.'
  }
  if (code === 'access_denied') {
    return 'Intake refused the request. Reload the page, then try again.'
  }
  return 'Couldn’t reach the agent VM. Check that it is running and paired, then try again.'
}

/** Why the page's write gate refused a change before sending it. */
export function notSentReason(block: WriteBlock, subject: string) {
  if (block === 'update_required') {
    return `This app needs an update before it can change ${subject}. Nothing was sent.`
  }
  if (block === 'history_changed') {
    return `Intake’s database was restored, so ${subject} can’t be changed until the restored data loads. Nothing was sent.`
  }
  return `Intake is running without its database, so ${subject} can’t be changed. Nothing was sent.`
}
