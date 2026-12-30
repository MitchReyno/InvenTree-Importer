import {
  classifyFailure,
  failureMessage,
  leavesEarlierSendUnknown,
  refusedForAccess,
} from '#/operator/command-failure'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { Paragraph, Banner, Button, DebugDetails, DisplayOnly, ReadState } from '#/components/ui'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { useCachedData } from '#/queries/useCachedData'
import { freshReads, readReplacingCancels } from '#/queries/fresh-reads'
import { useFreshRead } from '#/queries/useFreshRead'
import type { DirtyReport, UnsavedChange } from '#/navigation/unsaved-changes'
import { useMountSignal } from '#/lifecycle/useMountSignal'
import { useRestoredSnapshot, useSnapshotWriter } from '#/queries/useSnapshot'
import {
  approvedLotIds,
  lastRounds,
  predecessorLotIds,
  retiredLotIds,
} from '#/operator/review-model'
import { unusedEvidenceCount } from '#/operator/review-map'
import { validate } from '@invimport/contracts'
import type {
  CaptureEditDto,
  FieldAnswerDto,
  CaptureSnapshotDto,
  ManualWorkspaceDto,
  CaptureObservationDto,
  MediaSnapshotDto,
} from '@invimport/contracts'
import type { Client } from '#/capture/client'
import type { Replan, SettingsPorts } from '#/capture/types'
import { batchStanding, isNewer, newestOf } from '#/capture/batch-standing'
import { useCommandsInFlight } from '#/capture/useCommandsInFlight'
import { useApplicationAvailable } from '#/capture/useApplicationAvailable'
import { captureCommandRefusal } from '#/capture/command-refusal'
import { CaptureWorkspace } from '#/components/capture/CaptureWorkspace'
import styled from 'styled-components'
import { typeVar } from '#/theme/generated/tokens'
import type { ManualClient, ManualStage } from '#/manual/types'
import { clearPending } from '#/processing/pending-messages'
import { forgetSent } from '#/records/sent-answers'
import { ProcessingStage } from '#/components/processing/ProcessingStage'
import { ManualWorkspace } from '#/components/review/ManualWorkspace'
import {
  batchHref,
  parseBatchRoute,
  lotFromQuery,
  sessionFromQuery,
  type BatchRoute,
} from '#/navigation/batch-route'
import { useBatchAttention } from '#/attention/useBatchAttention'
import { BatchHeader } from './BatchHeader'
import { PageContent } from '#/components/AppLayout'
import {
  useApiClients,
  useServerScope,
  useRetainedPollInterval,
  useReportRefreshing,
  useUpdateHealth,
  useWriteGate,
  BatchCommandsProvider,
  CommandTrackContext,
  ReloadContext,
} from '#/context'
import { RecordsStage } from '#/components/review/records/RecordsStage'
import { ReviewMapStage } from '#/components/review/ReviewMapStage'
import { createSharperRequestStore } from '#/components/processing/ExamineView'
import { useInstructionDelivery } from '#/processing/instruction-delivery'
import { createDrawerRestore } from '#/processing/drawer-restore'
import { createAnswerOutcomes } from '#/processing/answer-outcomes'
import { createSavedStatus } from '#/processing/saved-status'
import { useAcceptedOperatorReview } from '#/operator/useAcceptedOperatorReview'
import { displaysRestored, RestoredTab } from './RestoredTab'
import { TabSkeleton } from './TabSkeleton'
import { SavedValuesNotice } from './SavedValuesNotice'

/** How often saved values are read again while they can't be read. */
const FAILED_READ_RETRY_MS = 5000

/** How often one save is planned again while agents keep changing the batch. */
const REBASES = 3

const SAVE_NOT_CONFIRMED =
  'Save not confirmed. Your input is preserved. Reload saved values before deciding whether to submit again.'

const NO_CHANGES: readonly UnsavedChange[] = []

/** The batch this tab accepted as edit authority, and when its values were read or saved. */
interface AcceptedBatch {
  batch: CaptureSnapshotDto
  shownAt: number
  /** The revision last loaded or saved here, which remounts Processing; a followed one doesn't. */
  loaded: string
}

/** The screen each Review and Changes route mounts until their redesigns replace them. */
function manualStage(route: BatchRoute | null): ManualStage {
  if (route?.tab === 'review' && route.view === 'lots') {
    return 'review'
  }
  if (route?.tab === 'changes') {
    return route.view === 'ready' ? 'approve' : 'results'
  }

  return 'capture'
}

function stageRoute(stage: ManualStage, resourceId?: string): BatchRoute {
  switch (stage) {
    case 'review':
      return resourceId
        ? { tab: 'review', view: 'lots', lotId: resourceId }
        : { tab: 'review', view: 'lots' }
    case 'approve':
      return resourceId
        ? { tab: 'changes', view: 'ready', preparationId: resourceId }
        : { tab: 'changes', view: 'ready' }
    case 'results':
      return resourceId
        ? { tab: 'changes', view: 'added', runId: resourceId }
        : { tab: 'changes', view: 'added' }
    case 'capture':
      return { tab: 'capture' }
  }
}

