import type { AgentSettingsDto } from '@invimport/contracts'
import {
  classifyFailure,
  failureMessage,
  outcomeUnknown,
  refusedForAccess,
} from '#/operator/command-failure'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import styled from 'styled-components'
import { color, radius, ring, size, space } from '#/theme/generated/tokens'
import { useQueryClient } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { useBatchRecords } from '#/records/useBatchRecords'
import { useFieldQuestions } from '#/processing/useFieldQuestions'
import { readAfterHint } from '#/queries/useReadAfterHint'
import { isLaterRead } from '#/capture/later-read'
import { batchStanding, useReadFailed, worstStanding, type Standing } from '#/queries/standing'
import { useCachedData } from '#/queries/useCachedData'
import { useFreshRead } from '#/queries/useFreshRead'
import { freshReads, readReplacingCancels } from '#/queries/fresh-reads'
import { ReadAbandoned } from '#/queries/replaced-reads'
import { useMountSignal } from '#/lifecycle/useMountSignal'
import { hasUnsavedDrafts, subscribeUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { recipientOf, sameRecipient, sendRequest } from '#/processing/agent-requests'
import { confirmPending, usePendingMessage, usePendingQueued } from '#/processing/pending-messages'
import {
  UNPINNED_SESSION,
  chatDraftKey,
  pendingSendKey,
  recoveredKey,
  useUnsettledSends,
} from '#/processing/pending-sends'
import { createSavedStatus, type SavedStatusStore } from '#/processing/saved-status'
import { useRestoredSnapshot, useSnapshotWriter } from '#/queries/useSnapshot'
import {
  AGENT_SETTINGS_STAGES,
  type AgentSettingsStage,
  MAX_START_SUBJECTS,
  questionView,
  type BatchAttentionDto,
  type CaptureSnapshotDto,
  type ProcessingAnswerDto,
  type ProcessingJobDto,
  type ProcessingQuestionDto,
  type ProcessingSnapshotDto,
  type ProcessingStartDto,
} from '@invimport/contracts'
import { confirmedAnswerRefusal, type ConfirmedAnswerRefusal } from '#/processing/question-summary'
import type { ProcessingClient, ProcessingView } from '#/processing/types'
import {
  AiMark,
  Link,
  Panel,
  Small,
  Summary,
  Banner,
  Button,
  Dialog,
  PageStack,
  HelpButton,
  ReadState,
  EventTime,
} from '#/components/ui'
import { ProcessingImages } from './images/ProcessingImages'
import { ProcessingMatch } from './match/ProcessingMatch'
import { DrawerAnswers } from './session/DrawerAnswers'
import type { DrawerRestoreStore } from '#/processing/drawer-restore'
import {
  createAnswerOutcomes,
  sentAnswerValues,
  type AnswerFocusTarget,
  type AnswerOutcomeStore,
} from '#/processing/answer-outcomes'
import { batchArchived } from '#/processing/batch-archived'
import { answeredItems, closedLinks, isAnswered } from '#/processing/answered-items'
import { questionStanding } from '#/processing/question-standing'
import { AnsweredQuestions } from './questions/AnsweredQuestions'
import { AnsweredQuestion } from './questions/AnsweredQuestion'
import { ClosedQuestion } from './questions/ClosedQuestion'
import { ProcessingJobCard } from './ProcessingJobCard'
import { SessionPanel } from './session/SessionPanel'
import { SessionDrawerSubject } from './session/SessionDrawerSubject'
import { SessionDrawerTop } from './session/SessionDrawerTop'
import { RecentActivity } from './RecentActivity'
import { useBatchActivity } from '#/processing/useBatchActivity'
import { JobEarlierAttempts } from './JobEarlierAttempts'
import { SessionPage } from './session/SessionPage'
import { QuestionAnswer } from './questions/QuestionAnswer'
import { ProcessingOverview } from './ProcessingOverview'
import { ProcessingSkeleton } from './ProcessingSkeleton'
import { StepPage } from './StepPage'
import { ModelWarning } from './ModelWarning'
import { useModelCatalog } from '#/agents/useModelCatalog'
import { modelName, notOffered, stepModel } from '#/agents/model-catalog'
import { ExamineView } from './ExamineView'
import type { SharperAsk } from './SharperPhoto'
import { InstructionField } from './InstructionField'
import { STEP_LABEL } from './ProcessingParts'
import { batchHref, processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { lotsFormed } from '#/processing/lots-formed'
import { lotSteps, stepSummary, type LotStage } from '#/processing/lot-steps'
import {
  listedSessions,
  questionsInSessions,
  retainedJobsSource,
  type SourceSession,
} from '#/processing/source'
import type { OpenSession, RowRecovery } from './session/SessionRowItem'
import { useSessionList } from '#/agents/useSessionList'
import type { SessionListRead } from '#/agents/session-list'
import { processingCommandRefusal } from '#/processing/command-refusal'
import { freshEligibility } from '#/processing/fresh-eligibility'
import { startFreshReason } from '#/processing/start-fresh'
import {
  settingsAreRecent,
  SETTINGS_VERIFY_MS,
  useSettingsCatchUp,
  useSettingsStanding,
} from '#/processing/useSettingsCatchUp'
import { useDirtySources } from '#/operator/useDirtySources'
import { questionedLotIds } from '#/operator/review-model'
import type { InstructionDelivery } from '#/processing/instruction-delivery'
import { useApiClients, useServerScope, useRetainedPollInterval } from '#/context'
import type { CaptureEdit } from '#/capture/types'
import { rawOutputReader } from '#/agents/raw-output'

/** How a step works, behind the help button beside its page heading. */
const STEP_HELP: Partial<Record<ProcessingView, string>> = {
  research:
    'Each account researches one lot at a time. A lot waiting for your answer steps aside, so another lot can research meanwhile.',
}

/** The steps whose sessions run a provider's model chosen in Settings › Agents. */
function isAgentStage(view: ProcessingView): view is Extract<AgentSettingsStage, ProcessingView> {
  return (AGENT_SETTINGS_STAGES as readonly string[]).includes(view)
}

/** The per-lot steps a lot table pill can focus; Examine runs once for the batch. */
function lotStage(view: ProcessingView): LotStage | null {
  return view === 'research' || view === 'images' ? view : null
}

/** Whether a job belongs on a Processing step; the overview shows every job. */
function onStep(stage: string, view: ProcessingView) {
  return view === 'overview' || processingStepFor(stage) === view
}

interface Props {
  /** The batch's capture edit, for Examine's reading and region corrections. */
  edit?: CaptureEdit
  /** A job whose session drawer opens on arrival, from a session link. */
  sessionId?: string | null
  /** A job whose session page this step shows instead of its usual content. */
  sessionPageJobId?: string
  /** The one session of the page's job its link names, if any. */
  sessionPageAttemptId?: string
  /** Brings an open session drawer back after an answer's reload remounts Processing. */
  drawerRestore?: DrawerRestoreStore
  /** The answers this tab confirmed, kept above Processing's remounts until a read has them. */
  answerOutcomes?: AnswerOutcomeStore
  /** Batch's store, so "Saved. Showing the last status…" outlives the remount after an answer. */
  savedStatus?: SavedStatusStore
  batch: CaptureSnapshotDto
  client: ProcessingClient
  view: ProcessingView
  questionId?: string
  /** A lot whose output this step opens in view and highlighted, from the address. */
  focusLotId?: string | null
  /** The batch attention read the header counts from, for the Overview's Needs you. */
  attention?: BatchAttentionDto
  /** How the attention read stands; Needs you says so once it fails, rather than waiting. */
  attentionStanding?: Standing
  navigate: (view: ProcessingView, questionId?: string) => void
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => Promise<void>
  retiredLotIds?: ReadonlySet<string>
  /** The batch instructions and how to save them; absent where this setup has none. */
  instructions?: {
    text: string | undefined
    unavailable?: boolean
    instruct?: (text: string, revision: string, key: string) => Promise<unknown>
    /** Whether the saved instructions reached the agents, kept across Processing's remounts. */
    delivery?: InstructionDelivery
    /** Sends the saved instructions to the agents again. */
    deliver?: () => Promise<void>
  }
  /**
   * Shown from restored snapshots while the batch's own fresh read is still landing: every command
   * and edit stays unavailable, whatever this mount's reads verify.
   */
  displayOnly?: boolean
}

type PinnedQuestion = {
  question: ProcessingSnapshotDto['jobs'][number]['questions'][number]
  captureRevision: string
}

/** A refused or unconfirmed command, and the drawer session it was sent from, if any. */
type CommandRefusal = {
  message: string
  drawer: { jobId: string; attemptId: string | null } | null
}

export function ProcessingWorkspace({
  batch,
  client,
  view,
  questionId: routeQuestionId,
  focusLotId = null,
  attention,
  attentionStanding = 'updating',
  navigate,
  onDirtyChange,
  onSaved,
  retiredLotIds = NO_RETIRED_LOTS,
  instructions,
  sessionId = null,
  sessionPageJobId,
  sessionPageAttemptId,
  drawerRestore,
  answerOutcomes: batchOutcomes,
  savedStatus: batchSavedStatus,
  edit,
  displayOnly = false,
}: Props) {
  const { agents, media, records } = useApiClients()
  // Match questions are the app's own, read and answered by the Match page, not by these forms.
  const questionId = view === 'match' ? undefined : routeQuestionId
  // Without Batch's store, as in a standalone mount, this mount keeps its own.
  const [ownOutcomes] = useState(createAnswerOutcomes)
  const answerOutcomes = batchOutcomes ?? ownOutcomes
  // A confirmed answer re-renders every surface that lists its question.
  useSyncExternalStore(answerOutcomes.subscribe, answerOutcomes.version)

  const confirmedAnswer = (questionId: string) => answerOutcomes.get(questionId)

  // A route change shows the session its link names, or none: opening a question navigates, and
  // the drawer closes only once the route actually changes.
  const route = `${view}:${routeQuestionId}:${sessionId}`
  // A drawer open when an answer's reload remounted Processing comes back on the same route.
  const [restored] = useState(() => {
    const pending = drawerRestore?.peek()

    return pending && pending.route === route ? pending : null
  })
  // The drawer shows one session: its job, and the attempt it opened on (or, from a session link,
  // the first that a read holds live), so a requeue never swaps in the job's next session.
  const [drawer, setDrawer] = useState<{
    route: string
    jobId: string | null
    attemptId: string | null
  }>({
    route,
    jobId: sessionId ?? restored?.jobId ?? null,
    attemptId: restored?.attemptId ?? null,
  })
  const [refusal, setRefusal] = useState<CommandRefusal | null>(null)
  if (drawer.route !== route) {
    setDrawer({ route, jobId: sessionId, attemptId: null })
    setRefusal((held) => refusalAfterLeaving(held, drawer.jobId))
  }
  const sessionJobId = drawer.route === route ? drawer.jobId : sessionId

  function setSessionJobId(jobId: string | null, attemptId: string | null = null) {
    setDrawer({ route, jobId, attemptId })
    setRefusal((held) => refusalAfterLeaving(held, sessionJobId))
  }

  // Every mount clears the store once its state has read it, matching route or not. Unmounting
  // disarms an answer no reload carried, so a later reload from another tab can't carry it.
  useEffect(() => {
    drawerRestore?.clear()
    return () => drawerRestore?.disarm()
  }, [drawerRestore])

  // The answer form and the instruction field each keep the navigation guard on their own.
  const drafts = useDirtySources(onDirtyChange)
  // The pinned answer and each drawer answer are the only drafts besides these two.
  const answerDirty = drafts.hasOtherSources('instructions', 'correction', 'images')
  // A save reloads Processing; the other draft is locked until that finishes.
  const [saving, setSaving] = useState<'answer' | 'instructions' | null>(null)
  const pollInterval = useRetainedPollInterval()
  const scope = useServerScope()
  const queryKey = serverQueryKey(scope, 'processing', batch.id)
  const queryClient = useQueryClient()
  const restoredSnapshot = useRestoredSnapshot('processing', batch.id)
  // Only a read this mount saw start verifies commands; cache writes and snapshots never do.
  const fresh = useFreshRead({
    queryKey,
    queryFn: () => client.read(batch.id),
    refetchInterval: pollInterval,
    restored: restoredSnapshot,
  })
  const snapshotQuery = fresh.query
  useSnapshotWriter(
    'processing',
    batch.id,
    fresh.verified ? snapshotQuery.data : undefined,
    fresh.verifiedRead,
  )
  const snapshot = fresh.data
  const fieldQuestions = useFieldQuestions(client, batch.id, view === 'examine')
  // Examine's values show how their lots use them, as Review does, from the same records.
  const lotRecords = useBatchRecords(
    view === 'examine' ? records : undefined,
    batch.id,
    batch.revision,
  )
  // The batch's own session list: one row per session with its earlier attempts, a page at a time.
  const batchSessions = useSessionList(agents?.sessions ?? NO_SESSIONS, {
    filter: 'all',
    batchId: batch.id,
    enabled: agents !== undefined && sessionPageJobId === undefined,
    refetchInterval: pollInterval,
  })
  const agentStep = isAgentStage(view) ? view : undefined
  // A step page warns when its model is no longer offered, from the same list Settings shows.
  const catalogSource = agents?.modelCatalog
    ? { modelCatalog: agents.modelCatalog, refreshModelCatalog: agents.refreshModelCatalog }
    : undefined
  const decisions = (snapshot?.jobs ?? []).map((job) => job.start_fresh)
  const settingsKey = serverQueryKey(scope, 'agent-settings')
  const settingsFresh = useFreshRead({
    queryKey: settingsKey,
    queryFn: () => agents!.settings(),
    enabled:
      agents !== undefined &&
      (view === 'overview' ||
        (agentStep !== undefined && catalogSource !== undefined) ||
        decisions.some((decision) => typeof decision?.settings_revision === 'string')),
    refetchInterval: SETTINGS_VERIFY_MS,
  })
  const agentSettings = settingsFresh.query
  const signIns = agentStep &&
    agentSettings.data && {
      claude: agentSettings.data.providers.claude.authentication,
      codex: agentSettings.data.providers.codex.authentication,
    }
  const catalog = useModelCatalog(catalogSource, {
    enabled: agentStep !== undefined,
    authentication: signIns,
  })
  const settingsStanding = useSettingsStanding(settingsFresh)
  useSettingsCatchUp(decisions, queryKey, agentSettings.data?.revision, settingsKey)

  // A read that failed or paused keeps old data; it is withheld rather than shown as current.
  const liveRead = (read: { isSuccess: boolean; isError: boolean; fetchStatus: string }) =>
    read.isSuccess && !read.isError && read.fetchStatus !== 'paused'

  // Counted by the server across every attempt of the batch, whatever page is loaded.
  const started = liveRead(batchSessions.fresh.query)
    ? (batchSessions.list?.batches.find((item) => item.batch_id === batch.id)?.first_started_at ??
      undefined)
    : undefined
  const sessionLimit =
    settingsStanding === 'unavailable' ? undefined : agentSettings.data?.session_concurrency
  const runsModel =
    agentStep && agentSettings.data ? stepModel(agentSettings.data, agentStep) : null
  const runsOn = runsModel ? catalog.viewsFor(signIns)[runsModel.provider] : undefined
  const modelGone =
    runsModel && runsOn && notOffered(runsOn, runsModel.model)
      ? modelName(runsOn, runsModel.model)
      : null
  // What is offered depends on the settings and that provider's list alike.
  const modelStanding = worstStanding([
    settingsStanding,
    runsModel ? catalog.standingOf(runsModel.provider) : 'current',
  ])
  const modelWarning =
    modelGone || (catalogSource && runsModel && modelStanding !== 'current') ? (
      <ModelWarning name={modelGone} standing={modelStanding} />
    ) : undefined
  // The batch's own read says whether it is paused; a change shows once it is read again. Pause
  // and Resume send no revision, so they wait for a read started after the last live hint.
  const revisionlessReady = !displayOnly && fresh.settledAfterHint
  const revisionlessReason = revisionlessReady ? undefined : (fresh.reason ?? 'Updating…')
  // A message carries no revision either, on the session page and in the drawer alike.
  // `batch` can be older than either: a draft pins it, and Capture's read can lag behind this one.
  // A read that has since failed still says what it saw.
  const capture = useCachedData<CaptureSnapshotDto>(serverQueryKey(scope, 'capture', batch.id), {
    lastKnown: true,
  })
  // What is shown is the newest read's, while an open draft keeps editing the batch it started on.
  const shownBatch = capture && isLaterRead(capture, batch) ? capture : batch
  const captureFailed = useReadFailed(serverQueryKey(scope, 'capture', batch.id))
  const standing = snapshot
    ? batchStanding([
        { revision: snapshot.capture_revision, standing: fresh.standing },
        { revision: shownBatch.revision, standing: captureFailed ? 'unavailable' : 'current' },
      ])
    : fresh.standing
  const archived = batchArchived(
    batch,
    capture,
    snapshot && { revision: snapshot.capture_revision, archived: snapshot.archived === true },
  )
  const messageUnavailable = archived ? 'Resume the batch to send messages.' : revisionlessReason
  const pause =
    agents?.pause && snapshot
      ? {
          paused: snapshot.paused === true,
          unavailableReason: revisionlessReason,
          readyNow: () => !displayOnly && fresh.settledAfterHintNow(),
          change: async (paused: boolean) => {
            if (displayOnly || !fresh.settledAfterHintNow()) {
              throw new Error('processing_fresh_read_required')
            }
            await agents.pause!(batch.id, paused)
            await Promise.all([
              queryClient.invalidateQueries({ queryKey }),
              queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'agent-sessions') }),
            ])
          },
        }
      : undefined
  // Capture's media read names Examine's photos by file and group.
  const mediaSnapshot = useFreshRead({
    queryKey: serverQueryKey(scope, 'media', batch.id),
    queryFn: () => media!.snapshot(batch.id),
    enabled: media !== undefined && view === 'examine',
    refetchInterval: pollInterval,
  }).query
  const offline = fresh.phase === 'failed'
  // Edits and instructions are closed in an archived batch, and while only restored data shows.
  const fenced = archived || displayOnly
  let imagesClosedReason: string | undefined
  if (archived) {
    imagesClosedReason = 'Resume the batch to confirm images.'
  } else if (displayOnly) {
    imagesClosedReason = 'Updating…'
  }
  const waitingForRead = displayOnly || !fresh.verified
  const [pinned, setPinned] = useState<PinnedQuestion | null>(null)
  const [busy, setBusy] = useState(false)
  // A confirmed command whose read failed, until a newer read than the one shown lands.
  const [ownSavedStatus] = useState(createSavedStatus)
  const savedStatus = batchSavedStatus ?? ownSavedStatus
  useSyncExternalStore(savedStatus.subscribe, savedStatus.version)
  const savedUnread = savedStatus.get()
  const savedUnreadShown =
    savedUnread !== null && freshReads(queryClient).lastReadOrder(queryKey) === savedUnread.lastRead
  const mountSignal = useMountSignal()
  const [selected, setSelected] = useState<string[]>([])
  // The start sent and not yet answered. With no answer it may have been taken, so it is repeated
  // exactly as it was sent, and its lots stay chosen from the first send until it is answered.
  const [sentStart, setSentStart] = useState<{
    input: ProcessingStartDto
    key: string
  } | null>(null)
  // Pins the first exact question/context read for this URL, during render so no frame shows it
  // as unavailable. Polling cannot substitute another; warm cache data cannot establish one.
  if (!questionId) {
    if (pinned) {
      setPinned(null)
    }
  } else if (pinned?.question.id !== questionId && !waitingForRead && !offline && snapshot) {
    // Only an open question takes a form; an answered or closed one shows its card instead.
    const question = snapshot.jobs
      .flatMap((job) => job.questions)
      .find(
        (candidate) =>
          candidate.id === questionId &&
          candidate.state === 'open' &&
          !confirmedAnswer(candidate.id),
      )
    if (question) {
      setPinned({ question, captureRevision: snapshot.capture_revision })
    }
  } else if (
    pinned &&
    snapshot &&
    pinned.captureRevision !== snapshot.capture_revision &&
    !waitingForRead &&
    !offline &&
    !drafts.isDirty('answer') &&
    saving !== 'answer'
  ) {
    // Another answer moved the capture revision; a clean form follows it so it stays answerable.
    const question = snapshot.jobs
      .flatMap((job) => job.questions)
      .find((candidate) => candidate.id === questionId && candidate.state === 'open')
    if (question) {
      setPinned({ question, captureRevision: snapshot.capture_revision })
    }
  }

  function commandReadAvailable() {
    return !archived && !busy && !displayOnly && fresh.commandsReadyNow()
  }

  /**
   * Start fresh waits for a read started after the last live hint though it sends revisions: what
   * allows it, such as a slot being released, can change without one. Processing says if the batch
   * is archived.
   */
  function freshReadAvailable(job: ProcessingJobDto) {
    const used = job.start_fresh?.settings_revision
    const settingsReady =
      !agents ||
      typeof used !== 'string' ||
      // Any read made since the last hint will do, such as one the Agents page started.
      (readAfterHint(queryClient, settingsKey, 'settled') &&
        settingsAreRecent(queryClient.getQueryState(settingsKey)?.dataUpdatedAt ?? 0) &&
        queryClient.getQueryData<AgentSettingsDto>(settingsKey)?.revision === used)
    return (
      !busy &&
      !displayOnly &&
      fresh.settledAfterHintNow() &&
      settingsReady &&
      freshUnavailable(job) === undefined
    )
  }

  /** Reads Processing after a command, waiting through a live update's cancel for its replacement. */
  async function refresh() {
    await readReplacingCancels({
      client: queryClient,
      queryKey,
      // Only a read started after the command counts.
      after: freshReads(queryClient).nextOrder(),
      read: async () => {
        const result = await snapshotQuery.refetch({ throwOnError: true })
        if (!result.data) {
          throw new Error('processing_snapshot_missing')
        }
        return result.data
      },
      signal: mountSignal(),
    })
  }

  /** A confirmed command whose read failed: the last status shows until a read lands. */
  function showSavedUnread() {
    const registry = freshReads(queryClient)
    savedStatus.set({
      lastRead: registry.lastReadOrder(queryKey),
      shownAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? Date.now(),
    })
  }

  /**
   * `startFresh` names a refusal by Start fresh's reasons; other commands keep their own words.
   * `fromDrawer` commands were sent from the open drawer, which then shows their refusal.
   * `unanswered`: an earlier send under the same key got no answer.
   * `answering` commands leave a refused answer to its form, which keeps the draft and says why.
   */
  async function perform(
    work: () => Promise<unknown>,
    {
      startFresh = false,
      fromDrawer = false,
      answering = false,
      unanswered = false,
      ready = commandReadAvailable,
    } = {},
  ) {
    if (!ready()) {
      throw new Error('processing_fresh_read_required')
    }
    const sentFrom =
      fromDrawer && sessionJobId ? { jobId: sessionJobId, attemptId: drawer.attemptId } : null

    const refuse = (message: string) => setRefusal({ message, drawer: sentFrom })

    setBusy(true)
    setRefusal(null)
    let commandFailed = false
    let refusedAnswer: ConfirmedAnswerRefusal | null = null
    let commandFailure: unknown = null
    let refusedWhy: string | undefined
    try {
      await work()
    } catch (failure) {
      commandFailed = true
      commandFailure = failure
      refusedAnswer = answering ? confirmedAnswerRefusal(failure) : null
      refusedWhy = processingCommandRefusal(failure, { startFresh, unanswered })
      if (refusedForAccess(failure)) {
        // A read would wait for access, and nothing changed for one to show.
        refuse(failureMessage(classifyFailure(failure)))
        setBusy(false)
        throw failure
      }
      if (!refusedAnswer) {
        refuse(refusedWhy ?? NOT_CONFIRMED)
      }
    }

    try {
      await refresh()
    } catch (failure) {
      if (failure instanceof ReadAbandoned) {
        // Unmounted: nothing is left to show the read on.
      } else if (!commandFailed) {
        showSavedUnread()
      } else {
        refuse(unreadAfterFailureMessage(refusedAnswer, refusedWhy))
      }
    } finally {
      setBusy(false)
    }

    if (refusedAnswer) {
      throw commandFailure
    }
    if (commandFailed) {
      throw new Error('processing_command_not_confirmed')
    }
  }

  async function answer(
    id: string,
    input: ProcessingAnswerDto,
    key: string,
    { fromDrawer = false } = {},
  ) {
    // Where focus was at Send, so a later move of the operator's cancels the move after it.
    const sentFrom = document.activeElement
    setSaving('answer')
    try {
      const question = allQuestions.find((candidate) => candidate.id === id)
      // The focus target is chosen now, from the questions this surface showed open.
      const next = fromDrawer ? null : nextFocusAfter(id)

      // Each answer form reports itself clean once its own save is confirmed.
      const save = async () => {
        const receipt = await client.answer(batch.id, id, input, key)
        // Confirmed: the line shows it saved through a failed read or a remount.
        answerOutcomes.record(
          {
            questionId: id,
            answerId: receipt.answer_id,
            values: question ? sentAnswerValues(question, input) : [],
            savedAt: new Date().toISOString(),
          },
          next,
          sentFrom,
        )
      }

      await perform(save, { fromDrawer, answering: true })
      // The reload remounts Processing; an open drawer comes back, focused as it would have been.
      if (sessionJobId === null) {
        drawerRestore?.disarm()
      } else {
        drawerRestore?.set({
          route,
          jobId: sessionJobId,
          attemptId: drawer.attemptId,
          focusNext: fromDrawer,
        })
      }
      // The batch says so itself when its saved values can't be read.
      await onSaved()
    } finally {
      setSaving(null)
    }
  }

  const examineLead = snapshot?.jobs.find(
    (job) => job.stage === 'examine' && job.subject_id === null,
  )

  /** Whether the read naming each session is current enough for a message, asked at the press. */
  const messagesReadyNow = () => !displayOnly && fresh.settledAfterHintNow()

  // An archived batch takes no messages.
  const leadRecipient = archived ? undefined : recipientOf(examineLead)
  const sharper: SharperAsk | undefined = client.chat && {
    ...(leadRecipient ? { recipient: leadRecipient } : {}),
    ...(revisionlessReason ? { reason: revisionlessReason } : {}),
    readyNow: messagesReadyNow,
    send: (request, receiptOnly) => sendRequest(client.chat!, batch.id, request, receiptOnly),
  }

  async function saveInstructions(text: string, revision: string, key: string) {
    setSaving('instructions')
    try {
      await instructions?.instruct?.(text, revision, key)
    } finally {
      setSaving(null)
    }
  }

  function start() {
    const unanswered = sentStart !== null
    const { input, key } = sentStart ?? {
      input: {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: batch.revision,
        subject_ids: startable,
        stages: ['research', 'images'],
      } satisfies ProcessingStartDto,
      key: crypto.randomUUID(),
    }

    const send = async () => {
      setSentStart({ input, key })
      try {
        await client.start(batch.id, input, key)
        setSentStart(null)
      } catch (failure) {
        if (!outcomeUnknown(failure, unanswered)) {
          setSentStart(null)
        }
        throw failure
      }
    }

    void perform(send, { unanswered }).catch(() => {})
  }

  /**
   * Explicitly replace the provider conversation while retaining its application lineage. A
   * refusal says why; either way the reads carrying eligibility are read again, since settings
   * saved in another tab reach this one only then.
   */
  function restart(job: ProcessingSnapshotDto['jobs'][number], { fromDrawer = false } = {}) {
    if (!client.replaceSession) {
      return
    }
    void perform(
      () =>
        client.replaceSession!(
          batch.id,
          job.id,
          {
            // From the same read as the job's revision and eligibility.
            expected_capture_revision: snapshot?.capture_revision ?? batch.revision,
            expected_revision: job.revision,
            // A lot waiting for a session has no attempt yet.
            attempt_id: job.attempt_id ?? null,
          },
          crypto.randomUUID(),
        ),
      { startFresh: true, fromDrawer, ready: () => freshReadAvailable(job) },
    )
      .catch(() => {})
      .finally(() => {
        void queryClient.invalidateQueries({ queryKey })
        void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'agent-sessions') })
      })
  }

  /** Why Start fresh can't run for this job now, from its eligibility or this mount's read. */
  function freshUnavailable(job: ProcessingSnapshotDto['jobs'][number] | undefined) {
    if (!client.replaceSession) {
      return 'Start fresh is not available for this setup.'
    }
    if (archived) {
      return startFreshReason({ allowed: false, reason: 'batch_archived' })
    }
    if (offline) {
      return 'Processing status is unavailable.'
    }
    if (freshBlocked) {
      return 'Updating…'
    }
    return freshEligibility(
      job?.start_fresh,
      { current: fresh.nonStatusCurrent, failed: false },
      agents && {
        revision: agentSettings.data?.revision,
        current: settingsStanding === 'current',
        failed: settingsFresh.phase === 'failed',
      },
    )
  }

  const jobs = snapshot?.jobs.filter((job) => onStep(job.stage, view)) ?? []
  const currentQuestion = snapshot?.jobs
    .flatMap((job) => job.questions)
    .find((question) => question.id === questionId)
  const unconfigured = snapshot?.runner_status === 'unconfigured'
  const disabled = archived || busy || offline || waitingForRead
  // Waiting only for this mount's read is said quietly: the commands stay focusable and say why.
  const waitReason =
    waitingForRead && !displayOnly && !archived && !busy && !offline ? 'Updating…' : undefined
  const runnerDisabled = disabled || unconfigured
  const freshBlocked = busy || offline || waitingForRead || unconfigured
  const subjects = new Map(
    [...shownBatch.lots, ...shownBatch.parts].map(
      (subject) => [subject.id, subject.label] as const,
    ),
  )

  const subjectLabel = (id: string | null) =>
    id === null ? 'Whole batch' : (subjects.get(id) ?? 'Unknown subject')

  // `retiredLotIds` follows the page's own batch, so it can miss one the newest read has retired.
  const retired = new Set([
    ...retiredLotIds,
    ...shownBatch.lots.flatMap((lot) => (lot.retired ? [lot.id] : [])),
  ])
  const liveLots = shownBatch.lots.filter((lot) => !retired.has(lot.id))
  const activeLotIds = new Set(liveLots.map((lot) => lot.id))
  // A lot can be retired while Processing stays open.
  const startable = selected.filter((id) => activeLotIds.has(id))

  const lotLabel = (id: string) => subjects.get(id) ?? 'The lot'

  const answeredContext = {
    batchId: batch.id,
    confirmed: confirmedAnswer,
    liveLotLabel: (id: string | null) =>
      id !== null && activeLotIds.has(id) ? subjects.get(id) : undefined,
    stageName: (job: ProcessingJobDto) => STEP_LABEL[processingStepFor(job.stage)] ?? 'The agent',
  }

  /** The jobs' answered questions, folded under "Answered" below their open ones. */
  function answeredGroup(groupJobs: readonly ProcessingJobDto[]) {
    return (
      <AnsweredQuestions items={answeredItems(groupJobs, answeredContext)} lotLabel={lotLabel} />
    )
  }

  /** A question's card once it takes no new answer: its Answered line, or why it closed. */
  function questionOutcome(question: ProcessingQuestionDto) {
    const jobs = snapshot?.jobs ?? []
    if (isAnswered(question, confirmedAnswer)) {
      const job = jobs.find((candidate) => candidate.id === question.job_id)
      const [item] = job ? answeredItems([{ ...job, questions: [question] }], answeredContext) : []
      return item ? <AnsweredQuestion {...item} lotLabel={lotLabel} /> : null
    }
    if (question.state === 'open') {
      return null
    }
    return <ClosedQuestion question={question} {...closedLinks(jobs, question, batch.id)} />
  }

  /** A loaded question card that will take a form once a fresh read pins its open question. */
  function formAwaited(page: HTMLElement | null, after: string) {
    const openCards = allQuestions.filter(
      (question) =>
        question.state === 'open' &&
        question.id !== after &&
        !confirmedAnswer(question.id) &&
        page?.querySelector(`[data-question-card="${question.id}"]`),
    )
    const formed = openCards.some((question) =>
      page?.querySelector(`[data-question-form="${question.id}"] :is(input, textarea)`),
    )

    return openCards.length > 0 && !formed && waitingForRead
  }

  /** The session's closed questions, each saying why, unless a kept draft form says it already. */
  function closedQuestions(job: ProcessingJobDto) {
    return job.questions
      .filter(
        (question) => question.state === 'superseded' && !drafts.isDirty(`answer:${question.id}`),
      )
      .map((question) => <div key={`closed:${question.id}`}>{questionOutcome(question)}</div>)
  }

  /** Where focus goes once a step page's answer folds: the next open question, or "Answered". */
  function nextFocusAfter(answeredId: string): AnswerFocusTarget | null {
    // The page mounts forms only for questions in its loaded history, so the form is found then.
    if (sessionPageJobId !== undefined) {
      return { kind: 'page_form', after: answeredId }
    }
    if (view === 'overview') {
      return null
    }
    const next = (source?.questions ?? []).find(
      (question) => question.step === view && question.id !== answeredId,
    )
    return next ? { kind: 'question', questionId: next.id } : { kind: 'answered' }
  }

  const retained = snapshot ? retainedJobsSource(snapshot, subjects, activeLotIds, retired) : null
  // A question this tab answered leaves the open lists at once, before any read says so.
  const source = retained && {
    ...retained,
    questions: retained.questions.filter((question) => !confirmedAnswer(question.id)),
  }
  // The batch's session list as rows, once read; until then the snapshot's, which can be fewer. A
  // list that can't be read again keeps its rows, and its standing says so.
  const sessionList = batchSessions.list
    ? {
        rows: listedSessions(batchSessions.rows, subjects, activeLotIds),
        more: batchSessions,
      }
    : undefined
  // Rows come from the session list once read, otherwise from the snapshot; each from its own read.
  const sessionStatusStale: ReadonlySet<string> = sessionList
    ? batchSessions.statusStale
    : new Set(
        fresh.displayCurrent || standing === 'unavailable'
          ? []
          : (source?.sessions ?? []).map((row) => row.jobId),
      )

  /**
   * A refusal that holds whatever attempt the job is on, such as an archived batch or a retired
   * lot; only the attempt's own state waits for the reads to agree.
   */
  function lastingRefusal(job: ProcessingSnapshotDto['jobs'][number] | undefined) {
    // The setup and the archive come first, as the command checks them first.
    if (!client.replaceSession || archived) {
      return freshUnavailable(undefined)
    }
    // The batch read knows a retired lot whatever the job's eligibility says.
    if (job?.subject_id && retired.has(job.subject_id)) {
      return startFreshReason({ allowed: false, reason: 'subject_retired' })
    }
    const eligibility = job?.start_fresh
    // Through the same test as any decision, so an overtaken one isn't given as the reason.
    const ofJob =
      eligibility && !eligibility.allowed && eligibility.reason !== 'session_not_replaceable'
        ? freshUnavailable(job)
        : undefined
    return ofJob ?? freshUnavailable(undefined)
  }

  /** A failed session row's recovery, from this mount's read of its job. */
  function sessionRecovery(session: SourceSession): RowRecovery {
    const job = snapshot?.jobs.find((candidate) => candidate.id === session.jobId)
    // The row offers Start fresh by its own state. The row and this mount's read must show the
    // same recoverable attempt, or the press would replace another one; it waits until they do.
    const sameAttempt = job !== undefined && session.attemptId === job.attempt_id
    const runnable =
      sameAttempt && job.session_state !== undefined && RECOVERABLE.has(job.session_state)
    const startFresh = {
      run: () => {
        if (runnable) {
          restart(job)
        }
      },
      // A reason that holds whatever the job, such as an archived batch, still shows.
      reason: runnable ? freshUnavailable(job) : (lastingRefusal(job) ?? 'Updating…'),
    }
    return {
      startFresh: RECOVERABLE.has(session.state) ? startFresh : undefined,
      lotHref: session.lotId
        ? batchHref(batch.id, { tab: 'review', view: 'lots', lotId: session.lotId })
        : undefined,
      loadFailure: client.failure,
      rawOutput: rawOutputReader(client),
    }
  }

  const lotRows = snapshot
    ? lotSteps(snapshot.jobs, liveLots, { paused: snapshot.paused === true })
    : []
  const stage = lotStage(view)
  const focusRow = stage && lotRows.find((row) => row.lotId === focusLotId)
  const focusStep = focusRow ? focusRow.steps[stage!] : undefined
  // The target changes when output first appears, so a restored read's entry gives way to it.
  const focusKey = focusRow ? `${view}:${focusRow.lotId}:${focusStep!.hasOutput}` : null
  const loaded = snapshot !== undefined
  const scrolledTo = useRef<string | null>(null)
  // Brings the focused lot's output into view once per address, after it has rendered.
  useEffect(() => {
    if (!focusKey) {
      // Leaving the focus lets a later visit to the same lot scroll to it again.
      scrolledTo.current = null
      return
    }
    if (scrolledTo.current === focusKey) {
      return
    }
    const target = document.querySelector<HTMLElement>('[data-focused-lot]')
    if (target) {
      scrolledTo.current = focusKey
      target.scrollIntoView?.({ block: 'center' })
    }
  }, [focusKey, loaded])
  const drawerJob = snapshot?.jobs.find((job) => job.id === sessionJobId && job.session_state)
  // Only a verified read pins the drawer: a restored snapshot's attempt IDs are stand-ins.
  if (
    drawer.route === route &&
    drawer.jobId !== null &&
    drawer.attemptId === null &&
    drawerJob &&
    !waitingForRead
  ) {
    setDrawer({ ...drawer, attemptId: drawerJob.attempt_id ?? null })
  }
  const liveSessionJob =
    drawerJob && (drawer.attemptId === null || drawerJob.attempt_id === drawer.attemptId)
      ? drawerJob
      : undefined
  // The session the drawer shows, once pinned: its history, header and sends name it.
  const drawerAttempt = (drawer.route === route && drawer.attemptId) || undefined
  const drawerStoreKey = pendingSendKey(scope, batch.id, drawerAttempt ?? UNPINNED_SESSION)
  // A message still out keeps the drawer, where its Retry is, when its session is replaced.
  const drawerSending = useUnsettledSends(drawerStoreKey, sessionJobId ?? '').length > 0
  // How it ended keeps the drawer too: that it was queued, or its text back in the box.
  const drawerRecovered = recoveredKey(drawerStoreKey, sessionJobId ?? '')
  /** The draft in the drawer's message box, which closing it discards. */
  const drawerBox = useRef<string | null>(null)
  const drawerDraftKey = chatDraftKey(drawerStoreKey, sessionJobId ?? '')
  const drawerReturned = usePendingMessage(drawerDraftKey) !== ''
  const sendKept = usePendingQueued(drawerRecovered) !== '' || drawerSending || drawerReturned

  /**
   * Opens a job's session in the drawer while this read holds it live, and the row's attempt if it
   * names one; otherwise its page, as for a failed group whose lots wait for another claim.
   */
  const openSession: OpenSession = (jobId, row) => {
    const job = snapshot?.jobs.find((item) => item.id === jobId)
    const live =
      Boolean(job?.session_state) &&
      (row?.attemptId === undefined || row.attemptId === job?.attempt_id)
    const page =
      // Without a row, the lot's whole history.
      row?.href ?? (job && sessionPageHref(batch.id, processingStepFor(job.stage), jobId, null))
    if (!live && page) {
      location.hash = page
      return
    }
    setSessionJobId(jobId, waitingForRead ? null : (row?.attemptId ?? job?.attempt_id ?? null))
  }

  // The page's answer has folded; focus follows once its target has rendered, even after a
  // failed read or a remount, as the drawer's restore does.
  const workspace = useRef<HTMLElement>(null)
  useEffect(() => {
    const target = answerOutcomes.pendingFocus()
    // While the answer's reload runs, this mount may be about to go; the next one moves focus.
    if (!target || saving === 'answer') {
      return
    }
    const page = workspace.current
    // A next question that closed meanwhile gives way to the Answered heading.
    const stillOpen =
      target.kind !== 'question' ||
      allQuestions.some(
        (question) =>
          question.id === target.questionId &&
          question.state === 'open' &&
          !confirmedAnswer(question.id),
      )
    // A loaded question card whose form waits for this mount's fresh read is waited for.
    if (target.kind === 'page_form' && formAwaited(page, target.after)) {
      return
    }
    const element = focusTarget(page, stillOpen ? target : { kind: 'answered' })
    if (element) {
      element.focus()
      answerOutcomes.focusPlaced(element)
    }
  })
  // A fresh read that returns a question answered, in any tier, replaces this tab's outcome.
  const answeredInRead =
    fresh.verified && snapshot
      ? snapshot.jobs
          .flatMap((job) => job.questions)
          .filter((question) => question.state === 'answered')
          .map((question) => question.id)
          .join(' ')
      : ''
  useEffect(() => {
    if (answeredInRead) {
      answerOutcomes.prune(new Set(answeredInRead.split(' ')))
    }
  }, [answeredInRead, answerOutcomes])

  /** An answer form other than this source has an unsaved draft. */
  const otherAnswerDirty = (source: string) =>
    drafts.hasOtherSources('instructions', 'correction', 'images', source)

  // Drawer answers are the answer sources other than the page's; a chat draft typed in the
  // drawer also protects the drawer against silent close.
  const unsavedInDrawer = otherAnswerDirty('answer')
  const hasChatDraft = useSyncExternalStore(subscribeUnsavedDrafts, hasUnsavedDrafts)
  const drawerHasUnsaved = unsavedInDrawer || hasChatDraft
  // A drawer holding an unsaved answer or chat draft stays open, on the job as last read, if its
  // session leaves the read; its forms then show their questions as superseded and keep the draft.
  const [lastDrawerJob, setLastDrawerJob] = useState(liveSessionJob)
  if (liveSessionJob && liveSessionJob !== lastDrawerJob) {
    setLastDrawerJob(liveSessionJob)
  }
  const sessionJob =
    liveSessionJob ??
    ((drawerHasUnsaved || sendKept) && lastDrawerJob?.id === sessionJobId
      ? lastDrawerJob
      : undefined)
  // Every session drawer answers its questions in place (`DrawerAnswers`); a question already
  // pinned on the page is answered there and linked from the drawer.
  const answersInDrawer = sessionJob !== undefined

  // A drawer with an unsaved answer or chat draft stays open until it is saved, sent or discarded.
  const [closeBlocked, setCloseBlocked] = useState(false)

  // The drawer shows its session: the questions its attempt asked, whichever lot's job holds them.
  const drawerSession = (job: ProcessingJobDto | undefined) =>
    job?.attempt_id ? questionsInSessions(snapshot?.jobs ?? [], new Set([job.attempt_id])) : []

  // A group's drawer names each question's lot, since several lots may be asked the same thing.
  const drawerLots = (snapshot?.jobs ?? []).filter(
    (job) => liveSessionJob?.attempt_id && job.attempt_id === liveSessionJob.attempt_id,
  ).length
  // Only the live read's questions are open; a session that left has none.
  const openInDrawer = drawerSession(liveSessionJob)
    .flatMap((job) => job.questions)
    .filter((question) => question.state === 'open' && !confirmedAnswer(question.id))
  const allQuestions = snapshot?.jobs.flatMap((job) => job.questions) ?? []
  if (closeBlocked && !drawerHasUnsaved) {
    setCloseBlocked(false)
  }

  function questionLink(question: ProcessingQuestionDto) {
    const step = processingStepFor(sessionJob?.stage ?? '')

    return (
      <Link
        key={question.id}
        onClick={(event) => {
          // On this question's own step page the link changes no route, so it closes the drawer
          // the way Close does: never past an unsaved drawer answer or chat draft.
          if (question.id === questionId && step === view) {
            if (drawerHasUnsaved) {
              event.preventDefault()
              setCloseBlocked(true)
            } else {
              closeDrawer()
            }
          }
        }}
        href={batchHref(batch.id, { tab: 'processing', step, questionId: question.id })}
      >
        {questionView(question).title}
      </Link>
    )
  }

  function closeDrawer() {
    if (sessionJobId) {
      // Only the draft in its box; the lot's others are kept.
      if (drawerBox.current) {
        confirmPending(drawerBox.current)
      }
      confirmPending(drawerRecovered)
    }
    drawerRestore?.disarm()
    setCloseBlocked(false)
    setSessionJobId(null)
    // A session link's query would reopen the drawer when the batch next reloads.
    clearSessionLink()
  }

  // An open drawer whose session has left the read closes once it holds no unsaved answer: at
  // once if it held none, or when its last draft is saved or discarded. Its session link goes
  // too, so the drawer doesn't come back with the session.
  const sessionLeft =
    sessionJobId !== null &&
    snapshot !== undefined &&
    !waitingForRead &&
    !offline &&
    liveSessionJob === undefined &&
    !drawerHasUnsaved &&
    !sendKept
  // Each leave is its own event, so a session that leaves again has its link cleared again.
  const [leave, setLeave] = useState<{ jobId: string } | null>(null)
  if (sessionLeft) {
    setDrawer({ route, jobId: null, attemptId: null })
    setCloseBlocked(false)
    setLeave({ jobId: sessionJobId })
  }
  // Syncs the URL with that close: a session link left in it would reopen the drawer.
  useEffect(() => {
    if (leave !== null) {
      clearSessionLink(leave.jobId)
    }
  }, [leave])

  /**
   * A session page's question card answered in place, with the drawer's form and guards. It stays
   * mounted when the question closes, so an unsaved draft is kept and shown as superseded.
   */
  function pageAnswerForm(id: string) {
    if (!snapshot) {
      return null
    }
    const open = allQuestions.filter(
      (question) => question.id === id && question.state === 'open' && !confirmedAnswer(id),
    )
    const question = allQuestions.find((candidate) => candidate.id === id)
    // A lot group's forms say which lot each is for, as the drawer's do.
    const groupLots = snapshot.jobs.filter(
      (job) => question?.attempt_id && job.attempt_id === question.attempt_id,
    ).length
    return (
      <>
        <DrawerAnswers
          batchId={batch.id}
          lotLabel={answeredContext.liveLotLabel}
          nameLots={groupLots > 1}
          questions={open}
          lookup={(questionId) => allQuestions.find((candidate) => candidate.id === questionId)}
          captureRevision={snapshot.capture_revision}
          fresh={!waitingForRead}
          disabled={
            runnerDisabled || drafts.isDirty('instructions') || drafts.isDirty('correction')
          }
          readOnly={archived || saving === 'instructions'}
          saving={saving === 'answer'}
          isDirty={(questionId) =>
            !confirmedAnswer(questionId) && drafts.isDirty(`answer:${questionId}`)
          }
          otherAnswerDirty={(questionId) => otherAnswerDirty(`answer:${questionId}`)}
          answer={(questionId, input, key) => answer(questionId, input, key)}
          readFailed={offline}
          reportFor={(questionId) => drafts.forSource(`answer:${questionId}`)}
          fallback={questionLink}
        />
        {/* An answered question folds into the page's Answered group; a closed one says why. */}
        {question &&
          !isAnswered(question, confirmedAnswer) &&
          !drafts.isDirty(`answer:${id}`) &&
          questionOutcome(question)}
      </>
    )
  }

  /** What the message box of a job's session is told, in the drawer and on its page. */
  const composerGate = (job: ProcessingJobDto | undefined) => ({
    sendUnavailable: messageUnavailable,
    readyNow: messagesReadyNow,
    freshDisabled: freshBlocked || archived || !client.replaceSession || job === undefined,
    freshReason: freshUnavailable(job),
    grouped:
      job?.attempt_id !== undefined &&
      (snapshot?.jobs ?? []).filter(({ attempt_id }) => attempt_id === job.attempt_id).length > 1,
    lotLabel: subjectLabel,
  })

  const pageJob = snapshot?.jobs.find((job) => job.id === sessionPageJobId)
  const sessionPage = sessionPageJobId !== undefined && client.history && client.chat && (
    <SessionPage
      batchId={batch.id}
      jobId={sessionPageJobId}
      attemptId={sessionPageAttemptId}
      step={view}
      client={{ history: client.history, chat: client.chat, brief: client.brief }}
      loadFailure={client.failure}
      rawOutput={rawOutputReader(client)}
      job={pageJob}
      subjectLabel={subjectLabel}
      isLot={(id) => id !== null && activeLotIds.has(id)}
      paused={snapshot?.paused === true}
      answerForm={pageAnswerForm}
      answered={(attemptIds) =>
        answeredGroup(questionsInSessions(snapshot?.jobs ?? [], attemptIds))
      }
      isAnswerDirty={(questionId) => drafts.isDirty(`answer:${questionId}`)}
      verified={!waitingForRead}
      standing={standing}
      composer={{
        ...composerGate(pageJob),
        startFresh: () => {
          if (pageJob) {
            restart(pageJob)
          }
        },
      }}
    />
  )

  // A pinned form stays while its question is open or it holds a draft or an unconfirmed retry.
  const pinnedStanding =
    pinned && snapshot
      ? questionStanding({
          pinned: pinned.question,
          pinnedCaptureRevision: pinned.captureRevision,
          current: currentQuestion,
          currentCaptureRevision: snapshot.capture_revision,
          answeredHere: confirmedAnswer(pinned.question.id) !== undefined,
        })
      : null
  const pinnedForm =
    questionId !== undefined &&
    pinned?.question.id === questionId &&
    (pinnedStanding === 'open' ||
      pinnedStanding === 'context_moved' ||
      // A confirmed answer clears its draft, though the form reports clean only afterwards.
      (drafts.isDirty('answer') && pinnedStanding !== 'answered_here'))
      ? pinned
      : null
  const namedQuestion = questionId ? currentQuestion : undefined
  // The step's Answered group already shows its own answered questions.
  const namedOnPage =
    namedQuestion !== undefined &&
    isAnswered(namedQuestion, confirmedAnswer) &&
    jobs.some((job) => job.id === namedQuestion.job_id)

  // The page behind an open drawer is hidden, so a drawer command's refusal shows in the drawer;
  // once its session leaves the drawer, the page says it.
  const refusedInDrawer =
    !sessionPage &&
    sessionJob !== undefined &&
    client.history !== undefined &&
    client.chat !== undefined &&
    refusedFrom(refusal, sessionJob.id, drawer.attemptId)
  const refusalAlert = refusal && (
    <div role="alert">
      <Banner tone="bad">{refusal.message}</Banner>
    </div>
  )

  const {
    query: activityRead,
    current: activityCurrent,
    failed: activityFailed,
  } = useBatchActivity(client.batchActivity, batch.id)
  // Without a session read the batch has no session activity to show.
  const activity = (
    <RecentActivity
      batchId={batch.id}
      entries={client.batchActivity ? activityRead.data?.entries : []}
      failed={activityFailed}
      updating={client.batchActivity !== undefined && !activityCurrent}
      onRetry={client.batchActivity ? () => void activityRead.refetch() : undefined}
    />
  )
  const tooMany =
    startable.length > MAX_START_SUBJECTS
      ? `Choose at most ${MAX_START_SUBJECTS} lots at a time.`
      : undefined
  const queue = snapshot && (
    <details>
      <Summary>Queue work for selected saved subjects</Summary>
      <Selection
        disabled={archived}
        aria-label="Select saved subjects for a new processing attempt"
      >
        {/* Only a lot has work to start; the server never starts any for a Part. */}
        {liveLots.map((subject) => (
          <label key={subject.id}>
            <input
              type="checkbox"
              checked={selected.includes(subject.id)}
              disabled={sentStart !== null}
              onChange={() =>
                setSelected((previous) =>
                  previous.includes(subject.id)
                    ? previous.filter((id) => id !== subject.id)
                    : [...previous, subject.id],
                )
              }
            />
            {subject.label}
          </label>
        ))}
      </Selection>
      {sentStart && !busy && (
        <Small>
          These lots may already be queued. Queue them again to find out, which can’t queue them
          twice, or reload the page to choose others.
        </Small>
      )}
      <QueueActions>
        <Button
          disabled={
            !waitReason &&
            (runnerDisabled ||
              (!startable.length && !sentStart) ||
              snapshot.capture_revision !== batch.revision)
          }
          reasonDisplay="quiet"
          disabledReason={waitReason ?? tooMany}
          onClick={start}
        >
          Queue new processing attempts
        </Button>
        <HelpButton
          label="About new attempts"
          explanation="A new attempt keeps the values you saved and the results of earlier attempts."
        />
      </QueueActions>
    </details>
  )
  const jobCards = (
    <>
      {jobs.map((job) => (
        <FocusTarget
          key={job.id}
          data-focused-lot={(focusStep?.hasOutput && focusStep.job?.id === job.id) || undefined}
          data-highlighted={focusStep?.job?.id === job.id || undefined}
        >
          {focusStep?.job?.id === job.id && focusStep.partId && (
            <Small>
              {focusRow!.label} uses this output through {subjectLabel(focusStep.partId)}.
            </Small>
          )}
          <ProcessingJobCard
            key={job.id}
            job={job}
            batch={shownBatch}
            disabled={disabled}
            paused={snapshot?.paused === true}
            waitReason={waitReason}
            chooseQuestion={(id) => navigate(view, id)}
            earlier={
              job.session_state && client.history && (job.earlier_sessions ?? 0) > 0 ? (
                <JobEarlierAttempts
                  batchId={batch.id}
                  jobId={job.id}
                  attemptId={job.attempt_id ?? undefined}
                  count={job.earlier_sessions ?? 0}
                  history={client.history}
                />
              ) : undefined
            }
            startFresh={
              job.session_state && RECOVERABLE.has(job.session_state)
                ? { run: () => restart(job), reason: freshUnavailable(job) }
                : undefined
            }
            cancel={() => {
              void perform(() =>
                client.cancel(
                  batch.id,
                  job.id,
                  { expected_revision: job.revision, attempt_id: job.attempt_id },
                  crypto.randomUUID(),
                ),
              ).catch(() => {})
            }}
          />
          {job.subject_id !== null && activeLotIds.has(job.subject_id) && (
            <Button
              as="a"
              variant="link"
              size="sm"
              href={batchHref(batch.id, {
                tab: 'review',
                view: 'lots',
                lotId: job.subject_id ?? undefined,
              })}
            >
              Open this lot in Review
            </Button>
          )}
        </FocusTarget>
      ))}
    </>
  )

  return (
    <Workspace ref={workspace}>
      {archived && (
        <div role="status">
          <Banner tone="plain">
            {batch.archived
              ? 'Processing is read-only while this batch is archived. Resume it in the batch header to make changes.'
              : 'Processing is read-only: this batch was archived elsewhere. The batch header offers Resume once this page catches up, which waits for any unsaved draft.'}
          </Banner>
        </div>
      )}
      {unconfigured && (
        <div role="status">
          <Banner tone="warn">
            Processing setup required. The operator must configure a persistent private runner
            channel before work can start.
          </Banner>
        </div>
      )}
      {savedUnread && savedUnreadShown && (
        <div role="status">
          <Banner tone="warn">
            Saved. Showing the last status from{' '}
            <EventTime at={new Date(savedUnread.shownAt).toISOString()} clockToday /> until it can
            be read again.
          </Banner>
        </div>
      )}
      {offline && !savedUnreadShown && (
        <div role="alert">
          <Banner tone="bad">
            Processing status unavailable. The last snapshot is shown; commands are disabled.
          </Banner>
        </div>
      )}
      {/* TODO(#1297): these banners are hidden behind an open drawer. */}
      {!refusedInDrawer && refusalAlert}
      {/* The session page reads its own history, so it shows even before Processing is read. */}
      {sessionPage}
      {!sessionPage && (
        <>
          <ReadState
            phase={fresh.phase}
            hasData={snapshot !== undefined}
            skeleton={<ProcessingSkeleton view={view} />}
          >
            {snapshot && source && (
              <>
                {view !== 'overview' && view !== 'match' && <Panel>{queue}</Panel>}
                {pinnedForm ? (
                  <>
                    <QuestionAnswer
                      key={`${pinnedForm.question.id}:${pinnedForm.captureRevision}`}
                      batchId={batch.id}
                      lot={answeredContext.liveLotLabel(pinnedForm.question.subject_id)}
                      question={pinnedForm.question}
                      captureRevision={pinnedForm.captureRevision}
                      currentQuestion={currentQuestion}
                      currentCaptureRevision={snapshot.capture_revision}
                      answeredHere={confirmedAnswer(pinnedForm.question.id) !== undefined}
                      disabled={
                        runnerDisabled ||
                        drafts.isDirty('instructions') ||
                        drafts.isDirty('correction') ||
                        otherAnswerDirty('answer')
                      }
                      blockedReason={
                        otherAnswerDirty('answer')
                          ? 'Save or discard the other answer first; saving it reloads Processing.'
                          : undefined
                      }
                      readOnly={archived || saving === 'instructions'}
                      captureHref={batchHref(batch.id, { tab: 'capture' })}
                      answer={answer}
                      onDirtyChange={drafts.forSource('answer')}
                    />
                    {drafts.isDirty('instructions') && (
                      <Small>
                        Save or discard the batch instructions first; saving the answer reloads
                        Processing.
                      </Small>
                    )}
                    {drafts.isDirty('correction') && (
                      <Small>
                        Save or discard the correction first; saving the answer reloads Processing.
                      </Small>
                    )}
                  </>
                ) : namedQuestion && !namedOnPage && questionOutcome(namedQuestion) ? (
                  // Answered or closed: its card, never a form.
                  questionOutcome(namedQuestion)
                ) : (
                  // While this visit's read lands the question waits quietly; it pins once verified.
                  questionId &&
                  !namedQuestion &&
                  (offline || !waitingForRead) && (
                    <Banner tone="warn">
                      {offline
                        ? 'The selected question cannot be opened until current state is available.'
                        : 'The pinned question is unavailable. Choose a current question explicitly.'}
                    </Banner>
                  )
                )}
                {view === 'match' && (
                  <ProcessingMatch
                    batch={batch}
                    client={client}
                    questionId={routeQuestionId}
                    retiredLotIds={retired}
                    processing={{
                      archived,
                      unavailableReason: revisionlessReason,
                      settledNow: fresh.settledAfterHintNow,
                      captureRevision: snapshot?.capture_revision,
                    }}
                    shownBatch={shownBatch}
                    captureFailed={captureFailed}
                    displayOnly={displayOnly}
                    dirty={drafts.isDirty('match')}
                    onDirtyChange={drafts.forSource('match')}
                    onSaved={onSaved}
                  />
                )}
                {view === 'overview' && (
                  <ProcessingOverview
                    batchId={batch.id}
                    source={source}
                    matchQuestions={attention?.processing.match?.questions ?? 0}
                    onOpenSession={openSession}
                    sessionList={sessionList}
                    sessionsStanding={agents ? batchSessions.standing : 'current'}
                    sessionRecovery={sessionRecovery}
                    sessionStatusStale={sessionStatusStale}
                    instructions={
                      <InstructionField
                        text={instructions ? instructions.text : ''}
                        revision={batch.revision}
                        instruct={fenced || !instructions?.instruct ? undefined : saveInstructions}
                        delivery={instructions?.delivery}
                        deliver={
                          fenced || !instructions?.deliver
                            ? undefined
                            : () => void instructions.deliver!()
                        }
                        locked={saving === 'answer'}
                        unavailable={instructions?.unavailable}
                        readOnlyReason={
                          archived ? 'Resume the batch to change its instructions.' : undefined
                        }
                        saveBlockedReason={
                          answerDirty
                            ? 'Save or discard the answer first; saving reloads Processing.'
                            : drafts.isDirty('correction')
                              ? 'Save or discard the correction first; saving reloads Processing.'
                              : drafts.isDirty('images')
                                ? 'Confirm or reset the image choices first; saving reloads Processing.'
                                : undefined
                        }
                        onDirtyChange={drafts.forSource('instructions')}
                      />
                    }
                    activity={activity}
                    queue={queue}
                    attention={attention}
                    attentionStanding={attentionStanding}
                    lots={lotRows}
                    startedAt={started}
                    lotsFormed={lotsFormed(shownBatch.lots)}
                    sessionLimit={sessionLimit}
                    limitStanding={settingsStanding}
                    pause={pause}
                    paused={snapshot.paused === true}
                    standing={standing}
                    // A restored or failed read, or one from before the last live hint, draws still bars.
                    still={displayOnly || !fresh.settledAfterHint}
                  />
                )}
                {view !== 'overview' && view !== 'match' && (
                  <StepPage
                    batchId={batch.id}
                    step={view}
                    source={source}
                    summary={stepSummary(
                      view,
                      lotRows,
                      snapshot.jobs.filter((job) => onStep(job.stage, 'examine')),
                      { paused: snapshot.paused === true },
                    )}
                    standing={standing}
                    focus={
                      focusRow && focusStep
                        ? {
                            label: focusRow.label,
                            state: focusStep.state,
                            hasOutput: focusStep.hasOutput,
                          }
                        : undefined
                    }
                    onOpenSession={openSession}
                    sessionList={sessionList}
                    sessionsStanding={agents ? batchSessions.standing : 'current'}
                    sessionRecovery={sessionRecovery}
                    sessionStatusStale={sessionStatusStale}
                    help={STEP_HELP[view]}
                    modelWarning={modelWarning}
                    answered={answeredGroup(jobs)}
                  >
                    {view === 'images' || jobs.length > 0 ? (
                      <>
                        {view === 'images' && (
                          <ProcessingImages
                            batchId={batch.id}
                            client={media}
                            processing={client}
                            sessions={{
                              takes: (to) =>
                                !archived &&
                                sameRecipient(
                                  to,
                                  recipientOf(snapshot?.jobs.find((job) => job.id === to.jobId)),
                                ),
                              readyNow: messagesReadyNow,
                              reason: revisionlessReason,
                            }}
                            lotLabel={(id) => (activeLotIds.has(id) ? subjects.get(id) : undefined)}
                            closedReason={imagesClosedReason}
                            onDirtyChange={drafts.forSource('images')}
                          />
                        )}
                        {view === 'examine' && (
                          <ExamineView
                            batch={batch}
                            behind={shownBatch !== batch}
                            lead={jobs.find(
                              (job) => job.stage === 'examine' && job.subject_id === null,
                            )}
                            media={liveRead(mediaSnapshot) ? mediaSnapshot.data : undefined}
                            // A question on a shared Part questions every lot that uses it, as in Review.
                            questionedLots={questionedLotIds(snapshot, batch, fieldQuestions)}
                            edit={fenced ? undefined : edit}
                            locked={answerDirty || drafts.isDirty('instructions')}
                            sharper={sharper}
                            records={lotRecords.data?.records}
                            questions={fieldQuestions}
                            onDirtyChange={drafts.forSource('correction')}
                          />
                        )}
                        {jobCards}
                      </>
                    ) : undefined}
                  </StepPage>
                )}
                {sessionJob && client.history && client.chat && (
                  <Dialog
                    placement="side"
                    notice={refusedInDrawer && refusalAlert}
                    // A drawer restored after a remount had no opener; its session row takes focus back.
                    returnFocus={() =>
                      document.querySelector<HTMLElement>(`[data-session-job="${sessionJob.id}"]`)
                    }
                    title={
                      <AiMark>
                        {STEP_LABEL[processingStepFor(sessionJob.stage)] ?? 'Processing'} ·{' '}
                        <SessionDrawerSubject
                          batchId={batch.id}
                          job={sessionJob}
                          read={client.history}
                          subjectLabel={subjectLabel}
                          attemptId={drawerAttempt}
                        />
                      </AiMark>
                    }
                    onClose={() => {
                      if (drawerHasUnsaved) {
                        setCloseBlocked(true)
                      } else {
                        closeDrawer()
                      }
                    }}
                  >
                    <SessionDrawerTop
                      batchId={batch.id}
                      job={sessionJob}
                      read={client.history}
                      subjectLabel={subjectLabel}
                      paused={snapshot?.paused === true}
                      currentJob={waitingForRead ? undefined : drawerJob}
                      standing={standing}
                      attemptId={drawerAttempt}
                    />
                    {closeBlocked && (
                      <div role="alert">
                        <Banner
                          tone="warn"
                          action={
                            <Button size="sm" variant="ghost" onClick={closeDrawer}>
                              {unsavedInDrawer && hasChatDraft
                                ? 'Discard answer and message and close'
                                : unsavedInDrawer
                                  ? 'Discard answer and close'
                                  : 'Discard message and close'}
                            </Button>
                          }
                        >
                          {unsavedInDrawer && hasChatDraft
                            ? 'Save or discard your answer and unsaved message before closing this session.'
                            : unsavedInDrawer
                              ? 'Save or discard your answer before closing this session.'
                              : 'Send or discard your unsaved message before closing this session.'}
                        </Banner>
                      </div>
                    )}
                    {openInDrawer
                      .filter((question) => !answersInDrawer || question.id === questionId)
                      .map(questionLink)}
                    {answersInDrawer && (
                      <DrawerAnswers
                        batchId={batch.id}
                        lotLabel={answeredContext.liveLotLabel}
                        nameLots={drawerLots > 1}
                        questions={openInDrawer.filter((question) => question.id !== questionId)}
                        lookup={(id) => allQuestions.find((question) => question.id === id)}
                        captureRevision={snapshot.capture_revision}
                        fresh={!waitingForRead}
                        disabled={
                          runnerDisabled ||
                          drafts.isDirty('instructions') ||
                          drafts.isDirty('correction')
                        }
                        readOnly={archived || saving === 'instructions'}
                        saving={saving === 'answer'}
                        isDirty={(id) => !confirmedAnswer(id) && drafts.isDirty(`answer:${id}`)}
                        otherAnswerDirty={(id) => otherAnswerDirty(`answer:${id}`)}
                        answer={(id, input, key) => answer(id, input, key, { fromDrawer: true })}
                        focusNext={restored?.focusNext ?? false}
                        readFailed={offline}
                        reportFor={(id) => drafts.forSource(`answer:${id}`)}
                        fallback={questionLink}
                      />
                    )}
                    {answersInDrawer && drawerSession(sessionJob).flatMap(closedQuestions)}
                    {answersInDrawer && answeredGroup(drawerSession(sessionJob))}
                    <SessionPanel
                      batchId={batch.id}
                      job={sessionJob}
                      client={{
                        history: client.history,
                        chat: client.chat,
                        failure: client.failure,
                        rawOutput: client.rawOutput,
                        rawOutputTurn: client.rawOutputTurn,
                      }}
                      currentJob={waitingForRead ? undefined : drawerJob}
                      standing={standing}
                      attemptId={drawerAttempt}
                      composer={{
                        ...composerGate(sessionJob),
                        boxDraft: drawerBox,
                        startFresh: () => restart(sessionJob, { fromDrawer: true }),
                      }}
                    />
                  </Dialog>
                )}
              </>
            )}
          </ReadState>
          {view === 'overview' &&
            !snapshot &&
            client.batchActivity &&
            (activityRead.data !== undefined || activityFailed) && (
              <Panel aria-label="Recent activity">
                <h3>Recent activity</h3>
                {activity}
              </Panel>
            )}
        </>
      )}
    </Workspace>
  )
}

