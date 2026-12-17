import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import type { CredentialDraft, HeldCredential } from './page-draft'

/** What the page knows of one sign-in method's credential. */
export type CredentialInputs = {
  /** The draft's change for it, if any. */
  draft: CredentialDraft | null
  /** What a save known to have applied carried for it; undefined with no such save unread. */
  applied: CredentialDraft | null | undefined
  /** Whether the agent VM's status says one is in use; undefined while unread or failed. */
  status: boolean | undefined
  /** A save changed the provider's credentials, and no status read newer than it has landed. */
  reading: boolean
}

/** The one answer every part of the page shows for a credential. */
export type CredentialView = {
  inPlace: 'yes' | 'no' | 'unknown'
  /** What saving the page would do to it. */
  pending: 'add' | 'replace' | 'remove' | 'none'
  reading: boolean
  /** The checked credential a pending add or replace would put in use. */
  hold: HeldCredential | null
  /** The hold the draft names, pending or already applied: a dialog never releases it. */
  drafted: string | null
}

export function sameCredential(one: CredentialDraft | null, other: CredentialDraft | null) {
  if (one === null || other === null || one.kind === 'remove' || other.kind === 'remove') {
    return one?.kind === other?.kind
  }

  return one.hold.hold_id === other.hold.hold_id
}

/**
 * While a save's status read is out, the last status is from before it: only what that save is
 * known to have done to this credential says what is in place.
 */
function inPlace({ applied, status, reading }: CredentialInputs): CredentialView['inPlace'] {
  if (reading) {
    if (applied?.kind === 'hold') {
      return 'yes'
    }

    return applied?.kind === 'remove' ? 'no' : 'unknown'
  }
  if (status === undefined) {
    return 'unknown'
  }

  return status ? 'yes' : 'no'
}

/**
 * One credential as the whole page shows it, from the draft, the save known to have applied and
 * the agent VM's status. A change that save carried is no longer pending.
 */
export function credentialView(inputs: CredentialInputs): CredentialView {
  const { draft, applied, reading } = inputs
  const carried = applied !== undefined && sameCredential(draft, applied)
  const change = carried ? null : draft
  const now = inPlace(inputs)
  const hold = change?.kind === 'hold' ? change.hold : null
  let pending: CredentialView['pending'] = 'none'
  if (hold) {
    pending = now === 'yes' ? 'replace' : 'add'
  } else if (change) {
    pending = 'remove'
  }

  return {
    inPlace: now,
    pending,
    reading,
    hold,
    drafted: draft?.kind === 'hold' ? draft.hold.hold_id : null,
  }
}

/** What a card's one credential button does when pressed. */
export type CredentialButton =
  | { does: 'wait'; reason: string }
  /** Says where a host profile's credential lives. */
  | { does: 'host' }
  /** Drafts the removal of the ChatGPT sign-in in place. */
  | { does: 'sign_out' }
  /** Opens the dialog that checks a new one. `keeps`: one stays in place if the page saves now. */
  | { does: 'open'; keeps: boolean }

type Subject = {
  provider: AgentProviderId
  method: AgentCredentialMethod
  /** This profile runs agents on the host; undefined until the status has said. */
  host: boolean | undefined
}

/** Whether the page, saved now, would leave a credential in place. */
export function keepsCredential(view: CredentialView) {
  if (view.pending === 'none') {
    return view.inPlace === 'yes'
  }

  return view.pending !== 'remove'
}

export function credentialButton(view: CredentialView, subject: Subject): CredentialButton {
  if (subject.host === undefined) {
    return { does: 'wait', reason: 'Waiting for the sign-in status.' }
  }
  if (view.reading) {
    return { does: 'wait', reason: 'Reading the sign-in status after the save.' }
  }
  if (subject.host) {
    return { does: 'host' }
  }
  // A ChatGPT sign-in in place is signed out before another account signs in.
  const chatGPT = subject.provider === 'codex' && subject.method === 'subscription'
  if (chatGPT && view.inPlace === 'yes' && view.pending === 'none') {
    return { does: 'sign_out' }
  }

  return { does: 'open', keeps: keepsCredential(view) }
}

/**
 * Whether a dialog offers to remove the credential: one in place with no change drafted, or the
 * drafted one. A removal already drafted is taken back on the card.
 */
export function removable(view: CredentialView) {
  return view.hold !== null || (view.pending === 'none' && view.inPlace === 'yes')
}
