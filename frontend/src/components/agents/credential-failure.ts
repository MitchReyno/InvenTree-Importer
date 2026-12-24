import { IntakeRequestError } from '@invimport/contracts/client'
import { ACCESS_REFUSALS } from '#/operator/command-failure'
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
  ...ACCESS_REFUSALS,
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

/**
 * Refusals that say nothing of an earlier attempt of the same request. The sign-in gate refuses
 * before any route runs. The intake API gives the next two before it reads the request's receipt: with no agent sessions configured, or with
 * the receipt read itself failing (`checkCredential` and `mutateCredential` in the intake
 * server's credential services). A busy worker refuses before it looks at the request's key
 * (`perform` in its credential command channel).
 */
const EARLIER_ATTEMPT_OPEN = new Set([
  ...ACCESS_REFUSALS,
  'credential_not_configured',
  'credential_unavailable',
  'credential_busy',
])

/**
 * Whether a failed request's key is sent again by the next attempt, making that attempt the same
 * request. A request with no usable answer is sent again. So is a resend that was never sent, or
 * that was refused without a look at the earlier attempt (`EARLIER_ATTEMPT_OPEN`): neither says
 * what the earlier attempt did. Any other failure of a resend settles it.
 */
export function keepsRequestKey(failure: CredentialFailure, resent: boolean) {
  if (failure.kind === 'unknown') {
    return true
  }
  if (!resent) {
    return false
  }

  return (
    failure.kind === 'not_sent' ||
    (failure.kind === 'refused' && EARLIER_ATTEMPT_OPEN.has(failure.code))
  )
}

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
  if (code === 'sign_in_required') {
    return 'Your session has ended. Sign in, then try again.'
  }
  if (code === 'access_unverified') {
    return 'InvenTree can’t confirm your access. Try again once it can.'
  }
  if (code === 'setup_required') {
    return 'This server isn’t fully set up. Try again once it is.'
  }
  if (code === 'access_denied') {
    return 'Intake refused the request. Reload the page, then try again.'
  }
  return 'Couldn’t reach the agent VM. Check that it is running and paired, then try again.'
}

/** Why the page's write gate refused a change before sending it. */
export function notSentReason(block: WriteBlock, subject: string) {
  switch (block) {
    case 'update_required':
      return `This app needs an update before it can change ${subject}. Nothing was sent.`
    case 'history_changed':
      return `Intake’s database was restored, so ${subject} can’t be changed until the restored data loads. Nothing was sent.`
    case 'no_access':
      return `Bench Intake can’t confirm your access, so ${subject} can’t be changed. Nothing was sent.`
    case 'no_database':
      return `Intake is running without its database, so ${subject} can’t be changed. Nothing was sent.`
  }
}

/** What a provider card says of a request that didn't start: a check, or a read of the model list. */
export const NOT_CHECKED = 'Couldn’t check'
export const READ_NOT_STARTED = 'Couldn’t start the read'

/** Refusals that say nothing of the agent VM or its worker, so only trying again is advised. */
const NO_REASON = new Set(['invalid_request', 'not_found', 'payload_conflict'])

/** `lead`, then why where the failure says: `subject` is what the request would have changed. */
export function requestProblem(lead: string, error: unknown, subject: string) {
  const failure = classifyCredentialFailure(error)
  if (failure.kind === 'not_sent') {
    return `${lead}. ${notSentReason(failure.block, subject)}`
  }
  if (failure.kind === 'refused' && !NO_REASON.has(failure.code)) {
    return `${lead}. ${refusalReason(failure.code)}`
  }

  return `${lead}. Try again.`
}