/** Drops the URL's `?session=` link, or only that session's when one is named. */
function clearSessionLink(jobId?: string) {
  const [hash, query] = location.hash.split('?')
  const linked = query ? new URLSearchParams(query).get('session') : null
  if (linked !== null && (jobId === undefined || linked === jobId)) {
    location.replace(hash)
  }
}

/** Whether the refused command was sent from the drawer showing this session. */
function refusedFrom(refusal: CommandRefusal | null, jobId: string, attemptId: string | null) {
  if (!refusal?.drawer || refusal.drawer.jobId !== jobId) {
    return false
  }
  // A lot still waiting for its first session had no attempt to name.
  return refusal.drawer.attemptId === null || refusal.drawer.attemptId === attemptId
}

/** What stays said once the drawer leaves a session: all but the refusal that drawer showed. */
function refusalAfterLeaving(refusal: CommandRefusal | null, jobId: string | null) {
  return refusal?.drawer && refusal.drawer.jobId === jobId ? null : refusal
}

const NO_RETIRED_LOTS: ReadonlySet<string> = new Set()

/**
 * The element an answer's focus target names on the page: the next question's row or form, else
 * the Answered heading, as when the next question isn't on the page.
 */
function focusTarget(page: HTMLElement | null, target: AnswerFocusTarget) {
  let next: HTMLElement | null | undefined = null
  if (target.kind === 'question') {
    next = page?.querySelector<HTMLElement>(
      `[data-question-row="${target.questionId}"], [data-question-form="${target.questionId}"] :is(input, textarea)`,
    )
  } else if (target.kind === 'page_form') {
    next = page?.querySelector<HTMLElement>(
      `[data-question-form]:not([data-question-form="${target.after}"]) :is(input, textarea)`,
    )
  }

  return next ?? page?.querySelector<HTMLElement>('[data-answered-heading]')
}

