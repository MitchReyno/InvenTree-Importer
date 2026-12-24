import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import type {
  AgentCredentialMethod,
  AgentPageProblem,
  AgentProviderId,
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  CredentialFacts,
} from '@invimport/contracts'
import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'
import { HistoryChanged } from '#/lifecycle/write-gate'
import { useMountedRef } from '#/lifecycle/useMountedRef'
import { newestRevision } from '#/components/settings/newest-revision'
import { releaseHold } from '#/components/agents/credential-release'
import { credentialView, sameCredential, type CredentialView } from './credential-view'
import {
  changedElsewhere,
  changesSince,
  credentialKey,
  credentialOf,
  describeProblems,
  draftFields,
  heldCredentials,
  editsOnTop,
  pageChanges,
  pageChangesAfter,
  pageProblems,
  pageValues,
  saveRequest,
  withoutCredential,
  type ChangeKey,
  type CredentialDraft,
  type CredentialKey,
  type PageProblem,
  type PageValues,
} from './page-draft'
import type { SettingsFields } from './settings-fields'

type AgentsClient = ReturnType<typeof agentsClient>

/** A status as kept: what Save the rest could save is worked out from the draft when shown. */
type StoredStatus =
  Exclude<SaveStatus, { kind: 'expired' }> | { kind: 'expired'; key: CredentialKey }

/** What the Save bar reports, beyond the count of unsaved changes. */
export type SaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  /** Refused or failed with nothing changed; Try again sends a new save. */
  | { kind: 'failed' }
  /** No answer: the save may have applied. Try again settles that same save. */
  | { kind: 'unconfirmed' }
  /** The server can no longer say whether the save applied; only Reload resolves it. */
  | { kind: 'unprovable' }
  /** Saved, but the settings it left couldn't be read; Reload reads them. */
  | { kind: 'savedUnread' }
  /** Save was refused for the page's problems, which are marked where they are. */
  | { kind: 'invalid' }
  /** A held credential ran out before the save; the rest can save when the page is valid without it. */
  | { kind: 'expired'; key: CredentialKey; canSaveRest: boolean }

/** A save whose outcome is unknown: its request stays as sent until it is settled. */
type FrozenSave = {
  request: AgentSettingsUpdateDto
  values: PageValues
  /** What it changes against the settings it was sent over. */
  changes: readonly ChangeKey[]
}

/** What one send of a save established. */
type Sent =
  /** `revision` is the one this save produced; `settings` may be a later read. */
  | { kind: 'saved'; settings: AgentSettingsDto; revision: string }
  | { kind: 'savedUnread'; revision: string }
  | { kind: 'conflict' }
  | { kind: 'invalid'; problems: readonly AgentPageProblem[] }
  | { kind: 'refused' }
  | { kind: 'unprovable' }
  | { kind: 'unconfirmed' }

/** The answers that prove a save put nothing in place. */
const NOTHING_APPLIED: ReadonlySet<Sent['kind']> = new Set(['conflict', 'invalid', 'refused'])

/**
 * Refusals made before the save's receipt is looked up. They prove only that this attempt wrote
 * nothing: an earlier attempt of the same save may still have applied.
 */
const ATTEMPT_REFUSED: ReadonlySet<string> = new Set([
  'access_denied',
  'access_unverified',
  'sign_in_required',
  'invalid_contract',
])

/** What the operator is told before leaving: whether a save was sent, and what leaving drops. */
export type LeavePrompt = {
  /** `unknown`: a sent save may still apply. `applied`: it did, and only its read failed. */
  sent: 'none' | 'unknown' | 'applied'
  /** The unsaved changes no sent save carries, which leaving throws away. */
  count: number
  /** Those changes' keys, so the prompt names only the checked credentials leaving drops. */
  dropped: readonly ChangeKey[]
  answer: (leave: boolean) => void
}

function fieldsOf(settings: AgentSettingsDto): SettingsFields {
  const { revision: _revision, ...fields } = settings

  return fields
}

/** The settings revision a save's outcome proves the server holds, or is past. */
function revisionTold(outcome: Sent, expected: string) {
  if (outcome.kind === 'saved' || outcome.kind === 'savedUnread') {
    return outcome.revision
  }

  // Refused for its revision: the server holds a later one than the save expected.
  return outcome.kind === 'conflict' ? String(BigInt(expected) + 1n) : null
}

