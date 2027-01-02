import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Controller, useForm } from 'react-hook-form'
import styled from 'styled-components'
import { color, size, space } from '#/theme/generated/tokens'
import {
  media,
  AutosaveStatus,
  EventTime,
  type AutosaveState,
  Heading,
  Link,
  Panel,
  Small,
  Banner,
  Button,
} from '#/components/ui'
import { TextField, SharedTagsInput, Fieldset, Form, Input, Label, TextArea } from '#/forms'
import {
  sameSaved,
  stockDefaults,
  type CaptureBatchSettingsChangeDto,
  type CaptureDefaultLocationSettingDto,
  type CaptureReferenceDraftDto,
  type MediaReceiptDto,
  type OperatorReviewDto,
  type StockDefaultField,
} from '@invimport/contracts'
import type {
  CaptureObserve,
  InstructionText,
  CaptureWorkspaceProps,
  SettingsPorts,
  Snapshot,
} from '#/capture/types'
import {
  changedFields,
  discardedForm,
  followedStockDefaults,
  orderProblems,
  referenceLabel,
  savedValues,
  settingsChange,
  settingsDraft,
  settingsForm,
  settingsValues,
  stockDefaultConflicts,
  stockDefaultFields,
  stockDefaultsProblem,
  supplierName,
  supplierUnset,
  unsavableSettings,
  withOrder,
  type SettingsForm,
  type SettingsValues,
} from '#/capture/settings-model'
import {
  SETTINGS_UNITS,
  afterChange,
  afterInstructions,
  afterSave,
  mergeSaved,
  putBack,
  sameUnit,
  withLogo,
  withPermissionsEnded,
  type SettingsDraft,
  type Unit,
} from '#/capture/settings-merge'
import { heldFields, orderRefusal, orderWords } from '#/capture/order-refusal'
import type { QueueState } from '#/capture/save-queue'
import { useBatchOrder } from '#/capture/useBatchOrder'
import { keepQuestion } from '#/capture/keep-question'
import { revisionAfter } from '#/operator/revision-after'
import { useSaveQueue } from '#/capture/useSaveQueue'
import { holdsSettings, orderSpent } from '#/changes/orders'
import { useWriteGate, useWritesBlocked } from '#/context'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { classifyFailure, refusedForAccess } from '#/operator/command-failure'
import { useCatalogue } from '#/catalogue/useCatalogue'
import { DefaultLocationField } from './DefaultLocationField'
import { HeldSupplier } from './HeldSupplier'
import { PurchaseOrderPreview } from './PurchaseOrderPreview'
import { PurchaseOrderSettings } from './PurchaseOrderSettings'
import { StockDefaults } from './StockDefaults'
import { SupplierField, type LogoUpload } from './SupplierField'
import { useApprovalTarget } from '#/header/approval-target'
import { batchHref } from '#/navigation/batch-route'
import { supplierClash } from '#/records/catalogue-drafts'
import { reportDirty, type DirtyReport } from '#/navigation/unsaved-changes'

type Props = Pick<CaptureWorkspaceProps, 'operatorReview'> & {
  observe: CaptureObserve
  reload?: () => Promise<void>
  batch: Snapshot
  ports?: SettingsPorts
  /** An evidence change is pending; settings wait so the two commands cannot race. */
  paused?: boolean
  /** Where the batch notes field is drawn; Capture puts it in the evidence card. */
  notesTarget?: HTMLElement | null
  /** On a phone the fields fold behind a summary; folded fields stay mounted, keeping drafts. */
  collapsible?: boolean
  onDirty: DirtyReport
}

type LogoPayload = { upload_id: string; draft_id: string }
type LogoResult = { receipt: MediaReceiptDto; draftId: string }

const MAX_INSTRUCTION_CHARACTERS = 8192
const RECONCILE_RETRY_MS = 2000
const LOGO_UNCONFIRMED = 'Logo upload not confirmed. Retry the same upload or reload saved values.'
const LOGO_HELD = 'The logo isn’t uploaded yet. It goes with Try again, once you have access.'
const LOGO_REFUSED = 'The logo was refused. Choose a PNG or JPEG image within the size limit.'
const LOGO_CROWDED_OUT =
  'The logo wasn’t uploaded, as other photos were being added to the batch. Choose it again.'
const LOGO_UPLOAD_UNCONFIRMED = 'Not confirmed · it may or may not have been uploaded.'
const KEEP_WAITS = 'Keep my edits waits for the supplier’s logo to finish uploading.'
/** How often one upload is sent when other media added to the batch keeps refusing it. */
const LOGO_SENDS = 3

/** Reads what an upload is checked against. Nothing was sent if that fails, so it can be retried. */
async function readMediaRevision(read: () => Promise<string>) {
  try {
    return await read()
  } catch (error) {
    const held = refusedForAccess(error) || error instanceof WritesBlocked
    throw held ? error : new Error('media_revision_unread', { cause: error })
  }
}

