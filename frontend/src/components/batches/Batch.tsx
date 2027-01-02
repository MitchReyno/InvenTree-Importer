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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { freshReads, readReplacingCancels } from '#/queries/fresh-reads'
import { useFreshRead, useRecoveryInterval, type FreshRead } from '#/queries/useFreshRead'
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
  CaptureObservationDto,
} from '@invimport/contracts'
import { withKeptReads } from '#/capture/kept-reads'
import type { Client } from '#/capture/client'
import type { EditBasis, Replan, SettingsPorts } from '#/capture/types'
import { useApplicationAvailable } from '#/capture/useApplicationAvailable'
import { askedFor } from '#/capture/asked-for'
import { captureCommandRefusal } from '#/capture/command-refusal'
import { isLaterRead } from '#/capture/later-read'
import { batchStanding, worstStanding, type Standing } from '#/queries/standing'
import { CaptureWorkspace } from '#/components/capture/CaptureWorkspace'
import styled from 'styled-components'
import { typeVar } from '#/theme/generated/tokens'
import type { ManualClient, ManualStage } from '#/manual/types'
import { clearDrafts } from '#/processing/pending-messages'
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
  useWriteGate,
  BatchCommandsProvider,
  ReloadContext,
} from '#/context'
import { RecordsStage } from '#/components/review/records/RecordsStage'
import { ReviewMapStage } from '#/components/review/ReviewMapStage'
import { useInstructionDelivery } from '#/processing/instruction-delivery'
import { createDrawerRestore } from '#/processing/drawer-restore'
import { createAnswerOutcomes } from '#/processing/answer-outcomes'
import { createSavedStatus } from '#/processing/saved-status'
import { useAcceptedOperatorReview } from '#/operator/useAcceptedOperatorReview'
import { displaysRestored, RestoredTab } from './RestoredTab'
import { TabSkeleton } from './TabSkeleton'
import { SavedValuesNotice } from './SavedValuesNotice'