/**
 * What a refused or failed send proves about the save. `resend` is a send of a save whose earlier
 * attempt had no answer, so only an answer that looked up its receipt settles it.
 */
function refusal(caught: unknown, resend: boolean): Sent {
  // TODO(#966): a save the write gate blocks before it is sent reads here as a lost answer.
  // Sent before a restore: its outcome on the earlier history can't be read from the new one.
  if (caught instanceof HistoryChanged) {
    return { kind: 'unprovable' }
  }
  if (!(caught instanceof IntakeRequestError)) {
    return { kind: 'unconfirmed' }
  }
  if (caught.code === 'revision_conflict') {
    return { kind: 'conflict' }
  }
  if (caught.code === 'invalid_agent_settings') {
    return { kind: 'invalid', problems: caught.problems ?? [] }
  }
  if (caught.code === 'save_outcome_unknown') {
    return { kind: 'unprovable' }
  }

  if (caught.code === 'credential_changed') {
    // Raised by the write itself, after the receipt was looked up and not found.
    return { kind: 'refused' }
  }
  if (caught.code === 'save_receipt_mismatch') {
    // A resend is the request as first sent, so a receipt that differs can't be explained.
    return resend ? { kind: 'unprovable' } : { kind: 'refused' }
  }

  return !resend && ATTEMPT_REFUSED.has(caught.code) ? { kind: 'refused' } : { kind: 'unconfirmed' }
}

/** The agent VM's credential status, as its last read new enough for the settings has it. */
export type CredentialStatus = {
  /** The last read failed. */
  failed: boolean
  /** Whether a sign-in method's credential is in use; undefined until a read new enough says. */
  inPlace: (provider: AgentProviderId, method: AgentCredentialMethod) => boolean | undefined
}

type Options = {
  client: AgentsClient
  /** The shared settings read, which an untouched page follows. */
  loaded: AgentSettingsDto
  /** Whether each sign-in method's credential is in place, as far as the agent VM has said. */
  presence: CredentialFacts['presence']
  /** What the agent VM's status says of the credentials in use. */
  credentialStatus: CredentialStatus
  /**
   * A save told the page of this settings revision, or a refusal of one above the revision it
   * expected. Called for a save that answers after the page was left, too.
   */
  onRevisionKnown: (revision: string) => void
  /** Publishes settings a save or read confirmed to the shared read. */
  publish: (settings: AgentSettingsDto) => void
  /** A save was confirmed, or may have applied; `changes` names what it changed. */
  onSaved: (changes: readonly ChangeKey[]) => void
  /**
   * A save answered after the page was left, applied or refused for its revision: the settings
   * any page now shows are older than the server's, and are read again.
   */
  onNewerSettings: () => void
  /** The newest settings revision a save told this browser of, on this page or an earlier one. */
  knownRevision: string
  /** Reports unsaved changes to the navigation guard, with how leaving asks about them. */
  onDirtyChange: (dirty: boolean, beforeLeave?: () => Promise<boolean | 'stay'>) => void
}

/**
 * Settings › Agents as one draft: a form over every setting and the held credential changes, saved
 * by one request under the revision the draft started from. Nothing is sent until Save, and
 * nothing is resent on its own.
 */
