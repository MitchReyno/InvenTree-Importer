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
  CaptureWorkspaceProps,
  SettingsPorts,
  Snapshot,
} from '#/capture/types'
import {
  referenceLabel,
  changesOrder,
  settingsChange,
  settingsSave,
  settingsValues,
  followedStockDefaults,
  orderProblems,
  stockDefaultConflicts,
  stockDefaultFields,
  stockDefaultsProblem,
  supplierName,
  supplierUnset,
  unsavableSettings,
  withOrder,
  withSavedOrder,
  type SettingsPayload,
  type SettingsValues,
} from '#/capture/settings-model'
import { heldFields, orderRefusal, orderWords } from '#/capture/order-refusal'
import type { QueueState } from '#/capture/save-queue'
import { useBatchOrder } from '#/capture/useBatchOrder'
import { revisionAfter } from '#/operator/revision-after'
import { useSaveQueue } from '#/capture/useSaveQueue'
import { holdsSettings, orderSpent } from '#/changes/orders'
import { useWriteGate, useWritesBlocked } from '#/context'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { refusedForAccess } from '#/operator/command-failure'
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

/** Reads what an upload is checked against. Nothing was sent if that fails, so it can be retried. */
async function readMediaRevision(read: () => Promise<string>) {
  try {
    return await read()
  } catch (error) {
    const held = refusedForAccess(error) || error instanceof WritesBlocked
    throw held ? error : new Error('media_revision_unread', { cause: error })
  }
}