/** The settings an order is made with. */
const ORDER_MADE_WITH = ['supplier', 'order_number', 'purchase_date'] as const

const latestInstructions = (review: OperatorReviewDto | undefined) =>
  review?.instructions.find((item) => item.group_id === null)

const instructionsIn = (review: OperatorReviewDto | undefined) =>
  latestInstructions(review)?.text ?? ''

const newer = (candidate: string, current: string) => BigInt(candidate) > BigInt(current)

function laneState(state: QueueState, lane: string): AutosaveState {
  const status = state.lanes[lane] ?? 'saved'
  if (!state.connected && status !== 'saved') {
    return 'disconnected'
  }
  return state.blocked === 'no_access' && status === 'pending' ? 'no_access' : status
}

/**
 * Batch settings autosave. Valid edits are sent through one per-batch serialized queue after an
 * idle debounce or blur; Custom instructions use their own command in the same queue.
 */
export function BatchSettingsPanel({
  batch,
  ports,
  paused = false,
  notesTarget,
  collapsible = false,
  operatorReview,
  observe,
  reload,
  onDirty,
}: Props) {
  const [queue, state] = useSaveQueue(batch.revision)
  const noAccess = useWritesBlocked() === 'no_access'
  useEffect(() => {
    queue.setAccess(!noAccess)
  }, [noAccess, queue])
  const [initial] = useState(() => settingsForm(batch, instructionsIn(operatorReview)))
  const { control, register, getValues, setValue, reset, watch } = useForm<SettingsForm>({
    defaultValues: initial,
  })
  const instructionRecord = latestInstructions(operatorReview)
  const [logo, setLogo] = useState<LogoUpload>({ state: 'idle' })
  const composing = useRef(false)
  const [composingText, setComposingText] = useState(false)
  // Keep my edits is reading what is saved.
  const [keeping, setKeeping] = useState(false)
  const [tagPending, setTagPending] = useState(false)
  // Remounting the tag input clears text typed but not yet added.
  const [tagInput, setTagInput] = useState(0)
  const textEdit = useRef(false)
  const reviewRead = useRef(operatorReview !== undefined)
  const files = useRef(new Map<string, File>())
  // By the upload's key, so that sending one again repeats it exactly.
  const mediaRevisions = useRef(new Map<string, string>())
  const gate = useWriteGate()
  const connected = ports?.connected ?? false
  // The mounting read is current; only a later reconnection must reconcile before writes.
  const reconciled = useRef(connected)
  const [readAttempt, setReadAttempt] = useState(0)
  const editable = ports !== undefined && connected && !batch.archived && !paused
  const writesTo = useApprovalTarget()
  const locations = useCatalogue(ports?.catalogue, batch.id, 'location', editable)
  const suppliers = useCatalogue(ports?.catalogue, batch.id, 'supplier', editable)
  const values = watch()
  const { order: heldOrder, refresh: refreshOrder } = useBatchOrder(batch, ports?.workspace)
  // An order that is on can be turned off wherever the app now writes.
  // TODO(#1895): nothing here says that this app can't make the order that is on.
  const ordersShown = writesTo?.purchaseOrders || values.intent.purchase_order?.enabled
  const orderHolds = heldOrder ? holdsSettings(heldOrder) : false
  // Why the last change to the order was put back, until the next change to a setting.
  const [orderRefused, setOrderRefused] = useState<string | null>(null)

  // Batch rebuilds its ports on every render, so Effects read the latest through this ref.
  const latest = useRef({
    ports,
    attachLogo,
    batch,
    savedInstructions,
    savedSettings,
    refusedSettings,
    readNewer,
  })
  useEffect(() => {
    latest.current = {
      ports,
      attachLogo,
      batch,
      savedInstructions,
      savedSettings,
      refusedSettings,
      readNewer,
    }
  })
  const hasPorts = ports !== undefined
  const instructionLane = Boolean(ports?.instruct) && operatorReview !== undefined
  const logoLane = Boolean(ports?.uploadLogo && ports.mediaRevision)

  // Registers the save queue's lanes; each lane's spec reads the latest ports when it sends.
  useEffect(() => {
    if (!hasPorts) {
      return
    }
    queue.register<CaptureBatchSettingsChangeDto, Snapshot>('settings', {
      send: (change, revision, key) => latest.current.ports!.save(change, revision, key),
      revisionOf: (snapshot) => snapshot.revision,
      onAcknowledged: (snapshot, change) => latest.current.savedSettings(snapshot, change),
      onRejected: () => void latest.current.refusedSettings(),
      onConflict: () => latest.current.readNewer(),
    })
    if (instructionLane) {
      queue.register<InstructionText, OperatorReviewDto>('instructions', {
        send: (edit, revision, key) => latest.current.ports!.instruct!(edit, revision, key),
        revisionOf: (_review, revision) => revisionAfter(revision),
        onAcknowledged: (review, edit) => latest.current.savedInstructions(review, edit),
        onConflict: () => latest.current.readNewer(),
      })
    }
    if (logoLane) {
      queue.register<LogoPayload, LogoResult>('logo', {
        send: async ({ upload_id, draft_id }, _revision, key, stillWanted) => {
          const { mediaRevision, uploadLogo } = latest.current.ports!
          const accessHeld = gate?.watchAccess()
          const file = files.current.get(upload_id)!
          for (let sends = 1; ; sends += 1) {
            const revision =
              mediaRevisions.current.get(key) ?? (await readMediaRevision(mediaRevision!))
            if (!stillWanted()) {
              throw new Error('logo_no_longer_wanted')
            }
            // TODO(#1930): Try again pressed before the read answers has to be pressed again.
            if (accessHeld?.() === false) {
              throw new WritesBlocked('no_access')
            }
            mediaRevisions.current.set(key, revision)
            try {
              const receipt = await uploadLogo!(file, 'Supplier logo', revision, key)
              return { receipt, draftId: draft_id }
            } catch (error) {
              if (classifyFailure(error).kind !== 'conflict') {
                throw error
              }
              // Refused for other media added since, so nothing was saved and it can go over that.
              mediaRevisions.current.delete(key)
              if (sends === LOGO_SENDS) {
                throw error
              }
            }
          }
        },
        // An upload leaves the batch's own revision as it was.
        revisionOf: (_result, revision) => revision,
        onAcknowledged: (result) => latest.current.attachLogo(result),
        onRejected: ({ upload_id }, { kind }) => {
          // One chosen since is still to be sent.
          if (queue.waiting<LogoPayload>('logo')?.upload_id === upload_id) {
            queue.discard('logo')
            setLogo({
              state: 'failed',
              message: kind === 'conflict' ? LOGO_CROWDED_OUT : LOGO_REFUSED,
            })
          }
        },
        independent: true,
      })
    }
  }, [queue, gate, hasPorts, instructionLane, logoLane])

  // Only drafts nothing has been sent for can be dropped here; sent or unconfirmed saves keep
  // their own recovery, so they stay unsaved work the notice doesn't name.
  const discardable = (state.dirty || tagPending) && queue.canDiscardLocally()
  const discardRef = useRef(discardUnsent)
  useEffect(() => {
    discardRef.current = discardUnsent
  })
  const [named] = useState(() => [
    { label: 'the batch settings', discard: () => discardRef.current() },
  ])
  useEffect(() => {
    reportDirty(onDirty, state.dirty || composingText || tagPending, discardable ? named : [])
  }, [composingText, discardable, named, onDirty, state.dirty, tagPending])

  /** An input event made a draft; it can be dropped here while nothing is sent. */
  function reportEdited() {
    reportDirty(onDirty, true, queue.canDiscardLocally() ? named : [])
  }

  const shownLogo: LogoUpload =
    state.unconfirmed === 'logo'
      ? { state: 'failed', message: LOGO_UNCONFIRMED }
      : state.blocked === 'no_access' && logo.state === 'uploading'
        ? { state: 'failed', message: LOGO_HELD }
        : logo

  const currentDraft = () => settingsDraft(getValues())

  /** Shows a step's outcome, leaving every field it didn't change as typed. */
  function show(next: SettingsDraft) {
    for (const [name, value] of Object.entries(changedFields(currentDraft(), next))) {
      setValue(name as keyof SettingsForm, value)
    }
  }

  // Instructions can arrive after Capture, and newer ones at any time. They follow until edited.
  const followInstructions = useEffectEvent((review: OperatorReviewDto) => {
    // A review read before this page's last save would bring back what that save replaced.
    if (reviewRead.current && newer(state.revision, review.revision)) {
      return
    }
    reviewRead.current = true
    const draft = currentDraft()
    const saved = { ...draft.base, instructions: instructionsIn(review) }
    const { draft: next } = mergeSaved(draft, saved, {
      units: ['instructions'],
      permitted: new Set(),
    })
    if (next.base.instructions !== draft.base.instructions) {
      show(next)
      restateInstructions()
    }
  })
  useEffect(() => {
    // The page's own save answers for itself first, so its text isn't taken for someone else's.
    if (operatorReview && !composingText && !queue.awaitsAnswer('instructions')) {
      followInstructions(operatorReview)
    }
  }, [composingText, operatorReview, queue, state])

  /** A field left as it is can still be based on a value from before what was saved since. */
  const followSaved = useEffectEvent(() => {
    const draft = currentDraft()
    const saved = savedValues(batch, draft.base.instructions)
    show(mergeSaved(draft, saved, { units: SETTINGS_UNITS, permitted: new Set() }).draft)
    followDefaults(batch)
  })

  // A clean editor follows the saved values; a dirty one keeps its draft for explicit handling.
  useEffect(() => {
    // Composed text has not reached the queue yet, so composition also keeps the draft.
    if (state.dirty || composingText || newer(state.revision, batch.revision)) {
      return
    }
    if (newer(batch.revision, state.revision)) {
      queue.reset(batch.revision)
      // The instructions follow their own read.
      reset(settingsForm(batch, getValues('base.instructions')))
    } else {
      followSaved()
    }
  }, [batch, composingText, getValues, queue, reset, state.dirty, state.revision])

  // The queue's connection gate: after a disconnect, current state is read before writes resume.
  useEffect(() => {
    if (!hasPorts) {
      return
    }
    if (!connected) {
      reconciled.current = false
      queue.setConnected(false)
      return
    }
    if (reconciled.current) {
      queue.setConnected(true)
      return
    }
    // A read that started before a later disconnect is dropped, and a fresh one is issued.
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    latest.current.ports!.read().then(
      (snapshot) => {
        if (cancelled) {
          return
        }
        reconciled.current = true
        latest.current.ports?.accept(snapshot)
        queue.setConnected(true)
      },
      () => {
        if (!cancelled) {
          retry = setTimeout(() => setReadAttempt((value) => value + 1), RECONCILE_RETRY_MS)
        }
      },
    )
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [connected, hasPorts, queue, readAttempt])

  async function adoptRead(revision: string) {
    try {
      const snapshot = await ports!.read()
      if (!newer(revision, snapshot.revision)) {
        ports!.accept(snapshot)
      }
    } catch {
      // The queue already holds the acknowledged revision; the next read reconciles the view.
    }
  }

  /** The page keeps its batch while settings are unsaved, so a conflict has to read the newer one. */
  function readNewer() {
    void adoptRead(queue.state().revision)
  }

  function schedule() {
    queueSettings(latest.current.batch)
  }

  /** Queues the settings as checked against `current`, which a read just taken can be. */
  function queueSettings(current: Snapshot) {
    setOrderRefused(null)
    const immediate = !textEdit.current
    textEdit.current = false
    reportEdited()
    if (composing.current) {
      return
    }
    show(afterChange(currentDraft()))
    const values = getValues()
    const change = settingsChange(values, values.base, current)
    if (change === 'invalid') {
      queue.invalid('settings')
    } else {
      queue.update('settings', change, { immediate })
    }
  }

  /** The lane stays once the review was read, though a newer batch leaves it unread for a while. */
  const hasInstructions = () => queue.state().lanes.instructions !== undefined

  /** A logo is waiting, being sent or unconfirmed, so its supplier is about to change by itself. */
  const logoOnItsWay = () => (queue.state().lanes.logo ?? 'saved') !== 'saved'

  /** What saving the instructions would send, or null when they are as saved. */
  function instructionsEdit(): InstructionText | null | 'invalid' {
    const { instructions: text, base } = getValues()
    if ([...text].length > MAX_INSTRUCTION_CHARACTERS) {
      return 'invalid'
    }
    return text === base.instructions ? null : { text, base: base.instructions }
  }

  function queueInstructions({ immediate = false } = {}) {
    show(afterChange(currentDraft()))
    const edit = instructionsEdit()
    if (edit === 'invalid') {
      queue.invalid('instructions')
    } else {
      queue.update('instructions', edit, { immediate })
    }
  }

  function restateInstructions() {
    const edit = instructionsEdit()
    if (hasInstructions() && edit !== 'invalid') {
      queue.restate('instructions', edit)
    }
  }

  function scheduleText() {
    textEdit.current = true
    schedule()
  }

  function updateInstructions(text: string) {
    setValue('instructions', text)
    reportEdited()
    if (!composing.current) {
      queueInstructions()
    }
  }

  function setLocation(
    value: CaptureDefaultLocationSettingDto,
    drafts: CaptureReferenceDraftDto[],
  ) {
    setValue('defaultLocation', value)
    setValue('drafts', drafts)
    schedule()
  }

  function uploadLogo(file: File, draftId: string) {
    // TODO(#1935): a file too large to upload should be refused here, before anything is read.
    const upload_id = crypto.randomUUID()
    files.current.set(upload_id, file)
    setLogo({ state: 'uploading' })
    reportEdited()
    queue.update('logo', { upload_id, draft_id: draftId }, { immediate: true })
  }

  function attachLogo({ receipt, draftId }: LogoResult) {
    setLogo({ state: queue.waiting('logo') ? 'uploading' : 'idle' })
    const { evidence_id, version } = receipt
    show(withLogo(currentDraft(), draftId, { evidence_id, version_id: version.id }))
    schedule()
  }

  /** Gives up on a logo that isn't uploading, so that nothing waits for it. */
  function dropLogo() {
    queue.discard('logo')
    setLogo({ state: 'idle' })
    // The button that was pressed leaves.
    ;(keepButton.current ?? heading.current ?? foldButton.current)?.focus()
  }

  /** Says again what the settings would change; when that is sent stays as it was. */
  function restateSettings(current: Snapshot) {
    const values = getValues()
    const waiting = settingsChange(values, values.base, current)
    if (waiting === 'invalid') {
      queue.invalid('settings')
    } else {
      queue.restate('settings', waiting)
    }
  }

  /** What this save changed is now what those fields were taken from. */
  function savedSettings(snapshot: Snapshot, change: CaptureBatchSettingsChangeDto) {
    show(afterSave(currentDraft(), change, savedValues(snapshot, '')))
    setValue('stockBase', stockDefaults(snapshot.stock))
    restateSettings(snapshot)
    ports!.accept(snapshot)
  }

  function savedInstructions(review: OperatorReviewDto, { text }: InstructionText) {
    show(afterInstructions(currentDraft(), text))
    restateInstructions()
    void adoptRead(review.revision)
  }

  /** A default saved since the fields took it is read, so each one shows what it holds now. */
  async function refusedSettings() {
    const { failure } = queue.state()
    if (failure?.code === 'order_ended') {
      startAnotherOrder()
      return
    }
    const refusal = orderRefusal(failure, heldOrder)
    if (refusal) {
      putOrderBack(heldFields(failure))
      setOrderRefused(refusal)
      refreshOrder()
      return
    }
    if (failure?.code !== 'stock_field_changed') {
      return
    }
    try {
      const snapshot = await ports!.read()
      ports!.accept(snapshot)
      // Defaults the operator left alone follow; only those they changed wait for a choice.
      if (followDefaults(snapshot)) {
        queueSettings(snapshot)
      }
    } catch {
      // The refusal stays shown; reading again on reconnection shows the defaults.
    }
  }

  /**
   * Shows the settings an order refused as they are saved, and sends whatever else was changed with
   * them. A refusal that names none is of the order being left, so it is the batch's order again.
   */
  function putOrderBack(fields: readonly string[]) {
    const units = ORDER_MADE_WITH.filter((unit) => fields.includes(unit))
    if (units.length) {
      restoreOrder(units)
      return
    }
    const saved = savedValues(batch, '').settings.purchase_order
    if (saved) {
      const { draft_id, enabled } = saved
      setValue('intent.purchase_order', {
        ...saved,
        ...getValues('intent.purchase_order'),
        draft_id,
        enabled,
      })
    }
    queueSettings(batch)
  }

  function restoreOrder(units: readonly Unit[]) {
    show(putBack(currentDraft(), savedValues(batch, ''), units))
    queueSettings(batch)
  }

  /** The order was left because it had ended, so turning it on again means another. */
  function startAnotherOrder() {
    const order = getValues('intent.purchase_order')!
    setValue('intent.purchase_order', { ...order, draft_id: crypto.randomUUID() })
    queueSettings(latest.current.batch)
  }

  // A round approved elsewhere can take what was still being entered here.
  const heldNow = useEffectEvent(() => {
    const { values } = currentDraft()
    const saved = savedValues(batch, '')
    if (ORDER_MADE_WITH.some((unit) => !sameUnit(unit, values, saved))) {
      restoreOrder(ORDER_MADE_WITH)
    }
  })
  useEffect(() => {
    if (orderHolds) {
      heldNow()
    }
  }, [orderHolds])

  /** Moves each default the operator left alone to the value saved since; true if any moved. */
  function followDefaults(snapshot: Snapshot) {
    const next = followedStockDefaults(getValues(), snapshot)
    if (!next) {
      return false
    }
    setValue('stock', next.stock)
    setValue('stockBase', next.stockBase)
    return true
  }

  /** Sends the operator's own value over a default saved since, now edited from it. */
  function keepStockDefault(field: StockDefaultField) {
    const saved = stockDefaults(batch.stock)
    setValue('stockBase', { ...getValues('stockBase'), [field]: saved[field] })
    schedule()
  }

  /** Shows the default saved since in place of the operator's value. */
  function takeStockDefault(field: StockDefaultField) {
    const saved = stockDefaults(batch.stock)
    for (const [key, value] of Object.entries(stockDefaultFields(field, saved[field]))) {
      setValue(`stock.${key as keyof SettingsValues['stock']}`, value)
    }
    setValue('stockBase', { ...getValues('stockBase'), [field]: saved[field] })
    schedule()
  }

  /** What the operator is told before Keep my edits, with `current` as the newest batch read. */
  const questionFor = (current: Snapshot, form: SettingsForm) =>
    keepQuestion(current, form, { unread: !newer(current.revision, queue.state().revision) })

  /**
   * Allows each draft as it is at the press over the value read now. What wasn't changed here
   * takes its saved value.
   */
  async function keepEdits() {
    setKeeping(true)
    const asked = questionFor(batch, getValues())
    try {
      const pressed = withPermissionsEnded(currentDraft())
      // Read first, so that the batch is at least as new as the instructions.
      const review = sameUnit('instructions', pressed.values, pressed.base)
        ? undefined
        : await ports!.readReview?.()
      const snapshot = await ports!.read()
      ports!.accept(snapshot)
      // The page now names what was read. Anything it didn't name at the press is asked about first.
      const question = questionFor(snapshot, getValues())
      const named = !question || sameSaved(question, asked)
      // A logo chosen since would change a draft allowed here.
      if (named && queue.state().conflict && !composing.current && !logoOnItsWay()) {
        replaceSaved(pressed, snapshot, review)
      }
    } catch {
      // Remain blocked; the alert stays visible with its recovery actions.
    } finally {
      setKeeping(false)
    }
  }

  function replaceSaved(
    pressed: SettingsDraft,
    snapshot: Snapshot,
    review: OperatorReviewDto | undefined,
  ) {
    const now = withPermissionsEnded(currentDraft())
    const units: Unit[] = [...SETTINGS_UNITS, ...(review ? (['instructions'] as const) : [])]
    const { draft, conflicts } = mergeSaved(now, savedValues(snapshot, instructionsIn(review)), {
      units,
      permitted: new Set(units),
    })
    // A draft changed since the press wasn't the one allowed, so the conflict stays.
    if (conflicts.some((unit) => !sameUnit(unit, now.values, pressed.values))) {
      return
    }
    show(draft)
    followDefaults(snapshot)
    // A default the operator changed that was saved since holds the draft until they choose.
    queueSettings(snapshot)
    if (hasInstructions()) {
      queueInstructions({ immediate: true })
    }
    queue.rebase(snapshot.revision)
  }

  /**
   * Navigation hears new pending tag text synchronously. Clearing waits for the dirty effect, so
   * an unmounting input can never report the panel dirty after its owner reported clean.
   */
  function reportTagPending(pending: boolean) {
    setTagPending(pending)
    if (pending) {
      reportEdited()
    }
  }

  function discardUnsent() {
    if (!queue.discardDrafts()) {
      return
    }
    setTagInput((value) => value + 1)
    reset(discardedForm(getValues()))
    setLogo({ state: 'idle' })
  }

  function flushAll() {
    if (composing.current) {
      return
    }
    queue.flush('settings')
    if (state.lanes.instructions) {
      queue.flush('instructions')
    }
  }

  const [open, setOpen] = useState(false)
  const fields = useRef<HTMLFormElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const foldButton = useRef<HTMLButtonElement>(null)
  const keepButton = useRef<HTMLButtonElement>(null)
  const foldFocused = useRef(false)
  // Folding at the breakpoint must not hide the field being edited, so the fold opens instead.
  useEffect(() => {
    if (collapsible && fields.current?.contains(document.activeElement)) {
      setOpen(true)
    }
    // The fold button leaves with the phone layout; its focus moves to the plain heading.
    if (!collapsible && foldFocused.current && document.activeElement === document.body) {
      heading.current?.focus()
    }
    foldFocused.current = false
  }, [collapsible])
  const summary = settingsSummary(batch, values)
  const titleInvalid = !values.title.trim()
  const unsavable = unsavableSettings(values, values.base, batch)
  // Whichever lane it holds, a logo's included, this line offers the way on.
  const heldForAccess = state.connected && state.blocked === 'no_access'
  const settingsStatus =
    heldForAccess || (noAccess && state.dirty) ? 'no_access' : laneState(state, 'settings')
  // The server refuses a supplier draft named like a manufacturer draft; say which and what to do.
  const nameTaken =
    state.failure?.code === 'company_draft_name_taken'
      ? supplierClash(batch, values.drafts)
      : undefined
  const refused = nameTaken ?? orderWords(state.failure)
  const keepWaits = logoOnItsWay()
  const question = state.conflict ? questionFor(batch, values) : null
  // One being sent has a time limit. One that can't go by itself waits for the operator.
  const logoStuck =
    state.lanes.logo === 'pending' && (state.unconfirmed || heldForAccess || !state.connected)

  return (
    <Settings role="region" aria-labelledby="batch-settings-title" data-area="settings">
      <Head>
        {collapsible ? (
          <Heading id="batch-settings-title">
            <Fold
              ref={foldButton}
              type="button"
              onFocus={() => {
                foldFocused.current = true
              }}
              onBlur={(event) => {
                if (event.relatedTarget) {
                  foldFocused.current = false
                }
              }}
              aria-expanded={open}
              aria-controls="batch-settings-fields"
              onClick={() => setOpen(!open)}
            >
              Batch settings
              {summary.length > 0 && <Small as="span"> · {summary.join(' · ')}</Small>}
            </Fold>
          </Heading>
        ) : (
          <Heading id="batch-settings-title" ref={heading} tabIndex={-1}>
            Batch settings
          </Heading>
        )}
        <AutosaveStatus
          label="Batch settings"
          state={settingsStatus}
          revision={state.revision}
          messages={refused ? { rejected: `Not saved · ${refused}` } : undefined}
          retryLabel="Try again"
          onRetry={noAccess ? undefined : () => queue.tryAgain()}
        />
      </Head>
      {!ports && (
        <div role="status">
          <Banner tone="plain">Settings editing is unavailable in this view.</Banner>
        </div>
      )}
      {/* Lost access has its own notice, above the page. */}
      {ports && !connected && !noAccess && (
        <div role="status">
          <Banner tone="warn">
            Application connection unavailable. Settings are read-only until it returns; unsaved
            edits stay on this page.
          </Banner>
        </div>
      )}
      {paused && (
        <div role="status">
          <Banner tone="info">
            Finish or discard the evidence change to continue editing settings.
          </Banner>
        </div>
      )}
      {state.conflict && (
        <AutosaveStatus
          label="Batch settings"
          state="conflict"
          revision={state.revision}
          onReload={reload}
        />
      )}
      {state.conflict && (
        <Small as="div" role="status">
          {question?.lead}
          {question && question.replaced.length > 0 && (
            <ul>
              {question.replaced.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          )}
        </Small>
      )}
      {state.conflict && (
        <Button
          ref={keepButton}
          busy={keeping}
          disabledReason={keepWaits ? KEEP_WAITS : undefined}
          reasonDisplay="quiet"
          onClick={() => void keepEdits()}
        >
          Keep my edits and save them over the newer version
        </Button>
      )}
      {state.conflict && <Small role="status">{keepWaits && KEEP_WAITS}</Small>}
      {state.unconfirmed && (
        <AutosaveStatus
          label={state.unconfirmed === 'logo' ? 'Supplier logo' : 'Batch settings'}
          state="unconfirmed"
          revision={state.revision}
          messages={
            state.unconfirmed === 'logo' ? { unconfirmed: LOGO_UPLOAD_UNCONFIRMED } : undefined
          }
          onRetry={state.connected ? () => queue.retry() : undefined}
          onReload={state.conflict ? undefined : reload}
        />
      )}
      {logoStuck && <Button onClick={dropLogo}>Don’t use this logo</Button>}
      {ports && !connected && (state.dirty || tagPending) && queue.canDiscardLocally() && (
        <Button onClick={discardUnsent}>Discard unsent settings edits</Button>
      )}
      <Form
        ref={fields}
        id="batch-settings-fields"
        hidden={collapsible && !open}
        onSubmit={(event) => event.preventDefault()}
        onBlur={flushAll}
        onCompositionStart={() => {
          composing.current = true
          setComposingText(true)
          queue.suspend()
        }}
        onCompositionEnd={(event) => {
          composing.current = false
          setComposingText(false)
          const target = event.target as HTMLElement
          if (target instanceof HTMLTextAreaElement && target.dataset.lane === 'instructions') {
            updateInstructions(target.value)
            // A logo uploaded meanwhile changed the settings too, and nothing else would send it.
            const values = getValues()
            if (settingsChange(values, values.base, batch)) {
              scheduleText()
            }
          } else {
            scheduleText()
          }
          queue.resume()
        }}
      >
        <Fieldset disabled={!editable}>
          <Label>
            Batch title
            <Input
              required
              maxLength={256}
              aria-invalid={titleInvalid || undefined}
              aria-describedby={titleInvalid ? 'batch-title-error' : undefined}
              {...register('title', { onChange: scheduleText })}
            />
          </Label>
          {titleInvalid && (
            <Small id="batch-title-error" role="alert">
              Enter a batch title. The previous title stays saved until then.
            </Small>
          )}
          {unsavable && <Small role="alert">{unsavable}</Small>}
          <Controller
            name="batchNote"
            control={control}
            render={({ field }) => {
              const notes = (
                <TextField
                  as="textarea"
                  label="Notes for the whole batch"
                  value={field.value ?? ''}
                  maxLength={8192}
                  disabled={!editable}
                  onChange={(event) => {
                    // An empty field removes the notes rather than saving blank text.
                    const value = event.target.value || null
                    field.onChange(value)
                    if (value === null) {
                      schedule()
                    } else {
                      scheduleText()
                    }
                  }}
                />
              )
              return notesTarget ? createPortal(notes, notesTarget) : notes
            }}
          />
          <DefaultLocationField
            batch={batch}
            value={values.defaultLocation}
            drafts={values.drafts}
            currentDrafts={() => getValues('drafts')}
            catalogue={locations}
            observe={observe}
            disabled={!editable}
            onChange={setLocation}
            onTextEdit={() => {
              textEdit.current = true
            }}
          />
          <LocationOverrides batch={batch} />
          {orderHolds ? (
            <HeldSupplier batch={batch} />
          ) : (
            <SupplierField
              batch={batch}
              value={values.intent.supplier}
              drafts={values.drafts}
              currentDrafts={() => getValues('drafts')}
              catalogue={suppliers}
              observe={observe}
              disabled={!editable}
              logo={shownLogo}
              onUploadLogo={logoLane ? uploadLogo : undefined}
              onChange={(supplier, drafts) => {
                setValue('intent.supplier', supplier)
                setValue('drafts', drafts)
                schedule()
              }}
              onTextEdit={() => {
                textEdit.current = true
              }}
            />
          )}
          {ordersShown ? (
            <PurchaseOrderSettings
              batchId={batch.id}
              order={orderHolds ? settingsValues(batch).intent.order : values.intent.order}
              orderNote={values.orderNote}
              purchaseOrder={values.intent.purchase_order}
              held={heldOrder}
              needsSupplier={supplierUnset(values.intent)}
              problems={orderProblems(values, batch)}
              refusal={orderRefused}
              disabled={!editable}
              onEnabled={(enabled) => {
                const spent = heldOrder ? orderSpent(heldOrder) : false
                setValue('intent', withOrder(getValues(), enabled, batch, spent))
                schedule()
              }}
              onChoice={(choice) => {
                setValue('intent.purchase_order', {
                  ...getValues('intent.purchase_order')!,
                  ...choice,
                })
                schedule()
              }}
              onOrder={(order, typed) => {
                setValue('intent.order', order)
                if (typed) {
                  scheduleText()
                } else {
                  schedule()
                }
              }}
              onNote={(note) => {
                setValue('orderNote', note)
                if (note) {
                  scheduleText()
                } else {
                  schedule()
                }
              }}
            />
          ) : (
            <PurchaseOrderPreview
              order={values.intent.order}
              orderNote={values.orderNote}
              targetKnown={writesTo !== undefined}
            />
          )}
          <Controller
            name="intent.shared_tags"
            control={control}
            render={({ field }) => (
              <SharedTagsInput
                key={tagInput}
                value={field.value}
                disabled={!editable}
                onPendingChange={reportTagPending}
                onChange={(value) => {
                  field.onChange(value)
                  schedule()
                }}
              />
            )}
          />
          <StockDefaults
            register={register}
            problem={stockDefaultsProblem(values, batch)}
            conflicts={stockDefaultConflicts(values, batch)}
            // Said only once the server has answered: until then it isn't known.
            unapplied={writesTo?.stockDetails === false}
            // A retry must resend the exact request, so the base can't move while one is unconfirmed.
            resolving={state.blocked === 'unconfirmed' || state.lanes.settings === 'saving'}
            onText={scheduleText}
            onChoice={schedule}
            onKeep={keepStockDefault}
            onTake={takeStockDefault}
          />
          {state.lanes.instructions && (
            <Instructions>
              <Label>
                Custom instructions
                <TextArea
                  data-lane="instructions"
                  value={values.instructions}
                  maxLength={MAX_INSTRUCTION_CHARACTERS * 2}
                  onChange={(event) => updateInstructions(event.target.value)}
                />
              </Label>
              <Small data-version={instructionRecord?.version}>
                {instructionRecord ? (
                  <>
                    Saved <EventTime at={instructionRecord.created_at} />
                  </>
                ) : (
                  'No custom instructions saved yet.'
                )}{' '}
                Versioned human context for research; instructions do not approve inventory values.
              </Small>
              <AutosaveStatus
                label="Custom instructions"
                state={laneState(state, 'instructions')}
                revision={state.revision}
                retryLabel="Try again"
                onRetry={() => queue.tryAgain()}
              />
            </Instructions>
          )}
        </Fieldset>
      </Form>
    </Settings>
  )
}

/** The phone summary: the chosen supplier and default location, as their pickers name them. */
function settingsSummary(batch: Snapshot, values: SettingsValues) {
  const draftName = (id: string) => values.drafts.find((draft) => draft.draft_id === id)?.value.name

  const parts = [supplierName(batch, values)].filter((name) => name !== undefined)
  const location = values.defaultLocation
  if (location.mode === 'set') {
    parts.push(referenceLabel(batch, location.value.observation_id))
  } else if (location.mode === 'draft') {
    const name = draftName(location.draft_id)
    if (name) {
      parts.push(name)
    }
  }
  return parts
}

/** One line naming the lots whose location differs from the default; Review holds the detail. */
function LocationOverrides({ batch }: { batch: Snapshot }) {
  const overrides = batch.lots.filter((lot) => !lot.retired && lot.location.mode !== 'inherit')
  if (!overrides.length) {
    return null
  }
  const lead =
    overrides.length === 1 ? '1 lot overrides this: ' : `${overrides.length} lots override this: `
  return (
    <Small>
      {lead}
      {overrides.map((lot, index) => (
        <span key={lot.id}>
          {index > 0 && (index === overrides.length - 1 ? ' and ' : ', ')}
          <Link href={batchHref(batch.id, { tab: 'review', view: 'lots', lotId: lot.id })}>
            {lot.label}
          </Link>
        </span>
      ))}
      .
    </Small>
  )
}

const Fold = styled.button`
  display: inline;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  &::before {
    content: '▸ ';
  }
  &[aria-expanded='true']::before {
    content: '▾ ';
  }
  ${media.compact} {
    min-height: ${size.touch};
  }
`

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  margin-bottom: ${space[6]};
  ${Heading} {
    margin: 0;
  }
`
const Settings = styled(Panel)`
  min-width: 0;
  margin-bottom: 0;
  form[hidden] {
    display: none;
  }
`
const Instructions = styled.div`
  display: grid;
  gap: ${space[4]};
  padding-top: ${space[6]};
  border-top: 1px solid ${color.line};
`
