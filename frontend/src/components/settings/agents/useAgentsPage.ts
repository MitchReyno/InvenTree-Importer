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
import {
  changesSince,
  credentialKey,
  credentialOf,
  describeProblems,
  draftFields,
  credentialDrafts,
  heldCredentials,
  ownVersions,
  unreadSaves,
  versionAfter,
  pageChanges,
  pageChangesAfter,
  pageProblems,
  pageValues,
  rebaseDraft,
  saveRequest,
  withoutCredential,
  type ChangeKey,
  type CredentialDraft,
  type CredentialKey,
  type PageProblem,
  type PageValues,
  type SentVersion,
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
  /** Settings changed elsewhere; the edits now sit on top of them. */
  | { kind: 'conflict'; at: Date }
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
  | { kind: 'saved'; settings: AgentSettingsDto }
  | { kind: 'savedUnread' }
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
const ATTEMPT_REFUSED: ReadonlySet<string> = new Set(['access_denied', 'invalid_contract'])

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

type Options = {
  client: AgentsClient
  /** The shared settings read, which an untouched page follows. */
  loaded: AgentSettingsDto
  /** Whether each sign-in method's credential is in place, as far as the agent VM has said. */
  presence: CredentialFacts['presence']
  /** Whether a sign-in method has a credential in use; undefined until the agent VM has said. */
  inPlace: (provider: AgentProviderId, method: AgentCredentialMethod) => boolean | undefined
  /** Publishes settings a save or read confirmed to the shared read. */
  publish: (settings: AgentSettingsDto) => void
  /** A save was confirmed, or may have applied; `changes` names what it changed. */
  onSaved: (changes: readonly ChangeKey[]) => void
  /**
   * A save met newer settings while the draft changes a credential, which may be newer too.
   * Reads what is in use again; Save waits for the read to end, however it ends.
   */
  onCredentialConflict: () => Promise<unknown>
  /** A save applied after the page was left: the settings any page now shows are read again. */
  onSavedAfterLeaving: () => void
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
  inPlace,
  publish,
  onSaved,
  onCredentialConflict,
  onSavedAfterLeaving,
  onDirtyChange,
}: Options) {
  const mounted = useMountedRef()
  // The settings the draft sits on. An untouched page follows the read once it is newer; a
  // touched one stays on these until a save, a conflict or Discard moves it.
  const [pinned, setPinned] = useState(loaded)
  const [touched, setTouched] = useState(false)
  const base = touched ? pinned : newestRevision(pinned, loaded)
  const form = useForm<PageValues>({
    defaultValues: pageValues(fieldsOf(base)),
    values: touched ? undefined : pageValues(fieldsOf(base)),
  })
  const [status, setStatus] = useState<StoredStatus>({ kind: 'idle' })
  const [both, setBoth] = useState<readonly ChangeKey[]>([])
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
  // The unsettled save is known to have applied; only the read of what it left is missing.
  const [appliedUnread, setAppliedUnread] = useState(false)
  // The navigation waiting on the leave prompt, so a save that settles everything can let it go.
  // What a conflicted save carried, kept until the newer settings are read: until then the draft
  // can't be told from the settings it started on, so the page stays unsettled.
  const unrebased = useRef<PageValues | null>(null)
  const [conflictUnread, setConflictUnread] = useState(false)
  const departure = useRef<((answer: true | 'stay') => void) | null>(null)
  // Holds a later edit dropped while an unsettled save still names them.
  const deferredReleases = useRef(new Set<string>())
  // The save in flight or unsettled, from the press that sends it until its outcome is known:
  // a second press sends nothing, and its holds aren't released from an older render.
  const pending = useRef<FrozenSave | null>(null)
  const sending = useRef(false)
  // The versions this visit's saves named for credentials, in the order sent. A save known not
  // to have applied is forgotten.
  const [sentVersions, setSentVersions] = useState<readonly SentVersion[]>([])
  // Reads of what is in use that a conflict started and that haven't ended.
  const [inUseReads, setInUseReads] = useState(0)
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
  const changed = new Set(changes.map((change) => change.key))
  // A field set to the newer value is no longer in conflict, and a draft with none left is settled.
  const stillBoth = both.filter((key) => changed.has(key))
  // What a save attempt left behind is about a draft: with no change and no save out, it is over.
  const over =
    changes.length === 0 && frozen === null && !conflictUnread && status.kind !== 'saving'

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

      return inPlace(provider, method) ? 'present' : 'missing'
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
      // A value set back since a conflicted save is still the operator's until the newer settings
      // are read.
      const setBack = unrebased.current ? changesSince(values, unrebased.current) : []
      const keys = new Set([...changes.map((change) => change.key), ...setBack])

      return { sent: 'none', count: keys.size, dropped: [...keys], answer }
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
    const dirty =
      unsettled || unrebased.current !== null || pageChanges(next, fieldsOf(against)).length > 0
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
    // A field set to the newer value is settled, and stays so if it is changed again.
    setBoth((keys) => keys.filter((key) => now.has(key)))
    if (pending.current === null && unrebased.current === null && now.size === 0) {
      // The draft a past attempt spoke of is gone; a new edit starts with nothing said.
      setStatus({ kind: 'idle' })
      setMarking(false)
    }
    report(form.getValues(), against, frozen !== null || unrebased.current !== null)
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

  /**
   * Sets, replaces or clears one sign-in method's credential change, releasing a hold it drops.
   * `next.seen` is the one version in use the agent VM's status showed as the change was made.
   */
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
    // What this page's own saves put in use is its doing, which a later change accounts for:
    // the status the card read may predate a save just confirmed, or one still unsettled.
    const read = next?.seen?.[0]
    const accounted =
      next && read !== undefined ? { ...next, unread: unreadSaves(sentVersions, key, read) } : next
    form.setValue(`credentials.${provider}.${method}`, accounted, { shouldDirty: true })
    setServerProblems((shown) => shown.filter((problem) => problem.key !== key))
    edited()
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
   * run out.
   */
  function discardDraft({ abandon = false } = {}) {
    for (const { hold } of heldCredentials(form.getValues())) {
      release(hold.hold_id)
    }
    if (abandon) {
      pending.current = null
      setFrozen(null)
      setAppliedUnread(false)
      deferredReleases.current.clear()
    }
    unrebased.current = null
    setConflictUnread(false)
    setStatus({ kind: 'idle' })
    setAnnounced(false)
    setBoth([])
    setMarking(false)
    setServerProblems([])
    setExpired(new Set())
    const current = newestRevision(pinned, loaded)
    restart(current, pageValues(fieldsOf(current)), !abandon && frozen !== null)
  }

  async function send(request: AgentSettingsUpdateDto, resend: boolean): Promise<Sent> {
    let answer: Awaited<ReturnType<AgentsClient['saveSettings']>>
    try {
      answer = await client.saveSettings(request)
    } catch (caught) {
      return refusal(caught, resend)
    }
    if (!('replayed' in answer)) {
      return { kind: 'saved', settings: answer }
    }
    // A replay answers only the revision; later saves may have changed the settings since.
    try {
      return { kind: 'saved', settings: await client.settings() }
    } catch {
      return { kind: 'savedUnread' }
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
   * The draft after `sent` was saved as `settings`: edits made since it was sent stay on top, and
   * a credential it carried is in place, so it is no longer a change.
   */
  function afterSaved(settings: AgentSettingsDto, sent: FrozenSave, confirmed = true) {
    const current = form.getValues()
    const rebased = rebaseDraft(current, draftFields(sent.values), fieldsOf(settings)).values
    const credentials = structuredClone(current.credentials)
    for (const provider of ['claude', 'codex'] as const) {
      for (const method of ['subscription', 'api_key'] as const) {
        const carried = sent.values.credentials[provider][method]
        if (!carried) {
          continue
        }
        if (JSON.stringify(credentials[provider][method]) === JSON.stringify(carried)) {
          credentials[provider][method] = null
        }
      }
    }
    unrebased.current = null
    setConflictUnread(false)
    publish(settings)
    // TODO(#967): on an unconfirmed Reload these are the attempted changes, not what was saved.
    onSaved(sent.changes)
    setAnnounced(confirmed)
    if (confirmed) {
      setSavedTimes((times) => times + 1)
    }
    setBoth([])
    setMarking(false)
    setServerProblems([])
    setStatus({ kind: 'idle' })
    restart(settings, { ...rebased, credentials })
  }

  async function afterConflict(sent: FrozenSave) {
    const carried = unrebased.current ?? sent.values
    let newer: AgentSettingsDto
    try {
      newer = await client.settings()
    } catch {
      // Nothing was saved; the next Save meets the same conflict and reads again.
      if (mounted.current) {
        unrebased.current = carried
        setConflictUnread(true)
        setStatus({ kind: 'failed' })
        report(form.getValues(), latest.current.base, true)
      }

      return
    }
    if (!mounted.current) {
      return
    }
    const rebased = rebaseDraft(
      form.getValues(),
      fieldsOf(latest.current.base),
      fieldsOf(newer),
      draftFields(carried),
    )
    unrebased.current = null
    setConflictUnread(false)
    publish(newer)
    if (credentialDrafts(form.getValues()).length > 0) {
      setInUseReads((reads) => reads + 1)
      void onCredentialConflict()
        .catch(() => undefined)
        .finally(() => setInUseReads((reads) => reads - 1))
    }
    // Edits the newer settings already hold leave nothing to check or save.
    const left = pageChanges(rebased.values, fieldsOf(newer)).length > 0
    setBoth(left ? rebased.both : [])
    setStatus(left ? { kind: 'conflict', at: new Date() } : { kind: 'idle' })
    restart(newer, rebased.values)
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

  /** A save known not to have applied put nothing in use. */
  function forgetSent(saveId: string) {
    setSentVersions((sent) => sent.filter((version) => version.saveId !== saveId))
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
    const outcome = await send(sent.request, resend)
    sending.current = false
    // Leaving abandoned the save while it was in flight, and dropped the draft with it.
    if (!mounted.current || pending.current !== sent) {
      if (outcome.kind === 'saved' || outcome.kind === 'savedUnread') {
        // The page may be open again, over reads made before the save applied. Its settings are
        // read again, not written: only a read that page saw start opens its forms.
        onSavedAfterLeaving()
        onSaved(sent.changes)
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
      setStatus({ kind: 'unconfirmed' })
      report(form.getValues(), latest.current.base, true)

      return
    }
    if (outcome.kind === 'unprovable' || outcome.kind === 'savedUnread') {
      // Still unsettled for the guard until Reload reads what is saved.
      setAppliedUnread(outcome.kind === 'savedUnread')
      setStatus({ kind: outcome.kind })
      if (outcome.kind === 'savedUnread') {
        // The save is known to have applied: what it changed is read now, not at Reload.
        onSaved(sent.changes)
      }

      return
    }
    pending.current = null
    setFrozen(null)
    setAppliedUnread(false)
    settleDeferred(outcome.kind === 'saved')
    if (outcome.kind !== 'saved') {
      forgetSent(sent.request.save_id)
    }
    if (outcome.kind === 'saved') {
      afterSaved(outcome.settings, sent)
    } else if (outcome.kind === 'conflict') {
      await afterConflict(sent)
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
    if (pending.current || inUseReads > 0) {
      return
    }
    if (pageChanges(draft, saved).length === 0 && unrebased.current === null) {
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
    setBoth([])
    const saveId = crypto.randomUUID()
    const named = credentialDrafts(draft).map(({ key, draft: change }) => ({
      key,
      saveId,
      version: versionAfter(change),
    }))
    setSentVersions((sent) => [...sent, ...named])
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

  /** Reads what is saved once a save's outcome can't be proven, keeping later edits on top. */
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
    setAppliedUnread(false)
    // Reload takes what is saved: no older conflict is left to read past.
    unrebased.current = null
    setConflictUnread(false)
    // Whether its holds were taken is unknown: they are neither released nor kept in the draft.
    deferredReleases.current.clear()
    if (sent) {
      // Only a replayed save is known to have applied; the other may never have reached the server.
      afterSaved(settings, sent, appliedUnread)

      return
    }
    publish(settings)
    setStatus({ kind: 'idle' })
    restart(settings, pageValues(fieldsOf(settings)))
  }

  return {
    form,
    values,
    saved,
    changes,
    problems,
    both: stillBoth,
    status: shown,
    /** Whether a save's outcome is still unknown, so no other save can be sent. */
    unsettled: frozen !== null || conflictUnread,
    busy: status.kind === 'saving',
    /** A conflict's read of what is in use is still out, so the cards may not show it yet. */
    readingInUse: inUseReads > 0,
    /** How many saves this visit confirmed, so the page can say so and take focus back. */
    savedTimes,
    edited,
    setCredential,
    /**
     * The credential change a save would still carry: none once a save known to have applied
     * carried it, as `changes` says.
     */
    pendingCredential: (provider: AgentProviderId, method: AgentCredentialMethod) =>
      changed.has(credentialKey(provider, method)) ? values.credentials[provider][method] : null,
    /** What this page's own saves may have put in use since a credential's draft change was made. */
    ownVersions: (provider: AgentProviderId, method: AgentCredentialMethod) =>
      ownVersions(
        values.credentials[provider][method],
        credentialKey(provider, method),
        sentVersions,
      ),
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
