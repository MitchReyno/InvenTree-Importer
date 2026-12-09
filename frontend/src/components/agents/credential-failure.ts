import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked, type WriteBlock } from '#/lifecycle/write-gate'

/**
 * Why a credential call failed, by what the agent VM may now hold:
 * - `not_sent`: the page's write gate refused it before sending, so nothing changed;
 * - `boundary`: it was sent, then the page saw another database history, so its outcome belongs
 *   to the earlier one and is unknown;
 * - `refused`: the intake API answered that it changed nothing;
 * - `unknown`: no usable answer, so the change may have applied.
 */
export type CredentialFailure =
  | { kind: 'not_sent'; block: WriteBlock }
  | { kind: 'boundary' }
  | { kind: 'refused'; code: string }
  | { kind: 'unknown' }

/**
 * The intake API's answers that say the VM's sign-in is unchanged. Any other code, such as
 * `credential_outcome_unknown` or a server error, may follow a change the guest made.
 */
const UNCHANGED = new Set([
  'access_denied',
  'invalid_request',
  'not_found',
  'payload_conflict',
  'credential_busy',
  'credential_guest_outdated',
  'credential_vm_unreachable',
  'credential_unavailable',
  'credential_not_configured',
  'credential_revision_conflict',
  'codex_sign_in_expired',
  'codex_already_signed_in',
])

/**
 * `change` marks a call that may change the sign-in. The guest answers `credential_unavailable`
 * for any failure, including one after the change applied, so for a change it is not a refusal.
 */
export function classifyCredentialFailure(error: unknown, change = false): CredentialFailure {
  if (error instanceof HistoryChanged) {
    return error.dispatched ? { kind: 'boundary' } : { kind: 'not_sent', block: error.reason }
  }
  if (error instanceof WritesBlocked) {
    return { kind: 'not_sent', block: error.reason }
  }
  // TODO(KI-117): the guest can't yet say a change failed before any effect.
  const unchanged = !(
    change &&
    error instanceof IntakeRequestError &&
    error.code === 'credential_unavailable'
  )
  if (error instanceof IntakeRequestError && unchanged && UNCHANGED.has(error.code)) {
    return { kind: 'refused', code: error.code }
  }
  return { kind: 'unknown' }
}

/** Why the agent VM couldn't take a sign-in change, for a refusal that is not the dialog's own. */
export function refusalReason(code: string) {
  if (code === 'credential_busy') {
    return 'The agent VM is busy with another sign-in change. Try again in a moment.'
  }
  if (code === 'credential_guest_outdated') {
    return 'The agent VM’s image is too old to change sign-ins from here. Refresh it with pnpm vm:setup.'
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