/** Session states whose card offers Start fresh: failed, stopped or unable to resume. */
const RECOVERABLE: ReadonlySet<string> = new Set([
  'cancelled',
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** Processing without an agents client reads no session list. */
const NO_SESSIONS: SessionListRead = () => Promise.reject(new Error('agent_sessions_unavailable'))

/** A command that wasn't confirmed, or was refused, and whose following read failed too. */
function unreadAfterFailureMessage(
  refusedAnswer: ConfirmedAnswerRefusal | null,
  refusedWhy: string | undefined,
) {
  if (refusedAnswer?.kind === 'stale') {
    // The form holds the send: this answer can't be sent again, even after a refresh.
    return 'The answer wasn\u2019t accepted, and current status is unavailable. Your answer is kept.'
  }
  if (refusedAnswer?.kind === 'retry' && refusedAnswer.beforeLookup) {
    // Only the form knows whether an earlier send of this answer got no reply.
    return 'Current status is unavailable. The answer form says what happened to your answer, which is kept.'
  }
  if (refusedAnswer) {
    // A refusal is confirmed: nothing was saved, and the form already keeps the draft.
    return 'The answer wasn\u2019t accepted, and current status is unavailable. Refresh before sending it again.'
  }
  if (refusedWhy) {
    // Also confirmed, so the reason still holds.
    return `${refusedWhy} Current status is unavailable; refresh before trying again.`
  }
  return 'Command not confirmed and current status is unavailable. Your input and original delivery identity are kept.'
}

const NOT_CONFIRMED =
  'Command not confirmed. Inspect retained status before deciding whether to submit another command.'

const Workspace = styled(PageStack).attrs({ as: 'section' })``

/** A job card the address focuses: its lot's output, highlighted. */
const FocusTarget = styled.div`
  display: grid;
  gap: ${space[3]};
  border-radius: ${radius.card};
  &[data-highlighted] {
    box-shadow: 0 0 0 ${ring.width} ${color.accent};
  }
`

const QueueActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`

const Selection = styled.fieldset`
  border: 0;
  margin: ${space[8]} 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]} ${space[10]};
  label {
    display: flex;
    gap: ${space[4]};
    align-items: center;
    min-height: ${size.touch};
  }
`