/** How often saved values are read again while they can't be read. */
const SAVED_VALUES_RETRY_MS = 5000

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
  // The open tab, as a handler reads it after awaiting a read.
  const onProcessing = useRef(processingSelected)
  useEffect(() => {
    onProcessing.current = processingSelected
  }, [processingSelected])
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
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const gate = useWriteGate()
  const queryKey = serverQueryKey(scope, 'capture', id)
  const registry = freshReads(queryClient)
  // Through the fresh-read registry, so a cache write is told from a network read.
  const captureFresh = useFreshRead({
    queryKey,
    queryFn: () => client.read(id),
    // While coverage is lost or truncated, a clean view adopts a newer snapshot and a dirty
    // draft compares against it. This is its only timer, so a failed read retries on it too.
    refetchInterval: () =>
      registry.unavailableSinceRead(queryKey)
        ? Math.min(pollInterval || SAVED_VALUES_RETRY_MS, SAVED_VALUES_RETRY_MS)
        : pollInterval,
  })
  const captureQuery = captureFresh.query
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
  // What is typed in Review waits while this can't be read.
  const operatorInterval = useRecoveryInterval(operatorKey, operator !== undefined, pollInterval)
  const operatorQuery = useQuery({
    queryKey: operatorKey,
    queryFn: () => operator!.read(id),
    enabled: operator !== undefined,
    refetchInterval: operatorInterval,
  })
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
  /** Reads asked for to replace what is shown, so nothing typed meanwhile would be kept. */
  const [reloads, setReloads] = useState(0)
  const [reset, setReset] = useState(0)
  const [discarded, setDiscarded] = useState(0)
  const editPending = useRef(false)
  const editIntent = useRef<{
    command: 'edit' | 'answer'
    /** What the operator's press asked for, which a retry asks again. */
    asked: string
    /** What was last sent for it: the same, or as planned again on a newer batch. */
    request: CaptureEditDto | FieldAnswerDto
    key: string
  } | null>(null)

  // The batch as last accepted in this tab, shown read-only after a reload until Capture is read.
  const restoredBatch = useRestoredSnapshot('batch', id)
  // On a return, this tab's cached Capture read shows the open tab read-only the same way.
  const cachedBatch = captureQuery.data
  const shownBeforeRead = cachedBatch ?? restoredBatch
  // The first verified read becomes the retained snapshot; one a hint overtook stays read-only.
  // Later reads never replace it silently.
  if (!batch && captureFresh.commandsReady && captureQuery.isSuccess && !captureQuery.isFetching) {
    setAccepted({
      batch: captureQuery.data,
      shownAt: captureQuery.dataUpdatedAt,
      loaded: captureQuery.data.revision,
    })
  }

  useSnapshotWriter('batch', id, batch ?? undefined)

  /**
   * Caches a saved value, unless the reply landed after a newer read, which the cache keeps for the
   * page to take next. Rewriting what a read already cached would drop its proof.
   */
  function publishSaved(value: CaptureSnapshotDto) {
    const held = queryClient.getQueryData<CaptureSnapshotDto>(queryKey)
    if (held !== value && !(held && isLaterRead(held, value))) {
      queryClient.setQueryData(queryKey, value)
    }
  }

  function acceptSavedBatch(value: CaptureSnapshotDto) {
    publishSaved(value)
    const shownAt = Date.now()
    setAccepted((current) => ({
      batch: withKeptReads(value, current?.batch),
      shownAt,
      loaded: value.revision,
    }))
  }

  /** Takes a newer batch without remounting Processing, so what is open there stays open. */
  function followBatch(value: CaptureSnapshotDto, shownAt: number) {
    setAccepted(
      (current) => current && { ...current, batch: withKeptReads(value, current.batch), shownAt },
    )
  }

  // A reply that landed on Processing, which takes it once nothing is unsaved there. The cache
  // can't hand it over: a saved value written there is no verified read.
  const [landed, setLanded] = useState<CaptureSnapshotDto>()

  // Capture's autosave replies and reads may land out of order, or after a move to Processing.
  function acceptNewerBatch(value: CaptureSnapshotDto) {
    const shownAt = Date.now()
    publishSaved(value)
    if (onProcessing.current) {
      setLanded((held) => (isNewer(held, value) ? held : value))
      return
    }
    setAccepted((current) =>
      isNewer(current?.batch, value)
        ? current
        : { batch: withKeptReads(value, current?.batch), shownAt, loaded: value.revision },
    )
  }

  // Archive stays disabled while any screen holds an unsaved draft; the notice names its changes.
  const [draftDirty, setDraftDirty] = useState(false)
  const [unsaved, setUnsaved] = useState<readonly UnsavedChange[]>(NO_CHANGES)
  // What a refused draft was told goes with the draft; any other error stays.
  const draftRefusal = useRef('')
  useEffect(() => {
    if (!draftDirty) {
      setError((shown) => (shown === draftRefusal.current ? '' : shown))
    }
  }, [draftDirty])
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
  const captureDirty = useRef(false)
  const reportCaptureDirty = useCallback<DirtyReport>(
    (dirty, changes) => {
      captureDirty.current = dirty
      reportDirty(dirty, changes)
    },
    [reportDirty],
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

  // Lots the Examine lead session forms appear live on Capture, Processing and Review. A screen
  // holding an unsaved draft keeps its revision, and says the batch changed.
  const reviewing = batchRoute?.tab === 'review'
  // Only a verified GET becomes the editable snapshot; an overtaken read shown as retained data
  // doesn't. Receipts take their own acceptance path.
  const verifiedCapture = captureFresh.verifiedData
  useEffect(() => {
    const latest = !verifiedCapture || isNewer(landed, verifiedCapture) ? landed : verifiedCapture
    // A save awaiting its answer, or unconfirmed, can only be retried on the batch it was sent for.
    const unanswered = busy || editIntent.current !== null
    const clean = processingSelected
      ? !draftDirty && !unanswered
      : (stage === 'capture' && !captureDirty.current) || (reviewing && !draftDirty)
    if (clean && batch && latest && isLaterRead(latest, batch)) {
      followBatch(latest, captureQuery.dataUpdatedAt)
    }
  }, [
    batch,
    landed,
    verifiedCapture,
    captureQuery.dataUpdatedAt,
    processingSelected,
    stage,
    reviewing,
    draftDirty,
    busy,
  ])

  /** As `editOrUnknown`, for callers that need only know it isn't confirmed. */
  const edit = async (...args: Parameters<typeof editOrUnknown>) =>
    (await editOrUnknown(...args)) ?? false

  async function editOrUnknown(
    change: CaptureEditDto['change'],
    expectedRevision?: string,
    basis?: EditBasis,
    replan?: Replan,
    given?: string,
  ): Promise<CaptureSnapshotDto | false | null> {
    if (!batch) {
      return false
    }
    // A handler's closure holds the batch from before its last save; a follow-up names its revision.
    const request = {
      expected_revision: expectedRevision ?? batch.revision,
      change,
      ...basis,
    }
    return commit(
      'edit',
      request,
      (sent, key) => client.edit(id, sent, key),
      replan &&
        ((latest) => {
          const planned = replan(latest)
          return 'problem' in planned ? planned : { expected_revision: latest.revision, ...planned }
        }),
      given,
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
    const saved = await commit(
      'answer',
      request,
      (sent, key) => client.answerField(id, sent, key),
      (latest) => ({ ...request, expected_capture_revision: latest.revision }),
    )
    return saved ?? false
  }

  /**
   * Sends one capture command, keeping its exact input and key until it is confirmed or definitely
   * refused, so an unconfirmed send can only be retried as it was. Gives false when this command
   * applied nothing, and null when that isn't known. `rebase` gives the command for a batch that
   * moved on, which is sent in its place.
   */
  async function commit<T extends CaptureEditDto | FieldAnswerDto>(
    command: 'edit' | 'answer',
    first: T,
    send: (request: T, key: string) => Promise<CaptureSnapshotDto>,
    rebase?: (latest: CaptureSnapshotDto) => T | { problem: string },
    given?: string,
  ): Promise<CaptureSnapshotDto | false | null> {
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
    const asked = askedFor(request, given)
    if (
      editIntent.current &&
      (editIntent.current.command !== command || editIntent.current.asked !== asked)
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
    let outcome: false | null
    editIntent.current ??= { command, asked, request, key: crypto.randomUUID() }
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
          // Before planning, which counts on what it says being shown.
          if (accessHeld?.() === false) {
            throw new WritesBlocked('no_access')
          }
          const next = latest && rebase(latest)
          if (!next || 'problem' in next) {
            draftRefusal.current = `The batch changed while this was being saved, so it was not applied. What you entered is kept. ${next?.problem ?? 'Check it and save again.'}`
            setError(draftRefusal.current)
            if (latest) {
              takeObservations(latest)
            }
            // Read for the page too, so discarding shows what changed without waiting for a hint.
            void queryClient.invalidateQueries({ queryKey })
            return false
          }
          request = next
          editIntent.current = { command, asked, request, key: crypto.randomUUID() }
        }
      }
    } catch (error) {
      const refusal = captureCommandRefusal(error)
      const held = refusal.kind === 'refused' && unanswered && leavesEarlierSendUnknown(error)
      // Kept here, because a reload can clear the intent while this is in flight.
      outcome = refusal.kind === 'unknown' || held ? null : false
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
      } else if (refusal.kind === 'region_changed') {
        // Nothing was applied. The page takes the regions as they are now, to choose again from.
        editIntent.current = null
        setError(refusal.message)
        void queryClient.invalidateQueries({ queryKey })
      } else if (refusal.kind === 'not_offered') {
        // Nothing was applied. Records is read again for what the agents propose now.
        editIntent.current = null
        setError(refusal.message)
        void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'records', id) })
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
    return outcome
  }

  /** Takes the records the batch has read since, so a kept answer can choose from them. */
  function takeObservations({ observations }: CaptureSnapshotDto) {
    setAccepted(
      (current) =>
        current && {
          ...current,
          batch: withKeptReads({ ...current.batch, observations }, current.batch),
        },
    )
  }

  async function observe(
    model: import('@invimport/contracts').InventoryModelDto,
    pk: string,
    targetContextId?: string,
    isCurrent: () => boolean = () => true,
  ): Promise<CaptureObservationDto | null> {
    setBusy(true)
    setError('')
    try {
      const body = targetContextId
        ? { model, pk, target_context_id: targetContextId }
        : { model, pk }
      const observed = await client.observe(id, body, crypto.randomUUID())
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
      if (!isCurrent()) {
        return null
      }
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
      after: joinRunning ? undefined : freshReads(queryClient).nextOrder(),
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
    setReloads((count) => count + 1)
    void queryClient.invalidateQueries({ queryKey: operatorKey })
    try {
      adoptSavedValues(await readSavedValues(mountSignal(), { joinRunning: false }))
      return true
    } catch {
      // The registry holds the failure, which shows the saved values notice.
      return false
    } finally {
      setReloads((count) => count - 1)
    }
  }

  /** Adopts the read that ended an outage, only with nothing unsaved. */
  function takeRecovered(value: CaptureSnapshotDto) {
    // Drafts keep their pinned revision; their saves meet the usual conflict checks. An
    // unconfirmed save can only be retried on the batch it was sent for.
    const held = dirtyNow.current || editPending.current || editIntent.current !== null
    if (held || !isNewer(value, { revision: shownRevision.current ?? '0' })) {
      return
    }
    if (onProcessing.current) {
      followBatch(value, Date.now())
      setCurrent(null)
      setError('')
    } else {
      adoptSavedValues(value)
    }
  }

  /** Reads saved values now, rather than at the next retry. */
  async function retrySavedValues() {
    if (editPending.current) {
      return
    }
    try {
      takeRecovered(await readSavedValues(mountSignal(), { joinRunning: true }))
    } catch {
      // Still unavailable, or abandoned: the notice and the read's retries carry on, or are gone.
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
      clearDrafts(`${id}:ask:`)
      forgetSent(id)
      setDiscarded((count) => count + 1)
    }
  }

  const operatorReviewFailed = operatorQuery.isError || operatorQuery.fetchStatus === 'paused'
  const readOperatorReview =
    operatorQuery.isFetchedAfterMount &&
    operatorQuery.isSuccess &&
    operatorQuery.fetchStatus !== 'paused'
      ? operatorQuery.data
      : undefined
  const currentOperatorReview =
    batch && readOperatorReview?.revision === batch.revision ? readOperatorReview : undefined
  const acceptedOperatorReview = useAcceptedOperatorReview(currentOperatorReview)
  // Keep draft owners mounted, but fence new commands when the latest projection is unavailable.
  const operatorReview =
    currentOperatorReview ??
    (acceptedOperatorReview?.revision === batch?.revision ? acceptedOperatorReview : undefined)
  const operatorUnavailable =
    operator !== undefined &&
    (!currentOperatorReview || operatorQuery.isError || operatorQuery.fetchStatus === 'paused')
  // The review is of a newer batch than the one on screen.
  const batchChanged = batch !== null && isNewer(operatorQuery.data, batch)
  // A review not yet read at this revision, with its read under way, is a wait: commands stay
  // fenced, quietly, and only a failed or settled-but-different read says it is unavailable. So
  // is a newer batch still being read, unless something unsaved keeps the page from taking it.
  const operatorReviewPending =
    operatorUnavailable &&
    !operatorQuery.isError &&
    operatorQuery.fetchStatus !== 'paused' &&
    (operatorQuery.isFetching ||
      !operatorQuery.isFetchedAfterMount ||
      (batchChanged && !draftDirty && captureQuery.isFetching))
  // Retirement comes from both the operator projection and capture history. Capture keeps the
  // retired lots, marked, to tell a photo of one from a photo of none.
  const retired = useMemo(
    () => retiredLotIds(operatorReview, batch ?? undefined),
    [operatorReview, batch],
  )
  const activeBatch = useMemo(
    () =>
      batch && retired.size
        ? {
            ...batch,
            lots: batch.lots.map((lot) => (retired.has(lot.id) ? { ...lot, retired: true } : lot)),
          }
        : batch,
    [batch, retired],
  )

  const readUnavailable =
    captureQuery.isError ||
    captureQuery.fetchStatus === 'paused' ||
    registry.unavailableSinceRead(queryKey)
  // A draft holds `batch` at an older read, so the header counts the newest one's lots.
  const newest =
    batch && captureQuery.data && isLaterRead(captureQuery.data, batch) ? captureQuery.data : batch
  // Either read can be first to see the change, or the only one that still can.
  const changedSince = batchChanged || (newest !== null && batch !== null && isNewer(newest, batch))
  const gone = useMemo(
    () =>
      new Set([
        ...retired,
        ...(newest?.lots ?? []).flatMap((lot) => (lot.retired ? [lot.id] : [])),
      ]),
    [retired, newest],
  )

  const attentionFresh = useBatchAttention(attention, id, batch?.revision)
  // A refresh that failed keeps the old data; it is withheld, so nothing old reads as current.
  const attentionUnavailable = attentionFresh.standing === 'unavailable'
  const attentionShown =
    !attentionUnavailable && attentionFresh.data?.batch_id === id ? attentionFresh.data : undefined
  // An older revision's items can hold a question answered since, so the Overview lists none.
  const attentionListed =
    attentionShown &&
    newest &&
    !attentionFresh.query.isPlaceholderData &&
    BigInt(attentionShown.revision) >= BigInt(newest.revision)
      ? attentionShown
      : undefined
  // The Map tab counts unused files from any Review view. Live hints refresh this read there.
  const mediaFresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'media', id),
    queryFn: () => media!.snapshot(id),
    enabled: media !== undefined && reviewing,
    refetchInterval: pollInterval,
  })
  const mediaShown = mediaFresh.standing === 'unavailable' ? undefined : mediaFresh.data
  const lineageReview = currentOperatorReview ?? acceptedOperatorReview
  const predecessors = useMemo(() => predecessorLotIds(lineageReview), [lineageReview])
  const rounds = useMemo(() => lastRounds(lineageReview), [lineageReview])
  // While lineage is unknown, inherited files would read as unused, as the Map also holds.
  const newestReview =
    newest && readOperatorReview?.revision === newest.revision ? readOperatorReview : undefined
  const lineageUnknown = operator !== undefined && !newestReview && gone.size > 0
  // For the header and the Map. Lots don't change without a revision, so Capture's read is judged by
  // the newest revision any read names and by whether it failed.
  const lotsStanding = newest
    ? batchStanding(
        [{ revision: newest.revision, standing: readUnavailable ? 'unavailable' : 'current' }],
        [readOperatorReview?.revision, attentionShown?.revision],
      )
    : 'updating'
  let historyStanding: Standing = 'current'
  if (lineageUnknown) {
    historyStanding = operatorReviewFailed ? 'unavailable' : 'updating'
  }
  const unusedFiles = useMemo(
    () =>
      reviewing && newest && mediaShown && !lineageUnknown
        ? unusedEvidenceCount(newest, mediaShown.evidence, gone, predecessorLotIds(newestReview))
        : undefined,
    [reviewing, newest, mediaShown, gone, newestReview, lineageUnknown],
  )
  const applicationAvailable = useApplicationAvailable(captureQuery.dataUpdatedAt, readUnavailable)
  // Values are shown but can't be read now: only a network read started since clears this.
  const savedValuesUnavailable = accepted !== null && registry.unavailableSinceRead(queryKey)
  useOnRecovery(savedValuesUnavailable, captureFresh, () => registry.nextOrder(), takeRecovered)
  // With nothing loaded yet there are no values to show, so the read's failure is the error.
  const visibleError =
    error ||
    (readUnavailable && !accepted
      ? 'Batch unavailable. Check connection and server-side target binding.'
      : '')
  const readOrCommandBusy = busy || captureQuery.isFetching

  const settingsPorts: SettingsPorts = {
    connected: applicationAvailable,
    save: (change, revision, key) => client.edit(id, { expected_revision: revision, change }, key),
    accept: acceptNewerBatch,
    read: () => client.read(id),
    instruct: operator
      ? (text, revision, key) =>
          operator.instruct(id, { expected_revision: revision, group_id: null, text }, key)
      : undefined,
    uploadLogo: media
      ? (file, label, revision, key) => media.upload(id, revision, label, file, key)
      : undefined,
    catalogue,
    workspace: () => manual.workspace(id),
  }

  const instructionsReview = draftDirty ? operatorReview : currentOperatorReview
  let content: ReactNode
  let showingRestored = false
  if (redirectTo) {
    content = null
  } else if (batch && processingSelected && batchRoute?.tab === 'processing') {
    content = (
      <ReloadContext.Provider value={reloadSavedValues}>
        <ProcessingStage
          key={`${batch.id}:${accepted?.loaded}:${reset}`}
          batch={batch}
          client={processing}
          step={batchRoute.step}
          questionId={'questionId' in batchRoute ? batchRoute.questionId : undefined}
          sessionPageJobId={'sessionJobId' in batchRoute ? batchRoute.sessionJobId : undefined}
          sessionPageAttemptId={
            'sessionJobId' in batchRoute ? batchRoute.sessionAttemptId : undefined
          }
          sessionId={parsed.kind === 'route' ? sessionFromQuery(parsed.query) : null}
          focusLotId={parsed.kind === 'route' ? lotFromQuery(parsed.query) : null}
          attention={attentionListed}
          attentionStanding={attentionFresh.standing}
          drawerRestore={drawerRestore}
          answerOutcomes={answerOutcomes}
          savedStatus={savedStatus}
          onDirtyChange={reportDirty}
          retiredLotIds={retired}
          instructions={{
            // Undefined until the review projection for this revision is read. Under a draft, the
            // one it was typed over stays, so it can still be saved or discarded.
            text: instructionsReview
              ? (instructionsReview.instructions.find((item) => item.group_id === null)?.text ?? '')
              : undefined,
            unavailable: operatorReviewFailed,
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
        standing={worstStanding([lotsStanding, historyStanding])}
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
        reloading={reloads > 0}
        operatorReviewFailed={operatorReviewFailed}
        onDirtyChange={reportDirty}
      />
    )
  } else if (batch && activeBatch) {
    content = (
      <CaptureWorkspace
        key={`${batch.id}:${reset}`}
        batch={activeBatch}
        operatorReview={operatorReview}
        busy={
          readOrCommandBusy ||
          readUnavailable ||
          (acceptedOperatorReview !== undefined && operatorUnavailable)
        }
        onDirtyChange={reportCaptureDirty}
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
    batch ?? (content && !visibleError && shownBeforeRead ? shownBeforeRead : null)
  const restoredHeader = !batch && headerBatch !== null
  const activeLots = restoredHeader
    ? headerBatch.lots.filter((lot) => !lot.retired)
    : (newest?.lots.filter((lot) => !gone.has(lot.id)) ?? [])
  // Everything the header counts, by the reads it is shown from.
  const headerStanding =
    newest && !restoredHeader
      ? worstStanding([
          lotsStanding,
          attentionShown
            ? batchStanding(
                [{ revision: attentionShown.revision, standing: attentionFresh.standing }],
                [newest.revision],
              )
            : 'current',
          // A missing count reads as none, so a read still to come is said too. The header names a
          // failed attention read itself.
          attention && !attentionShown && !attentionUnavailable ? 'updating' : 'current',
          reviewing && media ? mediaFresh.standing : 'current',
          reviewing && media ? historyStanding : 'current',
        ])
      : 'updating'

  return (
    <>
      {headerBatch && batchRoute && (
        <BatchHeader
          batch={(!restoredHeader && newest) || headerBatch}
          route={batchRoute}
          attention={restoredHeader ? undefined : attentionShown}
          attentionUnavailable={restoredHeader ? false : attentionUnavailable}
          unusedFiles={restoredHeader ? undefined : unusedFiles}
          standing={headerStanding}
          activeLotCount={activeLots.length}
          busy={restoredHeader || readOrCommandBusy || readUnavailable || draftDirty}
          archived={headerBatch.archived}
          onArchive={() => void edit({ kind: 'batch', archived: !headerBatch.archived })}
        />
      )}
      <PageContent $width={batchRoute?.tab === 'review' ? 'review' : 'content'}>
        {operatorUnavailable &&
          !operatorReviewPending &&
          (acceptedOperatorReview || changedSince) &&
          !visibleError &&
          // The saved values notice covers it: a review at the values shown can't be read either.
          !savedValuesUnavailable && (
            <div role="status">
              <Banner tone="bad">
                <Paragraph>
                  {changedSince
                    ? draftDirty
                      ? 'The batch has changed since you started editing. Save or discard your changes to see the latest version. If a save is refused, it says why.'
                      : 'The batch has changed. Load the saved values to see the latest version.'
                    : 'The batch’s review can’t be read right now. Anything you haven’t saved is kept.'}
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
        <BatchCommandsProvider
          value={{
            edit,
            answerField,
            editOrUnknown,
            observe,
            problem: error,
            reviewUnread: operatorReviewFailed
              ? {
                  reading: operatorQuery.fetchStatus === 'fetching',
                  retry: () => void queryClient.invalidateQueries({ queryKey: operatorKey }),
                }
              : null,
            read: () => client.read(id),
            reload: reloadForStage,
          }}
        >
          {content}
        </BatchCommandsProvider>
      </PageContent>
    </>
  )
}

function isNewer<T extends { revision: string }>(
  read: T | undefined,
  shown: { revision: string },
): read is T {
  return read !== undefined && BigInt(read.revision) > BigInt(shown.revision)
}

const SnapshotFields = styled.pre`
  overflow: auto;
  max-height: 300px;
  font-size: ${typeVar.mono.size};
`

/** Gives `recovered` the first verified read after the saved values couldn't be read. */
function useOnRecovery<T>(
  unavailable: boolean,
  { verifiedData, verifiedOrder }: Pick<FreshRead<T>, 'verifiedData' | 'verifiedOrder'>,
  nextOrder: () => number,
  recovered: (value: T) => void,
) {
  const take = useEffectEvent(recovered)
  const startedAfter = useEffectEvent(nextOrder)
  // The registry's order when the outage began: only a read started since ends it.
  const outage = useRef<number | null>(null)
  useEffect(() => {
    if (unavailable) {
      outage.current ??= startedAfter()
    } else if (
      outage.current !== null &&
      verifiedData !== undefined &&
      (verifiedOrder ?? 0) > outage.current
    ) {
      outage.current = null
      take(verifiedData)
    }
  }, [unavailable, verifiedData, verifiedOrder])
}