export function Batch({
  id,
  client,
  manual,
  route,
  onDirtyChange,
}: {
  id: string
  client: Client
  manual: ManualClient
  route: string
  onDirtyChange: (dirty: boolean) => void
}) {
  const { agents, attention, catalogue, media, operator, processing, records } = useApiClients()
  const parsed = parseBatchRoute(route)
  const batchRoute = parsed.kind === 'route' ? parsed.route : null
  const legacySubject = parsed.kind === 'route' ? parsed.legacySubject : undefined
  const processingSelected = batchRoute?.tab === 'processing' && processing !== undefined
  const stage = manualStage(batchRoute)

  // Old links move to their new routes; the navigation guard still blocks this with a dirty draft.
  const redirectTo = parsed.kind === 'redirect' ? parsed.to : null
  useEffect(() => {
    if (redirectTo) {
      location.replace(`#${redirectTo}`)
    }
  }, [redirectTo])

  // Remembered across tabs, which unmount the workspace, so bare Ready to add can return to it.
  const shownPreparation = useRef<string | null>(null)
  // Sharper-photo requests awaiting confirmation, kept across Processing's revision remounts.
  const sharperRequests = useMemo(createSharperRequestStore, [id])
  // Above Processing's remount key, so a drawer open when an answer reloads comes back.
  const drawerRestore = useMemo(createDrawerRestore, [id])
  // Confirmed answers outlive Processing's remounts until a read shows them answered.
  const answerOutcomes = useMemo(createAnswerOutcomes, [id])
  // Processing's saved-but-unread status outlives the same remounts.
  const savedStatus = useMemo(createSavedStatus, [id])
  if (batchRoute?.tab === 'changes' && batchRoute.view === 'ready' && batchRoute.preparationId) {
    shownPreparation.current = batchRoute.preparationId
  }

  /** Automatic choices replace the entry, so Back never returns to a route that redirects. */
  // Stable, because ManualWorkspace's redirect Effect depends on it.
  const navigate = useCallback(
    (value: ManualStage, resourceId?: string, options?: { replace?: boolean }) => {
      const href = batchHref(id, stageRoute(value, resourceId))
      if (options?.replace) {
        location.replace(href)
      } else {
        location.hash = href
      }
    },
    [id],
  )

  const pollInterval = useRetainedPollInterval()
  const updateHealth = useUpdateHealth()
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const gate = useWriteGate()
  const queryKey = serverQueryKey(scope, 'capture', id)
  // Through the fresh-read registry, so a cache write is told from a network read.
  const captureQuery = useFreshRead({
    queryKey,
    queryFn: () => client.read(id),
    refetchInterval: updateHealth.truncated ? pollInterval : false,
  }).query
  const registry = freshReads(queryClient)
  const mountSignal = useMountSignal()
  const processingKey = serverQueryKey(scope, 'processing', id)

  // Delivery sends no revision: it waits for a Processing read started after it was asked for and
  // after the last live hint, and asks for one.
  const requestProcessingRead = processing
    ? () => freshReads(queryClient).requestRead(processingKey, () => processing.read(id))
    : undefined

  const instructionDelivery = useInstructionDelivery(
    id,
    agents?.deliverInstructions,
    requestProcessingRead,
  )
  const operatorKey = serverQueryKey(scope, 'operator-review', id)
  const operatorQuery = useFreshRead({
    queryKey: operatorKey,
    queryFn: () => operator!.read(id),
    enabled: operator !== undefined,
    refetchInterval: pollInterval,
  }).query
  // This is accepted edit authority, not a mirror of the latest cache value.
  const [accepted, setAccepted] = useState<AcceptedBatch | null>(null)
  const batch = accepted?.batch ?? null
  // The accepted revision, as a handler reads it after awaiting a read.
  const shownRevision = useRef<string | undefined>(undefined)
  useEffect(() => {
    shownRevision.current = batch?.revision
  }, [batch?.revision])
  const [error, setError] = useState('')
  const [current, setCurrent] = useState<CaptureSnapshotDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [reset, setReset] = useState(0)
  const [discarded, setDiscarded] = useState(0)
  const editPending = useRef(false)
  const editIntent = useRef<{
    command: 'edit' | 'answer'
    /** What the operator's press asked for, which a retry asks again. */
    asked: CaptureEditDto | FieldAnswerDto
    /** What was last sent for it: the same, or as planned again on a newer batch. */
    request: CaptureEditDto | FieldAnswerDto
    key: string
  } | null>(null)

  // The batch as last accepted in this tab, shown read-only after a reload until Capture is read.
  const restoredBatch = useRestoredSnapshot('batch', id)
  // On a return, this tab's cached Capture read shows the open tab read-only the same way.
  const cachedBatch = captureQuery.data
  const shownBeforeRead = cachedBatch ?? restoredBatch
  // The first fresh read becomes the retained snapshot; later reads never replace it silently.
  if (
    !batch &&
    captureQuery.isFetchedAfterMount &&
    captureQuery.isSuccess &&
    !captureQuery.isFetching
  ) {
    setAccepted({
      batch: captureQuery.data,
      shownAt: captureQuery.dataUpdatedAt,
      loaded: captureQuery.data.revision,
    })
  }

  useSnapshotWriter('batch', id, batch ?? undefined)

  // A save's answer can land after a read that already shows a later change; keep the newest.
  function acceptSavedBatch(value: CaptureSnapshotDto) {
    const shownAt = Date.now()
    const cached = queryClient.getQueryData<CaptureSnapshotDto>(queryKey)
    if (!isNewer(cached?.revision, value.revision)) {
      queryClient.setQueryData(queryKey, value)
    }
    setAccepted((current) =>
      current && isNewer(current.batch.revision, value.revision)
        ? { ...current, loaded: value.revision }
        : { batch: value, shownAt, loaded: value.revision },
    )
  }

  // Archive stays disabled while any screen holds an unsaved draft; the notice names its changes.
  const [draftDirty, setDraftDirty] = useState(false)
  const [unsaved, setUnsaved] = useState<readonly UnsavedChange[]>(NO_CHANGES)
  // The same, as handlers read it right after a discard.
  const dirtyNow = useRef(false)
  const reportDirty = useCallback<DirtyReport>(
    (dirty, changes = NO_CHANGES) => {
      dirtyNow.current = dirty
      setDraftDirty(dirty)
      setUnsaved(dirty ? changes : NO_CHANGES)
      onDirtyChange(dirty)
    },
    [onDirtyChange],
  )

  // Former Capture subject links now open the same subject in Review.
  useEffect(() => {
    if (!batch || !legacySubject) {
      return
    }
    const lot = batch.lots.some((item) => item.id === legacySubject)
    const subject =
      lot ||
      batch.parts.some((item) => item.id === legacySubject) ||
      legacySubject === 'add_lot' ||
      legacySubject === 'add_part'
    if (subject) {
      location.replace(
        batchHref(
          id,
          lot
            ? { tab: 'review', view: 'lots', lotId: legacySubject }
            : { tab: 'review', view: 'lots' },
          `?edit=${encodeURIComponent(legacySubject)}`,
        ),
      )
    }
  }, [batch, id, legacySubject])

  const manualRead = useCachedData<ManualWorkspaceDto>(serverQueryKey(scope, 'manual', id), {
    lastKnown: true,
  })
  const commands = useCommandsInFlight(
    newestOf(captureQuery.data?.revision, operatorQuery.data?.revision, manualRead?.revision),
  )
  const [captureAskedFor, setCaptureAskedFor] = useState<string>()
  // Newer saved values, such as the lots Examine forms, are accepted while nothing is unsaved and
  // no command is unanswered. A draft keeps the revision it was made on. Changes keeps what is
  // being approved and, like a draft in Review, offers an explicit reload.
  const standing = batchStanding({
    accepted: batch?.revision,
    capture: captureQuery.data?.revision,
    review: operatorQuery.data?.revision,
    workspace: manualRead?.revision,
    captureReading: captureQuery.isFetching,
    captureFailed:
      captureQuery.isError ||
      captureQuery.fetchStatus === 'paused' ||
      registry.unavailableSinceRead(queryKey),
    captureAskedFor,
    reviewReading: operatorQuery.isFetching,
    follows: batchRoute?.tab !== 'changes',
    showsNewest: processingSelected,
    unsaved: draftDirty,
    sentAt: commands.sentAt,
  })
  // What is on screen; edits still name `batch`, the accepted one.
  const shownBatch = (standing.shows && captureQuery.data) || batch
  useEffect(() => {
    const latest = captureQuery.data
    if (standing.adopts && latest && !dirtyNow.current) {
      setAccepted(
        (current) => current && { ...current, batch: latest, shownAt: captureQuery.dataUpdatedAt },
      )
    }
  }, [standing.adopts, captureQuery.data, captureQuery.dataUpdatedAt])
  // Capture isn't polled while live updates are down, so another read can be the first to see a
  // change. Capture is read once more for each revision seen that way.
  const readFor = batch ? standing.readFor : undefined
  useEffect(() => {
    if (readFor !== undefined) {
      setCaptureAskedFor(readFor)
      void queryClient.refetchQueries(
        { queryKey: serverQueryKey(scope, 'capture', id), exact: true },
        { cancelRefetch: false },
      )
    }
  }, [readFor, queryClient, scope, id])

  async function edit(
    change: CaptureEditDto['change'],
    expectedRevision?: string,
    fieldBasis?: CaptureEditDto['field_basis'],
    replan?: Replan,
  ): Promise<CaptureSnapshotDto | false> {
    if (!batch) {
      return false
    }
    // A handler's closure holds the batch from before its last save; a follow-up names its revision.
    const request = {
      expected_revision: expectedRevision ?? batch.revision,
      change,
      ...(fieldBasis ? { field_basis: fieldBasis } : {}),
    }
    return commands.track(() =>
      commit(
        'edit',
        request,
        (sent, key) => client.edit(id, sent, key),
        replan &&
          ((latest) => {
            const planned = replan(latest)
            return 'problem' in planned
              ? planned
              : { expected_revision: latest.revision, ...planned }
          }),
      ),
    )
  }

  /**
   * Answers a quantity or stock-field question as it was shown. Its basis says what was answered,
   * and the server checks it, so the answer holds on whatever revision the batch has reached.
   */
  async function answerField(
    answer: Omit<FieldAnswerDto, 'expected_capture_revision'>,
  ): Promise<CaptureSnapshotDto | false> {
    if (!batch) {
      return false
    }
    const request = { ...answer, expected_capture_revision: batch.revision }
    return commands.track(() =>
      commit(
        'answer',
        request,
        (sent, key) => client.answerField(id, sent, key),
        (latest) => ({ ...request, expected_capture_revision: latest.revision }),
      ),
    )
  }

  /**
   * Sends one capture command, keeping its exact input and key until it is confirmed or definitely
   * refused, so an unconfirmed send can only be retried as it was. `rebase` gives the command for a
   * batch that moved on, which is sent in its place.
   */
  async function commit<T extends CaptureEditDto | FieldAnswerDto>(
    command: 'edit' | 'answer',
    first: T,
    send: (request: T, key: string) => Promise<CaptureSnapshotDto>,
    rebase?: (latest: CaptureSnapshotDto) => T | { problem: string },
  ): Promise<CaptureSnapshotDto | false> {
    let request = first
    try {
      validate(command === 'edit' ? 'CaptureEdit' : 'FieldAnswer', request)
    } catch {
      setError(
        'Check the entered values before saving. No request was sent for these values; the input remains editable. Any earlier unconfirmed save still needs reconciliation.',
      )
      return false
    }
    if (editPending.current) {
      return false
    }
    // TODO(#1317): an unchanged answer can differ here, by its draft's new ID or a newer revision.
    if (
      editIntent.current &&
      JSON.stringify([editIntent.current.command, editIntent.current.asked]) !==
        JSON.stringify([command, request])
    ) {
      setError(
        'An earlier save is unconfirmed. Retry its unchanged input or reload saved values deliberately before submitting different changes.',
      )
      return false
    }
    let reread = false
    const accessHeld = gate?.watchAccess()
    // An earlier send of this intent got no answer, so it may have applied.
    let unanswered = editIntent.current !== null
    editIntent.current ??= { command, asked: first, request, key: crypto.randomUUID() }
    request = editIntent.current.request as T
    editPending.current = true
    setBusy(true)
    setError('')
    setCurrent(null)
    try {
      for (let rebased = 0; ; rebased += 1) {
        try {
          const accepted = await send(request, editIntent.current.key)
          acceptSavedBatch(accepted)
          editIntent.current = null
          return accepted
        } catch (error) {
          if (!rebase || captureCommandRefusal(error).kind !== 'conflict') {
            throw error
          }
          // A conflict applied nothing, so the next send is a new command.
          editIntent.current = null
          unanswered = false
          // Without the latest batch there is nothing to send again, and still nothing was applied.
          const latest =
            rebased < REBASES ? await client.read(id).catch(() => undefined) : undefined
          const next = latest && rebase(latest)
          if (accessHeld?.() === false) {
            throw new WritesBlocked('no_access')
          }
          if (!next || 'problem' in next) {
            setError(
              `The batch changed while your answer was being saved, so it was not applied. Your answer is kept. ${next?.problem ?? 'Check it and save again.'}`,
            )
            if (latest) {
              takeObservations(latest)
            }
            return false
          }
          request = next
          editIntent.current = { command, asked: first, request, key: crypto.randomUUID() }
        }
      }
    } catch (error) {
      const refusal = captureCommandRefusal(error)
      if (refusal.kind === 'conflict') {
        // It applied nothing, so changed input is a new save.
        editIntent.current = null
        setError(
          'Another client saved first. Your local input is preserved below and was not applied. Compare the current saved values before re-entering changes.',
        )
        try {
          setCurrent(await client.read(id))
        } catch {
          /* Remain stale; never silently rebase. */
        }
      } else if (refusal.kind === 'question_changed') {
        // Nothing was applied: the question moved on, so it is read again before answering.
        editIntent.current = null
        setError('The question changed since it was shown. Read it again before answering.')
        reread = true
      } else if (refusal.kind === 'company_ambiguous') {
        // Nothing was applied: the answer stays, and its form offers the companies this reads.
        editIntent.current = null
        setError(refusal.message)
        const latest = await client.read(id).catch(() => undefined)
        if (latest) {
          takeObservations(latest)
        }
      } else if (refusal.kind === 'refused') {
        // A definite refusal applied nothing, so a corrected edit may be sent with a new key,
        // unless an earlier send of this one may still have been saved.
        const held = unanswered && leavesEarlierSendUnknown(error)
        if (!held) {
          editIntent.current = null
        }
        setError(held && !refusedForAccess(error) ? SAVE_NOT_CONFIRMED : refusal.message)
      } else {
        setError(SAVE_NOT_CONFIRMED)
      }
    } finally {
      editPending.current = false
      setBusy(false)
    }
    if (reread) {
      void queryClient.invalidateQueries({ queryKey: processingKey })
      void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'records', id) })
      void queryClient.invalidateQueries({ queryKey: operatorKey })
      // The answer stays: a full reload would remount Processing and drop it.
      await retrySavedValues()
    }
    return false
  }

  /** Takes the records the batch has read since, so a kept answer can choose from them. */
  function takeObservations({ observations }: CaptureSnapshotDto) {
    setAccepted((current) => current && { ...current, batch: { ...current.batch, observations } })
  }

  async function observe(
    model: import('@invimport/contracts').InventoryModelDto,
    pk: string,
    targetContextId?: string,
  ): Promise<CaptureObservationDto | null> {
    setBusy(true)
    setError('')
    try {
      const body = targetContextId
        ? { model, pk, target_context_id: targetContextId }
        : { model, pk }
      const observed = await commands.track(() => client.observe(id, body, crypto.randomUUID()))
      setAccepted((current) =>
        current
          ? {
              ...current,
              batch: {
                ...current.batch,
                observations: [
                  ...current.batch.observations.filter((o) => o.id !== observed.id),
                  observed,
                ],
              },
            }
          : current,
      )
      return observed
    } catch (error) {
      setError(
        refusedForAccess(error)
          ? failureMessage(classifyFailure(error))
          : 'Inventory read unavailable or incomplete. Your earlier choice is kept. Check the fixed read target and try again.',
      )
      return null
    } finally {
      setBusy(false)
    }
  }

  /**
   * Reads the saved batch, waiting through a live update's cancel for the read that replaced it.
   * After a save the read must start after it, so a running read is replaced; a retry joins one.
   */
  function readSavedValues(signal: AbortSignal, { joinRunning }: { joinRunning: boolean }) {
    return readReplacingCancels({
      client: queryClient,
      queryKey,
      read: async () => {
        const result = await captureQuery.refetch({
          throwOnError: true,
          cancelRefetch: !joinRunning,
        })
        if (!result.data) {
          throw new Error('capture_snapshot_missing')
        }
        return result.data
      },
      signal,
    })
  }

  function adoptSavedValues(value: CaptureSnapshotDto) {
    editIntent.current = null
    acceptSavedBatch(value)
    // Re-keying Processing remounts it; a drawer an answer armed comes back on that mount.
    drawerRestore.carry()
    setReset((revision) => revision + 1)
    setCurrent(null)
    setError('')
  }

  /** Loads the saved batch; true when it was read. A failure shows the saved values notice. */
  async function reloadSavedValues() {
    if (editPending.current) {
      return false
    }
    void queryClient.invalidateQueries({ queryKey: operatorKey })
    try {
      adoptSavedValues(await readSavedValues(mountSignal(), { joinRunning: false }))
      return true
    } catch {
      // The registry holds the failure, which shows the saved values notice.
      return false
    }
  }

  /**
   * Reads saved values again while they can't be read. The page takes them as it takes any read,
   * so nothing is remounted; an earlier problem is cleared once nothing is unsaved.
   */
  async function retrySavedValues() {
    if (editPending.current) {
      return
    }
    try {
      const value = await readSavedValues(mountSignal(), { joinRunning: true })
      const free = !dirtyNow.current && !commands.inFlightNow()
      if (free && isNewer(value.revision, shownRevision.current)) {
        editIntent.current = null
        setCurrent(null)
        setError('')
      }
    } catch {
      // Still unavailable, or abandoned: the notice and its timer carry on, or are gone.
    }
  }

  /** Drops exactly the named changes, then reads; a draft left unsaved keeps the batch as shown. */
  function discardUnsaved() {
    for (const change of unsaved) {
      change.discard()
    }
    void retrySavedValues()
  }

  const reloadForStage = async () => {
    await reloadSavedValues()
  }

  /** Loads saved values and drops record drafts, which a plain reload keeps for a retry. */
  async function discardLocalEdits() {
    if (await reloadSavedValues()) {
      // Unsent Ask messages are record drafts, wherever the batch is shown.
      clearPending(`${id}:ask:`)
      forgetSent(id)
      setDiscarded((count) => count + 1)
    }
  }

  const currentOperatorReview =
    batch &&
    operatorQuery.isFetchedAfterMount &&
    operatorQuery.isSuccess &&
    operatorQuery.fetchStatus !== 'paused' &&
    operatorQuery.data?.revision === shownBatch?.revision
      ? operatorQuery.data
      : undefined
  const acceptedOperatorReview = useAcceptedOperatorReview(currentOperatorReview)
  // Keep draft owners mounted, but fence new commands when the latest projection is unavailable.
  const operatorReview =
    currentOperatorReview ??
    (acceptedOperatorReview?.revision === shownBatch?.revision ? acceptedOperatorReview : undefined)
  const operatorUnavailable =
    operator !== undefined &&
    (!currentOperatorReview || operatorQuery.isError || operatorQuery.fetchStatus === 'paused')
  // A review at another revision is a wait while the page is still catching up: commands stay
  // fenced, quietly, and only a failed read or a change held back says it is unavailable. An
  // earlier review never stays: each change sends a hint to read it, and a lost channel polls it.
  const operatorReviewPending =
    operatorUnavailable &&
    !operatorQuery.isError &&
    operatorQuery.fetchStatus !== 'paused' &&
    !(standing.heldBack && isNewer(operatorQuery.data?.revision, batch?.revision))
  // Retirement comes from both the operator projection and capture history.
  const retired = useMemo(
    () => retiredLotIds(operatorReview, shownBatch ?? undefined),
    [operatorReview, shownBatch],
  )
  // Capture keeps the retired lots, marked, to tell a photo of one from a photo of none.
  const captureBatch = useMemo(
    () =>
      batch && retired.size
        ? {
            ...batch,
            lots: batch.lots.map((lot) => (retired.has(lot.id) ? { ...lot, retired: true } : lot)),
          }
        : batch,
    [batch, retired],
  )

  const attentionQuery = useBatchAttention(attention, id, shownBatch?.revision)
  // A refresh that failed keeps the old data; it is withheld, so nothing old reads as current.
  const attentionUnavailable = attentionQuery.isError || attentionQuery.fetchStatus === 'paused'
  const attentionCurrent = attentionUnavailable ? undefined : attentionQuery.data
  // The Overview lists items as current, so it takes only a read of this batch at the revision on
  // screen: never the previous revision's carried over, nor a newer one read under this key.
  const attentionForRevision =
    !attentionQuery.isPlaceholderData &&
    attentionCurrent?.batch_id === id &&
    attentionCurrent.revision === shownBatch?.revision
      ? attentionCurrent
      : undefined
  // Capture, the Map, Lots and Images own the media read and its polling on untruncated channels.
  // On a truncated channel an older batch receives no live hints, so keep this shared observer
  // active at the retained interval whenever a media client is present so the Map badge stays fresh
  // across tabs such as Records that do not mount their own media reader.
  const mediaKey = serverQueryKey(scope, 'media', id)
  const pollMedia = updateHealth.truncated && media !== undefined
  useFreshRead({
    queryKey: mediaKey,
    queryFn: () => media!.snapshot(id),
    enabled: pollMedia,
    refetchInterval: pollMedia ? pollInterval : false,
  })
  const mediaCurrent = useCachedData<MediaSnapshotDto>(mediaKey)
  const lineageReview = currentOperatorReview ?? acceptedOperatorReview
  const predecessors = useMemo(() => predecessorLotIds(lineageReview), [lineageReview])
  const rounds = useMemo(() => lastRounds(lineageReview), [lineageReview])
  // While lineage is unknown, inherited files would read as unused, as the Map also holds.
  const unusedFiles = useMemo(
    () =>
      shownBatch && mediaCurrent && !(operatorUnavailable && retired.size > 0)
        ? unusedEvidenceCount(shownBatch, mediaCurrent.evidence, retired, predecessors)
        : undefined,
    [shownBatch, mediaCurrent, retired, predecessors, operatorUnavailable],
  )
  const readUnavailable =
    captureQuery.isError ||
    captureQuery.fetchStatus === 'paused' ||
    registry.unavailableSinceRead(queryKey)
  const applicationAvailable = useApplicationAvailable(captureQuery.dataUpdatedAt, readUnavailable)
  // Values are shown but can't be read now: only a network read started since clears this.
  const savedValuesUnavailable = accepted !== null && registry.unavailableSinceRead(queryKey)
  // A first read the server refused outright, such as an unknown batch, isn't asked for again.
  const mayRecover = accepted !== null || classifyFailure(captureQuery.error).kind === 'uncertain'
  useFailedReadRetry(registry.unavailableSinceRead(queryKey) && mayRecover, retrySavedValues)
  const reviewFailed = operator !== undefined && registry.unavailableSinceRead(operatorKey)
  useFailedReadRetry(
    // A poll, while live updates are down, reads it again already.
    reviewFailed &&
      pollInterval === false &&
      classifyFailure(operatorQuery.error).kind === 'uncertain',
    async () => {
      await operatorQuery.refetch({ cancelRefetch: false })
    },
  )
  // With nothing loaded yet there are no values to show, so the read's failure is the error.
  const visibleError =
    error ||
    (readUnavailable && !accepted
      ? 'Batch unavailable. Check connection and server-side target binding.'
      : '')
  const readOrCommandBusy = busy || captureQuery.isFetching

  const settingsPorts: SettingsPorts = {
    connected: applicationAvailable,
    save: (change, revision, key) =>
      commands.track(() => client.edit(id, { expected_revision: revision, change }, key)),
    accept: acceptSavedBatch,
    read: () => client.read(id),
    instruct: operator
      ? (text, revision, key) =>
          commands.track(() =>
            operator.instruct(id, { expected_revision: revision, group_id: null, text }, key),
          )
      : undefined,
    uploadLogo: media
      ? (file, label, revision, key) => media.upload(id, revision, label, file, key)
      : undefined,
    catalogue,
    workspace: () => manual.workspace(id),
  }

  let content: ReactNode
  let showingRestored = false
  if (redirectTo) {
    content = null
  } else if (batch && shownBatch && processingSelected && batchRoute?.tab === 'processing') {
    content = (
      <ReloadContext.Provider value={reloadSavedValues}>
        <ProcessingStage
          // Not keyed by the revision on screen: a remount for a newer one would drop an open
          // drawer and the key of a command still to be retried.
          key={`${batch.id}:${accepted?.loaded}:${reset}`}
          batch={shownBatch}
          draftBatch={batch}
          client={processing}
          step={batchRoute.step}
          questionId={'questionId' in batchRoute ? batchRoute.questionId : undefined}
          sessionPageJobId={'sessionJobId' in batchRoute ? batchRoute.sessionJobId : undefined}
          sessionPageAttemptId={
            'sessionJobId' in batchRoute ? batchRoute.sessionAttemptId : undefined
          }
          sessionId={parsed.kind === 'route' ? sessionFromQuery(parsed.query) : null}
          focusLotId={parsed.kind === 'route' ? lotFromQuery(parsed.query) : null}
          attention={attentionForRevision}
          attentionUnavailable={attentionUnavailable}
          sharperRequests={sharperRequests}
          drawerRestore={drawerRestore}
          answerOutcomes={answerOutcomes}
          savedStatus={savedStatus}
          onDirtyChange={reportDirty}
          retiredLotIds={retired}
          instructions={{
            // Undefined until the review projection for this revision is read.
            text: currentOperatorReview
              ? (currentOperatorReview.instructions.find((item) => item.group_id === null)?.text ??
                '')
              : undefined,
            unavailable: operatorQuery.isError || operatorQuery.fetchStatus === 'paused',
            instruct: settingsPorts.instruct
              ? async (text, revision, key) => {
                  await settingsPorts.instruct?.(text, revision, key)
                  void instructionDelivery.deliver?.()
                  await reloadSavedValues()
                }
              : undefined,
            delivery: instructionDelivery.delivery,
            deliver: instructionDelivery.deliver,
          }}
        />
      </ReloadContext.Provider>
    )
  } else if (batch && batchRoute?.tab === 'review' && batchRoute.view === 'records') {
    content = (
      <RecordsStage
        batch={batch}
        client={records}
        onDirtyChange={reportDirty}
        reload={reloadSavedValues}
        discarded={discarded}
        initialType={batchRoute.recordType}
        initialRecord={batchRoute.recordId}
        rounds={rounds}
      />
    )
  } else if (batch && batchRoute?.tab === 'review' && batchRoute.view === 'map') {
    content = (
      <ReviewMapStage
        batch={batch}
        discarded={discarded}
        retiredLotIds={retired}
        predecessors={predecessors}
        restructureUnavailable={operatorUnavailable}
        approvedLotIds={approvedLotIds(currentOperatorReview, acceptedOperatorReview)}
        onDirtyChange={reportDirty}
      />
    )
  } else if (batch && stage !== 'capture') {
    content = (
      <ManualWorkspace
        key={`${batch.id}:${batch.revision}:${reset}`}
        batch={batch}
        client={manual}
        stage={stage}
        runId={
          batchRoute?.tab === 'changes' && batchRoute.view === 'added'
            ? batchRoute.runId
            : undefined
        }
        preparationId={
          batchRoute?.tab === 'changes' && batchRoute.view === 'ready'
            ? batchRoute.preparationId
            : undefined
        }
        navigate={navigate}
        rememberedPreparationId={shownPreparation.current}
        operatorReview={currentOperatorReview}
        operatorReviewPending={operatorReviewPending}
        changeHeldBack={standing.heldBack}
        onDirtyChange={reportDirty}
      />
    )
  } else if (batch && captureBatch) {
    content = (
      <CaptureWorkspace
        key={`${batch.id}:${reset}`}
        batch={captureBatch}
        operatorReview={operatorReview}
        busy={
          readOrCommandBusy ||
          readUnavailable ||
          (acceptedOperatorReview !== undefined && operatorUnavailable)
        }
        onDirtyChange={reportDirty}
        settings={settingsPorts}
        photoId={batchRoute?.tab === 'capture' ? batchRoute.photoId : undefined}
        versionId={batchRoute?.tab === 'capture' ? batchRoute.versionId : undefined}
      />
    )
  } else if (
    shownBeforeRead &&
    !visibleError &&
    displaysRestored(batchRoute, processing, cachedBatch !== undefined)
  ) {
    showingRestored = true
    content = (
      <DisplayOnly>
        <RestoredTab
          batch={shownBeforeRead}
          route={batchRoute!}
          focusLotId={parsed.kind === 'route' ? lotFromQuery(parsed.query) : null}
          manual={manual}
          navigate={navigate}
          onDirtyChange={reportDirty}
          settings={settingsPorts}
        />
      </DisplayOnly>
    )
  } else if (!visibleError && batchRoute) {
    // A first visit shows the open tab's layout until Capture's read lands.
    content = (
      <ReadState phase="empty" skeleton={<TabSkeleton route={batchRoute} />}>
        {null}
      </ReadState>
    )
  } else {
    content = null
  }
  // Capture's read holds the restored tab fenced, so a slow one shows refresh progress.
  useReportRefreshing(showingRestored && captureQuery.isFetching)
  // After a reload the header shows the restored batch, fenced, until Capture's read lands.
  const headerBatch =
    shownBatch ?? (content && !visibleError && shownBeforeRead ? shownBeforeRead : null)
  const restoredHeader = !batch && headerBatch !== null

  return (
    <>
      {headerBatch && batchRoute && (
        <BatchHeader
          batch={headerBatch}
          route={batchRoute}
          attention={restoredHeader ? undefined : attentionCurrent}
          attentionUnavailable={restoredHeader ? false : attentionUnavailable}
          unusedFiles={restoredHeader ? undefined : unusedFiles}
          activeLotCount={headerBatch.lots.length - retired.size}
          busy={restoredHeader || readOrCommandBusy || readUnavailable || draftDirty}
          onArchive={() => void edit({ kind: 'batch', archived: !headerBatch.archived })}
        />
      )}
      <PageContent $width={batchRoute?.tab === 'review' ? 'review' : 'content'}>
        {operatorUnavailable &&
          !operatorReviewPending &&
          // Review's lots say it themselves when no review was read before.
          (acceptedOperatorReview || (reviewFailed && stage !== 'review')) &&
          !visibleError &&
          // The saved values notice covers it: a review at the values shown can't be read either.
          !savedValuesUnavailable && (
            <div role="status">
              <Banner tone="bad">
                <Paragraph>
                  Current operator review is unavailable or changed. Local input is retained until
                  exact retry or explicit discard.
                </Paragraph>
                <Button
                  disabled={busy || captureQuery.isFetching}
                  onClick={() => void discardLocalEdits()}
                >
                  Discard local edits and load saved values
                </Button>
              </Banner>
            </div>
          )}
        {accepted && savedValuesUnavailable && (
          <SavedValuesNotice
            shownAt={accepted.shownAt}
            dirty={draftDirty}
            unsaved={unsaved}
            onTryNow={() => void retrySavedValues()}
            onDiscard={discardUnsaved}
          />
        )}
        {visibleError && (
          <div role="alert">
            <Banner tone="bad">
              <Paragraph>{visibleError}</Paragraph>
              {current && (
                <>
                  <Paragraph>
                    <strong>Current saved title:</strong> {current.title}
                  </Paragraph>
                  <DebugDetails
                    label="Current saved revision"
                    rows={[{ label: 'Revision', value: current.revision }]}
                  >
                    <SnapshotFields>
                      {JSON.stringify(
                        {
                          title: current.title,
                          defaults: current.defaults,
                          context: current.context,
                          notes: current.notes,
                          lots: current.lots,
                          parts: current.parts,
                        },
                        null,
                        2,
                      )}
                    </SnapshotFields>
                  </DebugDetails>
                </>
              )}
              <Button
                disabled={readOrCommandBusy}
                onClick={() => {
                  void discardLocalEdits()
                }}
              >
                Discard local edits and load saved values
              </Button>
            </Banner>
          </div>
        )}
        <BatchCommandsProvider value={{ edit, answerField, observe, reload: reloadForStage }}>
          <CommandTrackContext.Provider value={commands.track}>
            {content}
          </CommandTrackContext.Provider>
        </BatchCommandsProvider>
      </PageContent>
    </>
  )
}

const SnapshotFields = styled.pre`
  overflow: auto;
  max-height: 300px;
  font-size: ${typeVar.mono.size};
`

/**
 * While a read of the batch has failed, reads it again every few seconds until it works: live
 * updates only read again after a change, so nothing else would.
 */
function useFailedReadRetry(unavailable: boolean, retry: () => Promise<void>) {
  const attempt = useEffectEvent(retry)
  // A timer, stopped on recovery or unmount; each attempt waits for the last to finish. An
  // attempt under way is left to finish, so the read that recovers is adopted.
  useEffect(() => {
    if (!unavailable) {
      return
    }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const schedule = () => {
      timer = setTimeout(() => {
        void attempt().then(() => {
          if (!stopped) {
            schedule()
          }
        })
      }, FAILED_READ_RETRY_MS)
    }

    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [unavailable])
}
