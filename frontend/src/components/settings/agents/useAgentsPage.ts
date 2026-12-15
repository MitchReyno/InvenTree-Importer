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
import {
  credentialKey,
  describeProblems,
  draftFields,
  heldCredentials,
  pageChanges,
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
} from './page-draft'
import type { SettingsFields } from './settings-fields'

type AgentsClient = ReturnType<typeof agentsClient>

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

/** The server's refusals that prove a save never applied. Anything else may have. */
const NEVER_APPLIED: ReadonlySet<string> = new Set([
  // Refused before the settings handler ran.
  'access_denied',
  'credential_changed',
  'invalid_contract',
  'save_receipt_mismatch',
])

function fieldsOf(settings: AgentSettingsDto): SettingsFields {
  const { revision: _revision, ...fields } = settings

  return fields
}

function refusal(caught: unknown): Sent {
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

  return NEVER_APPLIED.has(caught.code) ? { kind: 'refused' } : { kind: 'unconfirmed' }
}

type Options = {
  client: AgentsClient
  /** The shared settings read, which an untouched page follows. */
  loaded: AgentSettingsDto
  /** Whether each sign-in method's credential is in place, as far as the agent VM has said. */
  presence: CredentialFacts['presence']
  /** Publishes settings a save or read confirmed to the shared read. */
  publish: (settings: AgentSettingsDto) => void
  /** A save was confirmed, or may have applied; `changes` names what it changed. */
  onSaved: (changes: readonly ChangeKey[]) => void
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
  publish,
  onSaved,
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
  const [status, setStatus] = useState<SaveStatus>({ kind: 'idle' })
  const [both, setBoth] = useState<readonly ChangeKey[]>([])
  // Holds the server said had run out; they stay in the draft, marked, until replaced.
  const [expired, setExpired] = useState<ReadonlySet<string>>(new Set())
  const [serverProblems, setServerProblems] = useState<readonly PageProblem[]>([])
  // Problems are marked once a Save was refused for them, then follow the draft as it is fixed.
  const [marking, setMarking] = useState(false)
  const [frozen, setFrozen] = useState<FrozenSave | null>(null)
  const [leaving, setLeaving] = useState<{ answer: (leave: boolean) => void } | null>(null)
  const [savedTimes, setSavedTimes] = useState(0)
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
  const changes = pageChanges(values, saved)
  const changed = new Set(changes.map((change) => change.key))
  // A field set to the newer value is no longer in conflict, and a draft with none left is settled.
  const stillBoth = both.filter((key) => changed.has(key))
  const shown: SaveStatus =
    status.kind === 'conflict' && changes.length === 0 ? { kind: 'idle' } : status
  const draftProblems = marking ? pageProblems(values, presence, expired) : []
  const problems = [
    ...draftProblems,
    ...serverProblems.filter(
      (problem) => !draftProblems.some((shown) => shown.key === problem.key),
    ),
  ]

  function confirmLeave() {
    return new Promise<boolean | 'stay'>((resolve) => {
      setLeaving({
        answer: (leave) => {
          setLeaving(null)
          if (leave) {
            discardDraft({ abandon: true })
          }
          resolve(leave ? true : 'stay')
        },
      })
    })
  }

  /** Tells the guard whether the page holds unsaved work, from the handler that changed it. */
  function report(next: PageValues, against: AgentSettingsDto, unsettled: boolean) {
    const dirty = unsettled || pageChanges(next, fieldsOf(against)).length > 0
    latest.current.onDirtyChange(dirty, dirty ? confirmLeave : undefined)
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
    report(form.getValues(), against, frozen !== null)
  }

  function release(holdId: string) {
    const unsettled = pending.current
    if (unsettled && Object.values(unsettled.request.credentials ?? {}).some(namesHold(holdId))) {
      // Try again of the unsettled save must still find its hold.
      deferredReleases.current.add(holdId)

      return
    }
    void client
      .releaseCredential({ idempotency_key: crypto.randomUUID(), hold_id: holdId })
      // A hold that isn't released runs out by itself within the hour.
      .catch(() => undefined)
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
    form.setValue(`credentials.${provider}.${method}`, next, { shouldDirty: true })
    const key = credentialKey(provider, method)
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
      deferredReleases.current.clear()
    }
    setStatus({ kind: 'idle' })
    setBoth([])
    setMarking(false)
    setServerProblems([])
    setExpired(new Set())
    const current = newestRevision(pinned, loaded)
    restart(current, pageValues(fieldsOf(current)), !abandon && frozen !== null)
  }

  async function send(request: AgentSettingsUpdateDto): Promise<Sent> {
    let answer: Awaited<ReturnType<AgentsClient['saveSettings']>>
    try {
      answer = await client.saveSettings(request)
    } catch (caught) {
      return refusal(caught)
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
      void client
        .releaseCredential({ idempotency_key: crypto.randomUUID(), hold_id: holdId })
        .catch(() => undefined)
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
    publish(settings)
    onSaved(sent.changes)
    if (confirmed) {
      setSavedTimes((times) => times + 1)
    }
    setBoth([])
    setMarking(false)
    setServerProblems([])
    setStatus({ kind: 'idle' })
    restart(settings, { ...rebased, credentials })
  }

  async function afterConflict() {
    let newer: AgentSettingsDto
    try {
      newer = await client.settings()
    } catch {
      // Nothing was saved; the next Save meets the same conflict and reads again.
      setStatus({ kind: 'failed' })

      return
    }
    if (!mounted.current) {
      return
    }
    const rebased = rebaseDraft(form.getValues(), fieldsOf(latest.current.base), fieldsOf(newer))
    publish(newer)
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
      const [, provider, method] = problem.field.split('.') as [
        string,
        AgentProviderId,
        AgentCredentialMethod,
      ]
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
      const key = first.field as CredentialKey
      const rest = pageProblems(withoutCredential(form.getValues(), key), presence, nowExpired)
      setStatus({ kind: 'expired', key, canSaveRest: rest.length === 0 })

      return
    }
    setStatus({ kind: 'invalid' })
  }

  async function settle(sent: FrozenSave) {
    if (sending.current) {
      return
    }
    sending.current = true
    pending.current = sent
    setStatus({ kind: 'saving' })
    const outcome = await send(sent.request)
    sending.current = false
    // Leaving abandoned the save while it was in flight.
    if (!mounted.current || pending.current !== sent) {
      return
    }
    if (outcome.kind === 'unconfirmed') {
      setFrozen(sent)
      setStatus({ kind: 'unconfirmed' })
      report(form.getValues(), latest.current.base, true)

      return
    }
    if (outcome.kind === 'unprovable' || outcome.kind === 'savedUnread') {
      // Still unsettled for the guard until Reload reads what is saved.
      setFrozen(sent)
      setStatus({ kind: outcome.kind })

      return
    }
    pending.current = null
    setFrozen(null)
    settleDeferred(outcome.kind === 'saved')
    if (outcome.kind === 'saved') {
      afterSaved(outcome.settings, sent)
    } else if (outcome.kind === 'conflict') {
      await afterConflict()
    } else if (outcome.kind === 'invalid' && outcome.problems.length > 0) {
      afterInvalid(outcome.problems, sent.values)
      report(form.getValues(), latest.current.base, false)
    } else {
      setStatus({ kind: 'failed' })
      report(form.getValues(), latest.current.base, false)
    }
  }

  /** Checks the page, then sends it once. A refused check sends nothing. */
  function save(draft: PageValues = form.getValues()) {
    if (pending.current) {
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
        const key = first.key as CredentialKey
        const rest = pageProblems(withoutCredential(draft, key), presence, expired)
        setStatus({ kind: 'expired', key, canSaveRest: rest.length === 0 })
      } else {
        setStatus({ kind: 'invalid' })
      }

      return
    }
    setBoth([])
    void settle({
      request: saveRequest(draft, base.revision, crypto.randomUUID()),
      values: structuredClone(draft),
      changes: pageChanges(draft, saved).map((change) => change.key),
    })
  }

  /** Saves the other edits without the credential that ran out. */
  function saveRest() {
    if (status.kind !== 'expired') {
      return
    }
    const [, provider, method] = status.key.split('.') as [
      string,
      AgentProviderId,
      AgentCredentialMethod,
    ]
    form.setValue(`credentials.${provider}.${method}`, null, { shouldDirty: true })
    setStatus({ kind: 'idle' })
    save(form.getValues())
  }

  /** Settles the same save after no answer; after a refusal, sends the page as it is now. */
  function tryAgain() {
    if (frozen && status.kind === 'unconfirmed') {
      void settle(frozen)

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
    // Whether its holds were taken is unknown: they are neither released nor kept in the draft.
    deferredReleases.current.clear()
    if (sent) {
      // Only a replayed save is known to have applied; the other may never have reached the server.
      afterSaved(settings, sent, before.kind === 'savedUnread')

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
    unsettled: frozen !== null,
    busy: status.kind === 'saving',
    /** How many saves this visit confirmed, so the page can say so and take focus back. */
    savedTimes,
    edited,
    setCredential,
    save: () => save(),
    saveRest,
    tryAgain,
    reload: () => void reload(),
    discard: () => discardDraft(),
    /** The leave prompt, while a navigation waits for its answer. */
    leaving,
  }
}

function namesHold(holdId: string) {
  return (changes: NonNullable<AgentSettingsUpdateDto['credentials']>['claude']) =>
    Object.values(changes ?? {}).some((choice) => 'hold_id' in choice && choice.hold_id === holdId)
}

export type AgentsPage = ReturnType<typeof useAgentsPage>