export function useAgentsPage({
  client,
  loaded,
  presence,
  credentialStatus,
  onRevisionKnown,
  publish,
  onSaved,
  onNewerSettings,
  knownRevision,
  onDirtyChange,
}: Options) {
  const mounted = useMountedRef()
  // The settings the draft sits on. An untouched page follows the read once it is newer; a
  // touched one stays on these until a save, Reload or Discard moves it.
  const [pinned, setPinned] = useState(loaded)
  const [touched, setTouched] = useState(false)
  const base = touched ? pinned : newestRevision(pinned, loaded)
  const form = useForm<PageValues>({
    defaultValues: pageValues(fieldsOf(base)),
    values: touched ? undefined : pageValues(fieldsOf(base)),
  })
  const [status, setStatus] = useState<StoredStatus>({ kind: 'idle' })
  // A save was refused for its revision: the settings changed elsewhere, read or not.
  const [conflicted, setConflicted] = useState(false)
  // Holds the server said had run out; they stay in the draft, marked, until replaced.
  const [expired, setExpired] = useState<ReadonlySet<string>>(new Set())
  const [serverProblems, setServerProblems] = useState<readonly PageProblem[]>([])
  // Problems are marked once a Save was refused for them, then follow the draft as it is fixed.
  const [marking, setMarking] = useState(false)
  const [frozen, setFrozen] = useState<FrozenSave | null>(null)
  const [leaving, setLeaving] = useState<{ answer: (leave: boolean) => void } | null>(null)
  const [savedTimes, setSavedTimes] = useState(0)
  // Whether the last thing that happened on the page was a confirmed save.
  const [announced, setAnnounced] = useState(false)
  // The revision the unsettled save is known to have produced, when only the read of what it
  // left is missing.
  const [appliedAt, setAppliedAt] = useState<string | null>(null)
  // The unsettled save has already ended once with no answer; a retry or Reload doesn't undo that.
  const [answerMissed, setAnswerMissed] = useState(false)
  const appliedUnread = appliedAt !== null
  // The navigation waiting on the leave prompt, so a save that settles everything can let it go.
  const departure = useRef<((answer: true | 'stay') => void) | null>(null)
  // Holds a later edit dropped while an unsettled save still names them.
  const deferredReleases = useRef(new Set<string>())
  // The save in flight or unsettled, from the press that sends it until its outcome is known:
  // a second press sends nothing, and its holds aren't released from an older render.
  const pending = useRef<FrozenSave | null>(null)
  const sending = useRef(false)
  const latest = useRef({ base, frozen, onDirtyChange })
  useEffect(() => {
    latest.current = { base, frozen, onDirtyChange }
  })
  // Leaving drops the draft, so the guard is released with it.
  useEffect(() => () => latest.current.onDirtyChange(false), [])

  const values = form.watch()
  const saved = fieldsOf(base)
  // A save known to have applied is what is saved, though the read of it failed.
  const changes =
    appliedUnread && frozen ? pageChangesAfter(values, frozen.values) : pageChanges(values, saved)

  // The newest settings revision the page holds: the one it shows, or the one a save known to
  // have applied produced.
  const shownRevision = newestRevision(base, loaded).revision
  const heldRevision =
    appliedAt !== null && BigInt(appliedAt) > BigInt(shownRevision) ? appliedAt : shownRevision
  const latestKnown = useRef(onRevisionKnown)
  useEffect(() => {
    latestKnown.current = onRevisionKnown
  })
  // Syncs the status read's needed revision with the settings this page holds, however it came
  // by them: a status read under older settings says nothing of what is in use now.
  useEffect(() => {
    latestKnown.current(heldRevision)
  }, [heldRevision])

  /** The one view of a credential that the card, its dialogs and the leave prompt all show. */
  function credential(provider: AgentProviderId, method: AgentCredentialMethod): CredentialView {
    const unsettled = frozen ? frozen.values.credentials[provider][method] : null

    return credentialView({
      draft: values.credentials[provider][method],
      applied: appliedUnread ? unsettled : undefined,
      sent: appliedUnread ? null : unsettled,
      sending: status.kind === 'saving' && !answerMissed,
      status: credentialStatus.inPlace(provider, method),
      failed: credentialStatus.failed,
    })
  }

  // What a save attempt left behind is about a draft: with no change and no save out, it is over.
  const over = changes.length === 0 && frozen === null && status.kind !== 'saving'
  const elsewhere = changedElsewhere({
    unsettled: frozen !== null,
    dirty: changes.length > 0,
    conflicted,
    baseRevision: base.revision,
    readRevision: loaded.revision,
    knownRevision,
  })

  /**
   * "Wasn't saved in time", as the draft stands now: over once the credential that ran out is no
   * longer the one the draft holds, and offering Save the rest only while the rest is valid.
   */
  function expiredNow(key: CredentialKey): SaveStatus {
    const { provider, method } = credentialOf(key)
    const draft = values.credentials[provider][method]
    if (draft?.kind !== 'hold' || !expired.has(draft.hold.hold_id)) {
      return { kind: 'idle' }
    }

    // Without the credential that ran out, its sign-in method has only what is in use. No word
    // from the agent VM is not a credential: the save would drop the edit and could be refused.
    const behind: CredentialFacts['presence'] = (other, otherMethod) => {
      if (other !== provider || otherMethod !== method) {
        return presence(other, otherMethod)
      }

      return credential(provider, method).inPlace === 'yes' ? 'present' : 'missing'
    }

    const rest = pageProblems(withoutCredential(values, key), behind, expired)

    return { kind: 'expired', key, canSaveRest: rest.length === 0 }
  }

  const current = status.kind === 'expired' ? expiredNow(status.key) : status
  const shown: SaveStatus = over ? { kind: 'idle' } : current
  const draftProblems = marking && !over ? pageProblems(values, presence, expired) : []
  const problems = over
    ? []
    : [
        ...draftProblems,
        ...serverProblems.filter(
          (problem) => !draftProblems.some((shown) => shown.key === problem.key),
        ),
      ]

  function confirmLeave() {
    // TODO(#968): a Back between subsections while the prompt is open drops this departure.
    return new Promise<boolean | 'stay'>((resolve) => {
      departure.current = resolve
      setLeaving({
        answer: (leave) => {
          departure.current = null
          setLeaving(null)
          if (leave) {
            discardDraft({ abandon: true })
          }
          resolve(leave ? true : 'stay')
        },
      })
    })
  }

  /** What leaving now would do, said in the prompt as it stands when it is shown. */
  function leavePrompt(answer: LeavePrompt['answer']): LeavePrompt {
    if (!frozen) {
      const keys = changes.map((change) => change.key)

      return { sent: 'none', count: keys.length, dropped: keys, answer }
    }
    const since = changesSince(values, frozen.values)

    return {
      // TODO(#965): a replay's receipt confirms the save before its read ends; this still says unknown.
      sent: appliedUnread ? 'applied' : 'unknown',
      count: since.length,
      dropped: since,
      answer,
    }
  }

  /** Tells the guard whether the page holds unsaved work, from the handler that changed it. */
  function report(next: PageValues, against: AgentSettingsDto, unsettled: boolean) {
    const dirty = unsettled || pageChanges(next, fieldsOf(against)).length > 0
    latest.current.onDirtyChange(dirty, dirty ? confirmLeave : undefined)
    const go = departure.current
    if (!dirty && go) {
      // The prompt asked about work that has since been saved: nothing is left to ask about.
      departure.current = null
      setLeaving(null)
      go(true)
    }
  }

  /** Called by every control after it changes the form. */
  function edited() {
    // The first edit pins the draft to the settings it started from.
    const against = base
    if (!touched) {
      setPinned(base)
      setTouched(true)
    }
    // The server's refusal was of the draft as sent; the page's own check follows the edit.
    setServerProblems([])
    setAnnounced(false)
    const now = new Set(
      pageChanges(form.getValues(), fieldsOf(against)).map((change) => change.key),
    )
    if (pending.current === null && now.size === 0) {
      // The draft a past attempt spoke of is gone: the page follows the settings read again, and
      // a new edit starts with nothing said.
      setTouched(false)
      setConflicted(false)
      setStatus({ kind: 'idle' })
      setMarking(false)
    }
    report(form.getValues(), against, frozen !== null)
  }

  function release(holdId: string) {
    const unsettled = pending.current
    if (unsettled && Object.values(unsettled.request.credentials ?? {}).some(namesHold(holdId))) {
      // Try again of the unsettled save must still find its hold.
      deferredReleases.current.add(holdId)

      return
    }
    void releaseHold(client, holdId)
  }

  /** Sets, replaces or clears one sign-in method's credential change, releasing a hold it drops. */
  function setCredential(
    provider: AgentProviderId,
    method: AgentCredentialMethod,
    next: CredentialDraft | null,
  ) {
    const current = form.getValues(`credentials.${provider}.${method}`)
    if (
      current?.kind === 'hold' &&
      !(next?.kind === 'hold' && next.hold.hold_id === current.hold.hold_id)
    ) {
      release(current.hold.hold_id)
    }
    const key = credentialKey(provider, method)
    form.setValue(`credentials.${provider}.${method}`, next, { shouldDirty: true })
    setServerProblems((shown) => shown.filter((problem) => problem.key !== key))
    edited()
  }

  /**
   * Takes back the draft's change to one credential. Under a save of unknown outcome that is the
   * change that save carries, which Try again would still send: the draft goes back to it.
   */
  function undoCredential(provider: AgentProviderId, method: AgentCredentialMethod) {
    const carried = frozen && !appliedUnread ? frozen.values.credentials[provider][method] : null
    if (carried?.kind === 'hold') {
      // In the draft again, so settling the save no longer releases it.
      deferredReleases.current.delete(carried.hold.hold_id)
    }
    setCredential(provider, method, carried)
  }

  /** Puts the page on `settings` with `draft` on top, as one reset of the form. */
  function restart(settings: AgentSettingsDto, draft: PageValues, unsettled = false) {
    setPinned(settings)
    setTouched(pageChanges(draft, fieldsOf(settings)).length > 0)
    form.reset(draft)
    report(draft, settings, unsettled)
  }

  /**
   * Drops the draft. Leaving also abandons a save still unsettled: whether it applied shows the
   * next time the page opens, and whether its holds were taken is unknown, so they are left to
   * run out. `onto` is a read newer than any the page has been given.
   */
  function discardDraft({
    abandon = false,
    onto,
  }: { abandon?: boolean; onto?: AgentSettingsDto } = {}) {
    for (const { hold } of heldCredentials(form.getValues())) {
      release(hold.hold_id)
    }
    if (abandon) {
      pending.current = null
      setFrozen(null)
      setAppliedAt(null)
      deferredReleases.current.clear()
    }
    setConflicted(false)
    setStatus({ kind: 'idle' })
    setAnnounced(false)
    setMarking(false)
    setServerProblems([])
    setExpired(new Set())
    const current = newestRevision(onto ?? pinned, pinned, loaded)
    restart(current, pageValues(fieldsOf(current)), !abandon && frozen !== null)
  }

  /** `confirmed` runs as soon as a replay proves the save applied, before its settings are read. */
  async function send(
    request: AgentSettingsUpdateDto,
    resend: boolean,
    confirmed: (revision: string) => void,
  ): Promise<Sent> {
    let answer: Awaited<ReturnType<AgentsClient['saveSettings']>>
    try {
      answer = await client.saveSettings(request)
    } catch (caught) {
      return refusal(caught, resend)
    }
    if (!('replayed' in answer)) {
      return { kind: 'saved', settings: answer, revision: answer.revision }
    }
    // A replay answers only the revision; later saves may have changed the settings since.
    confirmed(answer.revision)
    try {
      return { kind: 'saved', settings: await client.settings(), revision: answer.revision }
    } catch {
      return { kind: 'savedUnread', revision: answer.revision }
    }
  }

  /** The credentials a save named and the draft no longer holds: released if it never applied. */
  function settleDeferred(applied: boolean) {
    const waiting = [...deferredReleases.current]
    deferredReleases.current.clear()
    if (applied) {
      return
    }
    for (const holdId of waiting) {
      void releaseHold(client, holdId)
    }
  }

  /**
   * The draft after `sent` was saved at `revision` and `settings` were read: edits made since it
   * was sent stay on top, and a credential it carried is in place, so it is no longer a change.
   * A null `revision` is a save that can't be proven: the read is all that is known.
   */
  function afterSaved(
    settings: AgentSettingsDto,
    sent: FrozenSave,
    revision: string | null,
    confirmed = true,
    saved = () => onSaved(sent.changes),
  ) {
    const current = form.getValues()
    const credentials = structuredClone(current.credentials)
    for (const provider of ['claude', 'codex'] as const) {
      for (const method of ['subscription', 'api_key'] as const) {
        const carried = sent.values.credentials[provider][method]
        if (!carried) {
          continue
        }
        if (sameCredential(credentials[provider][method], carried)) {
          credentials[provider][method] = null
        }
      }
    }
    const kept = { ...current, credentials }
    publish(settings)
    // TODO(#967): on an unconfirmed Reload these are the attempted changes, not what was saved.
    saved()
    setAnnounced(confirmed)
    if (confirmed) {
      setSavedTimes((times) => times + 1)
    }
    setConflicted(false)
    setMarking(false)
    setServerProblems([])
    setStatus({ kind: 'idle' })
    const followed = revision !== null && BigInt(settings.revision) > BigInt(revision)
    if (!followed) {
      restart(settings, editsOnTop(kept, sent.values, fieldsOf(settings)))

      return
    }
    // Another save followed this page's own. The draft stays on what its own save left, so an
    // edit made since is kept and the newer read shows as a change elsewhere.
    const own = draftFields(sent.values)
    if (pageChanges(kept, own).length > 0) {
      restart({ ...own, revision }, kept)

      return
    }
    restart(settings, pageValues(fieldsOf(settings)))
  }

  /** The save was refused for its revision: nothing was saved, and the newer settings are read. */
  async function afterConflict() {
    if (pageChanges(form.getValues(), fieldsOf(latest.current.base)).length > 0) {
      setConflicted(true)
    } else {
      // Set back while the save was out: with nothing unsaved the page follows the read.
      setTouched(false)
    }
    setStatus({ kind: 'idle' })
    report(form.getValues(), latest.current.base, false)
    let newer: AgentSettingsDto
    try {
      newer = await client.settings()
    } catch {
      // Reload reads them again.
      return
    }
    if (mounted.current) {
      publish(newer)
    }
  }

  function afterInvalid(refused: readonly AgentPageProblem[], sent: PageValues) {
    const ranOut = refused.filter((problem) => problem.code === 'expired_hold')
    const named = new Set<string>()
    for (const problem of ranOut) {
      const { provider, method } = credentialOf(problem.field as CredentialKey)
      const draft = sent.credentials[provider][method]
      if (draft?.kind === 'hold') {
        named.add(draft.hold.hold_id)
      }
    }
    const nowExpired = new Set([...expired, ...named])
    setExpired(nowExpired)
    setMarking(true)
    setServerProblems(
      describeProblems(
        refused.filter((problem) => problem.code !== 'expired_hold'),
        sent,
      ),
    )
    const first = ranOut[0]
    if (first && ranOut.length === refused.length) {
      setStatus({ kind: 'expired', key: first.field as CredentialKey })

      return
    }
    setStatus({ kind: 'invalid' })
  }

  async function settle(sent: FrozenSave, resend = false) {
    if (sending.current) {
      return
    }
    sending.current = true
    pending.current = sent
    setFrozen(sent)
    setAnnounced(false)
    setStatus({ kind: 'saving' })
    if (!resend) {
      setAnswerMissed(false)
    }
    // A replay's own answer starts the reads of what the save changed; they aren't started twice.
    let readsStarted = false

    const saved = () => {
      if (!readsStarted) {
        onSaved(sent.changes)
      }
      readsStarted = true
    }

    const outcome = await send(sent.request, resend, (revision) => {
      onRevisionKnown(revision)
      saved()
      if (mounted.current && pending.current === sent) {
        // Known to have applied from here: what it carried is no longer pending, though the page
        // stays busy until its settings are read.
        setAppliedAt(revision)
      }
    })
    sending.current = false
    // Before anything else reads the status: what it says may now be from older settings.
    const told = revisionTold(outcome, sent.request.expected_revision)
    if (told !== null) {
      onRevisionKnown(told)
    }
    // Leaving abandoned the save while it was in flight, and dropped the draft with it.
    if (!mounted.current || pending.current !== sent) {
      if (outcome.kind === 'saved' || outcome.kind === 'savedUnread') {
        // The page may be open again, over reads made before the save applied. Its settings are
        // read again, not written: only a read that page saw start opens its forms.
        onNewerSettings()
        saved()
      }
      if (outcome.kind === 'conflict') {
        // Refused for its revision: a page open again may hold the settings it was refused over.
        onNewerSettings()
      }
      if (NOTHING_APPLIED.has(outcome.kind)) {
        // Nothing will use the holds it named.
        for (const { hold } of heldCredentials(sent.values)) {
          void releaseHold(client, hold.hold_id)
        }
      }

      return
    }
    if (outcome.kind === 'unconfirmed') {
      setAnswerMissed(true)
      setStatus({ kind: 'unconfirmed' })
      report(form.getValues(), latest.current.base, true)

      return
    }
    if (outcome.kind === 'unprovable' || outcome.kind === 'savedUnread') {
      // Still unsettled for the guard until Reload reads what is saved.
      setAnswerMissed(true)
      setAppliedAt(outcome.kind === 'savedUnread' ? outcome.revision : null)
      setStatus({ kind: outcome.kind })
      if (outcome.kind === 'savedUnread') {
        // The save is known to have applied: what it changed is read now, not at Reload.
        saved()
      }

      return
    }
    pending.current = null
    setFrozen(null)
    setAppliedAt(null)
    settleDeferred(outcome.kind === 'saved')
    if (outcome.kind === 'saved') {
      afterSaved(outcome.settings, sent, outcome.revision, true, saved)
    } else if (outcome.kind === 'conflict') {
      await afterConflict()
    } else if (
      outcome.kind === 'invalid' &&
      outcome.problems.length > 0 &&
      // The refusal is of the draft as sent; a draft edited since is checked at its own Save.
      changesSince(form.getValues(), sent.values).length === 0
    ) {
      afterInvalid(outcome.problems, sent.values)
      report(form.getValues(), latest.current.base, false)
    } else {
      setStatus({ kind: 'failed' })
      report(form.getValues(), latest.current.base, false)
    }
  }

  /** Checks the page, then sends it once. A refused check sends nothing. */
  function save(draft: PageValues = form.getValues()) {
    if (pending.current || elsewhere) {
      return
    }
    if (pageChanges(draft, saved).length === 0) {
      // Nothing to send: the draft was set back to what is saved.
      setStatus({ kind: 'idle' })

      return
    }
    setServerProblems([])
    const refused = pageProblems(draft, presence, expired)
    if (refused.length > 0) {
      setMarking(true)
      const ranOut = refused.filter((problem) => problem.code === 'expired_hold')
      const first = ranOut[0]
      if (first && ranOut.length === refused.length) {
        setStatus({ kind: 'expired', key: first.key as CredentialKey })
      } else {
        setStatus({ kind: 'invalid' })
      }

      return
    }
    const saveId = crypto.randomUUID()
    void settle({
      request: saveRequest(draft, base.revision, saveId),
      values: structuredClone(draft),
      changes: pageChanges(draft, saved).map((change) => change.key),
    })
  }

  /** Saves the other edits without the credential that ran out. */
  function saveRest() {
    if (shown.kind !== 'expired' || !shown.canSaveRest) {
      return
    }
    const { provider, method } = credentialOf(shown.key)
    // Dropped as any credential change is, so the guard hears of a draft left with nothing.
    setCredential(provider, method, null)
    setStatus({ kind: 'idle' })
    save(form.getValues())
  }

  /** Settles the same save after no answer; after a refusal, sends the page as it is now. */
  function tryAgain() {
    if (frozen && status.kind === 'unconfirmed') {
      void settle(frozen, true)

      return
    }
    setStatus({ kind: 'idle' })
    save()
  }

  /**
   * Reads what is saved. After a save whose outcome can't be proven, later edits stay on top;
   * after a change elsewhere, the draft is dropped and its held credentials released.
   */
  async function reload() {
    const sent = frozen
    const before = status
    setStatus({ kind: 'saving' })
    let settings: AgentSettingsDto
    try {
      settings = await client.settings()
    } catch {
      if (mounted.current) {
        // Nothing was learned: Reload stays offered as it was.
        setStatus(before)
      }

      return
    }
    if (!mounted.current) {
      return
    }
    pending.current = null
    setFrozen(null)
    setAppliedAt(null)
    // Whether its holds were taken is unknown: they are neither released nor kept in the draft.
    deferredReleases.current.clear()
    if (sent) {
      // Only a replayed save is known to have applied; the other may never have reached the server.
      afterSaved(settings, sent, appliedAt, appliedUnread)

      return
    }
    publish(settings)
    discardDraft({ onto: settings })
  }

  return {
    form,
    values,
    saved,
    /** The holds the server said ran out, which the draft still names until they are replaced. */
    expired,
    changes,
    problems,
    status: shown,
    /** Whether a save's outcome is still unknown, so no other save can be sent. */
    unsettled: frozen !== null,
    /** The settings were saved elsewhere under unsaved changes: only Reload goes on. */
    changedElsewhere: elsewhere,
    busy: status.kind === 'saving',
    /** How many saves this visit confirmed, so the page can say so and take focus back. */
    savedTimes,
    edited,
    setCredential,
    undoCredential,
    credential,
    save: () => save(),
    saveRest,
    tryAgain,
    reload: () => void reload(),
    discard: () => discardDraft(),
    /** Whether to say the settings were saved: only straight after a confirmed save. */
    announced: announced && changes.length === 0,
    /** The leave prompt, while a navigation waits for its answer. */
    leaving: leaving && leavePrompt(leaving.answer),
  }
}

function namesHold(holdId: string) {
  return (changes: NonNullable<AgentSettingsUpdateDto['credentials']>['claude']) =>
    Object.values(changes ?? {}).some((choice) => 'hold_id' in choice && choice.hold_id === holdId)
}

export type AgentsPage = ReturnType<typeof useAgentsPage>