const latestInstructions = (review: OperatorReviewDto | undefined) =>
  review?.instructions.find((item) => item.group_id === null)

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
  const initial = useRef(settingsValues(batch))
  // The batch at the queue's revision, which the next save replaces.
  const standsOn = useRef(batch)
  const [queue, state] = useSaveQueue(batch.revision)
  const noAccess = useWritesBlocked() === 'no_access'
  useEffect(() => {
    queue.setAccess(!noAccess)
  }, [noAccess, queue])
  const { control, register, getValues, setValue, reset, watch } = useForm<SettingsValues>({
    defaultValues: initial.current,
  })
  const instructionRecord = latestInstructions(operatorReview)
  const [instructions, setInstructions] = useState(instructionRecord?.text ?? '')
  const [logo, setLogo] = useState<LogoUpload>({ state: 'idle' })
  const composing = useRef(false)
  const [composingText, setComposingText] = useState(false)
  const [tagPending, setTagPending] = useState(false)
  // Remounting the tag input clears text typed but not yet added.
  const [tagInput, setTagInput] = useState(0)
  const textEdit = useRef(false)
  const files = useRef(new Map<string, File>())
  // The last save as sent, by its key. What it replaces is added as it goes, and Retry repeats it.
  const lastSave = useRef<{ key: string; change: CaptureBatchSettingsChangeDto }>(undefined)
  // The text that kept instructions may replace, until they are put back, saved or discarded.
  const keptOver = useRef<string>(undefined)
  // By the save's key, so that sending one again repeats it exactly.
  const instructionBases = useRef(new Map<string, string>())
  // Keep's reads are under way, so another press is ignored.
  const [keeping, setKeeping] = useState(false)
  // By the upload's key, so that sending one again repeats it exactly.
  const mediaRevisions = useRef(new Map<string, string>())
  const gate = useWriteGate()
  const logoWhileComposing = useRef(false)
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

  // Batch rebuilds its ports on every render, so Effects read the latest through this ref. It is
  // updated before the Effects below run, so a lane registered now starts from this commit's text.
  const instructionText = instructionRecord?.text ?? ''

  const stockBase = () => getValues('stockBase')

  const latest = useRef({
    ports,
    adoptRead,
    attachLogo,
    instructionText,
    batch,
    stockBase,
    savedSettings,
    refusedSettings,
  })
  useEffect(() => {
    latest.current = {
      ports,
      adoptRead,
      attachLogo,
      instructionText,
      batch,
      stockBase,
      savedSettings,
      refusedSettings,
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
    queue.register<SettingsPayload | null, Snapshot>(
      'settings',
      {
        // What it replaces is worked out as this is first sent, after any save acknowledged since.
        send: (payload, revision, key) => {
          if (lastSave.current?.key !== key) {
            const stock = latest.current.stockBase()
            lastSave.current = { key, change: settingsSave(payload!, standsOn.current, stock) }
          }
          return latest.current.ports!.save(lastSave.current.change, revision, key)
        },
        revisionOf: (snapshot) => snapshot.revision,
        onAcknowledged: (snapshot) => latest.current.savedSettings(snapshot),
        onRejected: () => void latest.current.refusedSettings(),
      },
      settingsChange(initial.current, latest.current.batch),
    )
    if (instructionLane) {
      queue.register<string, OperatorReviewDto>(
        'instructions',
        {
          send: (text, revision, key) => {
            const base =
              instructionBases.current.get(key) ??
              keptOver.current ??
              queue.savedValue<string>('instructions')!
            instructionBases.current.set(key, base)
            return latest.current.ports!.instruct!({ text, base }, revision, key)
          },
          revisionOf: (_review, revision) => revisionAfter(revision),
          onAcknowledged: (review) => {
            keptOver.current = undefined
            void latest.current.adoptRead(review.revision)
          },
        },
        latest.current.instructionText,
      )
    }
    if (logoLane) {
      queue.register<LogoPayload | null, LogoResult>(
        'logo',
        {
          send: async (payload, _revision, key, stillWanted) => {
            const { mediaRevision, uploadLogo } = latest.current.ports!
            const accessHeld = gate?.watchAccess()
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
            const file = files.current.get(payload!.upload_id)!
            const receipt = await uploadLogo!(file, 'Supplier logo', revision, key)
            return { receipt, draftId: payload!.draft_id }
          },
          // An upload leaves the batch's own revision as it was.
          revisionOf: (_result, revision) => revision,
          onAcknowledged: (result) => latest.current.attachLogo(result),
          onRejected: () => {
            // TODO(#1929): this also drops another logo chosen while this one was unconfirmed.
            setLogo({ state: 'failed', message: LOGO_REFUSED })
            queue.discard('logo')
          },
        },
        null,
      )
    }
    // The registration-time saved values are read once; later changes go through adoption.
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
    state.blocked === 'unconfirmed' && state.lanes.logo === 'pending'
      ? { state: 'failed', message: LOGO_UNCONFIRMED }
      : state.blocked === 'no_access' && logo.state === 'uploading'
        ? { state: 'failed', message: LOGO_HELD }
        : logo

  // Instructions can arrive after Capture. With nothing typed here or unconfirmed, the text and what
  // the next edit replaces follow a review at least as new as the last save from here.
  const savedInstructions =
    operatorReview && !newer(state.revision, operatorReview.revision)
      ? (latestInstructions(operatorReview)?.text ?? '')
      : undefined
  const instructionsClean = (state.lanes.instructions ?? 'saved') === 'saved'
  useEffect(() => {
    // Composed text has no draft yet, and it was typed over the text saved before.
    if (savedInstructions === undefined || composingText || !instructionsClean) {
      return
    }
    queue.adoptSaved('instructions', savedInstructions)
    setInstructions(savedInstructions)
  }, [composingText, instructionsClean, savedInstructions, queue])

  // A clean editor follows newer saved values; a dirty one keeps its draft for explicit handling.
  useEffect(() => {
    // Composed text has not reached the queue yet, so composition also keeps the draft.
    if (!state.dirty && !composingText && newer(batch.revision, state.revision)) {
      const next = settingsValues(batch)
      standsOn.current = batch
      // Unavailable instructions are not confirmed empty: keep their baseline until a projection arrives.
      queue.reset(batch.revision, {
        settings: settingsChange(next, batch),
        ...(operatorReview && { instructions: latestInstructions(operatorReview)?.text ?? '' }),
      })
      reset(next)
      if (operatorReview) {
        setInstructions(latestInstructions(operatorReview)?.text ?? '')
      }
    }
  }, [batch, composingText, operatorReview, queue, reset, state.dirty, state.revision])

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
    const change = settingsChange(getValues(), current)
    if (change) {
      queue.update('settings', change, { immediate })
    } else {
      queue.invalid('settings')
    }
  }

  function scheduleText() {
    textEdit.current = true
    schedule()
  }

  function updateInstructions(text: string) {
    setInstructions(text)
    reportEdited()
    if (composing.current) {
      return
    }
    if ([...text].length > MAX_INSTRUCTION_CHARACTERS) {
      queue.invalid('instructions')
    } else {
      if (text === queue.savedValue('instructions')) {
        keptOver.current = undefined
      }
      queue.update('instructions', text)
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
    setLogo({ state: 'idle' })
    logoWhileComposing.current = composing.current
    const drafts = getValues('drafts').map((draft) =>
      draft.draft_id === draftId && draft.kind === 'company'
        ? {
            ...draft,
            value: {
              ...draft.value,
              logo: { evidence_id: receipt.evidence_id, version_id: receipt.version.id },
            },
          }
        : draft,
    )
    setValue('drafts', drafts)
    schedule()
  }

  /** The fields' stock defaults now stand on what this save left, which is their own values. */
  function savedSettings(snapshot: Snapshot) {
    standsOn.current = snapshot
    setValue('stockBase', stockDefaults(snapshot.stock))
    ports!.accept(snapshot)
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
        queue.resend('settings')
      }
    } catch {
      // The refusal stays shown; reading again on reconnection shows the defaults.
    }
  }

  /**
   * Shows the settings an order refused as they are saved, or the order itself when it named none,
   * and sends whatever else was changed with them.
   */
  function putOrderBack(fields: readonly string[]) {
    if (fields.length) {
      restoreOrderFields((field) => fields.includes(field))
    } else {
      const saved = settingsValues(batch).intent.purchase_order!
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

  function restoreOrderFields(restores: (field: string) => boolean) {
    const back = withSavedOrder(getValues(), batch, {
      supplier: restores('supplier'),
      order_number: restores('order_number'),
      purchase_date: restores('purchase_date'),
    })
    setValue('drafts', back.drafts)
    setValue('intent', back.intent)
  }

  /** The order was left because it had ended, so turning it on again means another. */
  function startAnotherOrder() {
    const order = getValues('intent.purchase_order')!
    setValue('intent.purchase_order', { ...order, draft_id: crypto.randomUUID() })
    queueSettings(latest.current.batch)
  }

  // A round approved elsewhere can take what was still being entered here.
  const heldNow = useEffectEvent(() => {
    if (changesOrder(getValues(), batch)) {
      restoreOrderFields(() => true)
      queueSettings(batch)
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
    queue.resend('settings')
  }

  /** Shows the default saved since in place of the operator's value. */
  function takeStockDefault(field: StockDefaultField) {
    const saved = stockDefaults(batch.stock)
    for (const [key, value] of Object.entries(stockDefaultFields(field, saved[field]))) {
      setValue(`stock.${key as keyof SettingsValues['stock']}`, value)
    }
    setValue('stockBase', { ...getValues('stockBase'), [field]: saved[field] })
    schedule()
    queue.resend('settings')
  }

  async function keepEdits() {
    setKeeping(true)
    try {
      // Read first, so that text saved after it is refused and never replaced unseen.
      const review =
        (state.lanes.instructions ?? 'saved') === 'saved' ? undefined : await ports!.readReview?.()
      const snapshot = await ports!.read()
      ports!.accept(snapshot)
      standsOn.current = snapshot
      followDefaults(snapshot)
      // A default the operator changed that was saved since holds the draft until they choose.
      queueSettings(snapshot)
      if (review) {
        keptOver.current = latestInstructions(review)?.text ?? ''
      }
      queue.rebase(snapshot.revision)
    } catch {
      // Remain blocked; the alert stays visible with its recovery actions.
    } finally {
      setKeeping(false)
    }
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
    reset(settingsValues(batch))
    keptOver.current = undefined
    // The queue's acknowledged text can be newer than the last projection read.
    setInstructions(
      queue.savedValue<string>('instructions') ?? latestInstructions(operatorReview)?.text ?? '',
    )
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
  const unsavable = unsavableSettings(values, batch)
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

  return (
    <Settings role="region" aria-labelledby="batch-settings-title" data-area="settings">
      <Head>
        {collapsible ? (
          <Heading id="batch-settings-title">
            <Fold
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
      {state.blocked === 'conflict' && (
        <AutosaveStatus
          label="Batch settings"
          state="conflict"
          revision={state.revision}
          onReload={reload}
        />
      )}
      {state.blocked === 'conflict' && (
        <Button disabled={keeping} onClick={() => void keepEdits()}>
          Keep my edits and save them over the newer version
        </Button>
      )}
      {state.blocked === 'unconfirmed' && (
        <AutosaveStatus
          label="Batch settings"
          state="unconfirmed"
          revision={state.revision}
          onRetry={state.connected ? () => queue.retry() : undefined}
          onReload={reload}
        />
      )}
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
            // Nothing else would send the supplier's new logo.
            if (logoWhileComposing.current) {
              schedule()
            }
          } else {
            scheduleText()
          }
          logoWhileComposing.current = false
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
                  value={instructions}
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
