import { useEffect, useState, type ReactNode } from 'react'
import { Banner, Paragraph, Heading, VisuallyHidden, Button, ReadState } from '#/components/ui'
import { useQueryClient } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { confirmedAnswerRefusal } from '#/processing/question-summary'
import { useFieldQuestions } from '#/processing/useFieldQuestions'
import { answerReadIn } from '#/changes/answer-due'
import { useFreshRead } from '#/queries/useFreshRead'
import { useRestoredSnapshot, useSnapshotWriter } from '#/queries/useSnapshot'
import type {
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualIssueDto,
  ManualRunDto,
  OperatorReviewDto,
} from '@invimport/contracts'
import type { ProcessingAnswerDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import {
  MAX_SELECTED_LOTS,
  type ListRead,
  type ManualClient,
  type ManualStage,
  type RunAction,
  type RunRecoverySelection,
} from '#/manual/types'
import { classifyFailure, failureMessage, refusedForAccess } from '#/operator/command-failure'
import { useDirtySources } from '#/operator/useDirtySources'
import { ApprovalCheck } from './ApprovalCheck'
import { PreparationIssues } from './PreparationIssues'
import { ReviewWorkspace } from './ReviewWorkspace'
import { ReviewSkeleton } from './ReviewSkeleton'
import { ChangesSkeleton } from '#/components/changes/ChangesSkeleton'
import { releasedLots } from '#/operator/review-model'
import { ReadyToAdd } from '#/components/changes/ReadyToAdd'
import { Added } from '#/components/changes/Added'
import { useTargetNavigation } from '#/header/useTargetNavigation'
import { useApprovalTarget } from '#/header/approval-target'
import {
  CommandWaitContext,
  useApiClients,
  useConfirmation,
  useReportRefreshing,
  useServerScope,
  useRetainedPollInterval,
  useBatchCommands,
  useTrackCommand,
} from '#/context'
import { isNewer } from '#/capture/batch-standing'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { freshReads, readReplacingCancels } from '#/queries/fresh-reads'
import { useMountSignal } from '#/lifecycle/useMountSignal'

interface Props {
  batch: CaptureSnapshotDto
  client: ManualClient
  stage: Exclude<ManualStage, 'capture'>
  runId?: string
  preparationId?: string
  /** The preparation last shown in this batch, which bare Ready to add returns to. */
  rememberedPreparationId?: string | null
  navigate: (stage: ManualStage, resourceId?: string, options?: { replace?: boolean }) => void
  /** Present only when its revision matches `batch`; stale projections are not shown. */
  operatorReview?: OperatorReviewDto
  /** The operator review for this revision is still being read: a wait, not an unavailable review. */
  operatorReviewPending?: boolean
  /** The batch moved on and the page keeps what it shows; false while it is catching up. */
  changeHeldBack?: boolean
  onDirtyChange?: DirtyReport
  /** Drawn from restored snapshots before Capture's read lands; nothing can be changed. */
  displayOnly?: boolean
}

/** What a recovery asks for, in the command's own fields. */
function recoveryOf(selection?: RunRecoverySelection) {
  switch (selection?.kind) {
    case 'answer':
      return { effect_key: selection.key, answer: selection.answer }
    case 'effect':
      return { effect_keys: selection.keys }
    case 'assessment':
      return { assessment_keys: selection.keys }
    case 'attachment':
      return { attachment_keys: selection.keys }
    case 'stock':
    case undefined:
      return { operation_keys: selection?.keys ?? [] }
  }
}

function commandMessage(error: unknown) {
  // Refused before anything was recorded, here or by the server.
  if (refusedForAccess(error)) {
    return failureMessage(classifyFailure(error))
  }
  if (error instanceof IntakeRequestError) {
    const messages: Record<string, string> = {
      stale_preparation:
        'Selected facts or review changed. Return to Review and prepare the current effects.',
      revision_conflict:
        'Saved state changed. Inspect the current snapshot before submitting another command.',
      source_history_unsettled:
        'An earlier original run blocks this source. Inspect its retained results.',
      original_contribution_already_approved:
        'This contribution already has an approval. Use its original run; never create replacement stock.',
      create_not_recoverable: 'This operation cannot safely resume. Inspect the original outcome.',
      effect_answer_not_offered:
        'This step can’t take that answer now, so nothing was recorded. Look at what it says now, then answer again.',
      matching_stock_changed:
        'The stock shown for this answer has changed, so nothing was recorded. Look at the items shown now, then answer again.',
      record_already_attributed:
        'That record is already the result of another step, so it can’t be this one’s. Nothing was recorded.',
      prior_part_unconfirmed:
        'A new Part from an earlier round can’t be used for these lots as it stands. Changes › Added shows what happened to it; to go on, choose another Part for its lots in Review › Lots.',
      prior_part_spec_changed:
        'An earlier round used a new Part these lots need, and that Part has been edited since. Changes › Added shows what was sent for it; to go on, change it back in Review › Records, or choose another Part for its lots in Review › Lots.',
      claim_name_changed:
        'You said an earlier round made nothing for a new Part or record these lots need, and it has been renamed or moved since. If that answer was wrong, InvenTree would have both. Change it back, or choose another for these lots: a Part in Review › Records, a location or supplier in Capture › Batch settings. If it is any other record, prepare the lots again to see which draft to change.',
      prior_record_unconfirmed:
        'A new record from an earlier round can’t be used for these lots as it stands. Changes › Added shows what happened to it. If it is a location or supplier, choose or draft another in Capture › Batch settings. If it is any other record, prepare the lots again to see which draft to change.',
      prior_record_spec_changed:
        'An earlier round used the draft of a new record these lots need, and that draft has been edited since. Changes › Added shows what it was sent as. If it is a location or supplier, change the draft back or choose another in Capture › Batch settings. If it is any other record, prepare the lots again to see which draft to change.',
      record_files_not_offered:
        'This round’s provenance files aren’t waiting for Try again now, so nothing was asked for. The round says how they are.',
      run_writes_unavailable:
        'This server isn’t set up to start or recover runs, or attach their files, while you sign in with InvenTree. It needs a deployment ID.',
    }
    if (messages[error.code]) {
      return messages[error.code]
    }
    if (classifyFailure(error).kind !== 'uncertain') {
      return 'The command was not accepted. Inspect current review or original-run results.'
    }
  }
  return 'The command outcome is not confirmed. Refresh retained results before deciding what to do next.'
}

export function ManualWorkspace({
  batch,
  client,
  stage,
  runId,
  preparationId,
  rememberedPreparationId,
  navigate,
  operatorReview,
  operatorReviewPending = false,
  changeHeldBack = true,
  onDirtyChange,
  displayOnly = false,
}: Props) {
  const { reload } = useBatchCommands()
  const { media, processing } = useApiClients()
  const pollInterval = useRetainedPollInterval()
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const mediaFresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'media', batch.id),
    queryFn: () => media!.snapshot(batch.id),
    // Added names the files each round sent by it.
    enabled: stage !== 'approve' && media !== undefined,
    refetchInterval: stage === 'review' && pollInterval,
  })
  const mediaQuery = mediaFresh.query
  const restoredProcessing = useRestoredSnapshot('processing', batch.id)
  // Cached data is history: acceptance needs this mount's own read, settled at this revision.
  const processingFresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batch.id),
    queryFn: () => processing!.read(batch.id),
    enabled: stage === 'review' && processing !== undefined,
    refetchInterval: pollInterval,
    restored: restoredProcessing,
    current: (read) => read.capture_revision === batch.revision,
  })
  const fieldQuestions = useFieldQuestions(processing, batch.id, stage === 'review')
  const restoredWorkspace = useRestoredSnapshot('review-workspace', batch.id)
  const workspaceKey = serverQueryKey(scope, 'manual', batch.id)
  const mountSignal = useMountSignal()
  const track = useTrackCommand()
  const workspaceFresh = useFreshRead({
    queryKey: workspaceKey,
    queryFn: () => client.workspace(batch.id),
    refetchInterval: (read) => pollInterval || answerReadIn(read?.runs ?? [], Date.now()),
    // The stored projection keeps Review's lots only; Changes waits for its own read.
    restored: stage === 'review' ? restoredWorkspace : undefined,
  })
  // Acceptance waits on Processing's read too, so its refresh shows progress like the page's own.
  useReportRefreshing(processingFresh.phase === 'refreshing')
  const workspaceQuery = workspaceFresh.query
  useSnapshotWriter(
    'review-workspace',
    batch.id,
    workspaceFresh.verified ? workspaceQuery.data : undefined,
    workspaceFresh.verifiedRead,
  )
  const workspace = workspaceFresh.data
  const connectionLost = workspaceFresh.phase === 'failed'
  // Only a read this mount saw start can enable commands; cached and restored data never do.
  const waitingForFirstRead = displayOnly || !workspaceFresh.verified
  const drafts = useDirtySources(onDirtyChange)
  const targetUrl = useTargetNavigation()
  const writesTo = useApprovalTarget()
  const [selected, setSelected] = useState<string[]>([])
  const [lastPreview, setLastPreview] = useState<ManualPreviewDto | null>(null)
  const [busy, setBusy] = useState('')
  // The last command's place in the order reads start in: only a later read shows what it made.
  const [commandOrder, setCommandOrder] = useState(0)
  const confirm = useConfirmation()
  const [error, setError] = useState('')
  const [issueGroups, setIssueGroups] = useState<{ batchId: string; pageId: string } | null>(null)
  /** What stopped the last preparation, until the next command. */
  const [blocked, setBlocked] = useState<{ batchId: string; issues: ManualIssueDto[] } | null>(null)

  /** Reads the workspace again, waiting through a live update's cancel for its replacement. */
  function refresh() {
    return readReplacingCancels({
      client: queryClient,
      queryKey: workspaceKey,
      read: async () => {
        const result = await workspaceQuery.refetch({ throwOnError: true })
        if (!result.data) {
          throw new Error('manual_snapshot_missing')
        }
        return result.data
      },
      signal: mountSignal(),
    })
  }

  // A retained approval or a removed lot leaves the selection; history keeps it.
  const selectable = (id: string) =>
    !workspace ||
    workspace.lots.some(
      (lot) =>
        lot.lot_id === id &&
        !lot.issues.some((problem) => problem.code === 'original_contribution_already_approved'),
    )

  const validSelected = selected.filter(selectable)

  // The preparation a URL names is remembered, so it still shows after it leaves the workspace.
  const matchingPreview =
    workspace && stage === 'approve' && preparationId
      ? workspace.preparations.find((value) => value.id === preparationId)
      : undefined
  if (matchingPreview && matchingPreview !== lastPreview) {
    setLastPreview(matchingPreview)
  }

  // A bare Ready to add route is replaced once this mount's read shows what to open.
  useEffect(() => {
    if (!workspace || stage !== 'approve' || preparationId) {
      return
    }
    // Bare Ready to add opens the remembered preparation, or the newest once that is gone,
    // judged by this mount's own successful read rather than a cached one.
    if (waitingForFirstRead || connectionLost) {
      return
    }
    const shown =
      workspace.preparations.find((value) => value.id === rememberedPreparationId) ??
      workspace.preparations[0]
    if (shown) {
      setLastPreview(shown)
      navigate('approve', shown.id, { replace: true })
    }
  }, [
    workspace,
    waitingForFirstRead,
    connectionLost,
    stage,
    preparationId,
    rememberedPreparationId,
    navigate,
  ])
  const displayedPreview = preparationId
    ? (workspace?.preparations.find((value) => value.id === preparationId) ??
      (lastPreview?.id === preparationId ? lastPreview : null))
    : null

  function choosePreparation(value: ManualPreviewDto) {
    setLastPreview(value)
    navigate('approve', value.id)
  }

  const changedElsewhere =
    changeHeldBack && !displayOnly && isNewer(workspace?.revision, batch.revision)
  const stale = workspace ? workspace.revision !== batch.revision : true

  /** Tracked until the list is read, so the page isn't remounted before it shows what was made. */
  function perform(label: string, work: () => Promise<void>) {
    return track(() => performTracked(label, work))
  }

  async function performTracked(label: string, work: () => Promise<void>) {
    setIssueGroups(null)
    setBlocked(null)
    setBusy(label)
    setError('')
    try {
      await work()
    } catch (error) {
      setError(commandMessage(error))
      if (refusedForAccess(error)) {
        // A read would wait for access, and nothing changed for one to show.
        setBusy('')
        return
      }
    }

    setCommandOrder(freshReads(queryClient).nextOrder())
    void queryClient.invalidateQueries({
      queryKey: serverQueryKey(scope, 'operator-review', batch.id),
    })
    try {
      await refresh()
    } catch {
      // A failed status read must not relabel a confirmed command as an unknown command.
      // The query retains its last snapshot and reports the unavailable read separately.
    } finally {
      setBusy('')
    }
  }

  function toggle(id: string) {
    setSelected((previous) => {
      if (previous.includes(id)) {
        return previous.filter((value) => value !== id)
      }
      if (previous.filter(selectable).length >= MAX_SELECTED_LOTS) {
        return previous
      }

      return [...previous, id]
    })
  }

  /** The gate checked again when a command is sent, so a render made before a newer read can't send. */
  function commandsReadyNow() {
    return !displayOnly && workspaceFresh.commandsReadyNow()
  }

  function reviewLots(ids: string[]) {
    if (!commandsReadyNow()) {
      return
    }
    void perform('Retaining exact review…', async () => {
      await client.review(
        batch.id,
        { expected_batch_revision: batch.revision, selected_lot_ids: ids },
        crypto.randomUUID(),
      )
      // No command un-reviews a lot, so the confirmation offers no Undo.
      confirm(`Marked ${ids.length} lot${ids.length === 1 ? '' : 's'} reviewed`)
    })
  }

  /** Answers a lot's open question; Processing and the review are read again once accepted. */
  async function answerQuestion(questionId: string, input: ProcessingAnswerDto, key: string) {
    // The question may come from a cached or restored read; answering needs this visit's own.
    if (!processingFresh.commandsReadyNow()) {
      throw new Error('processing_fresh_read_required')
    }
    try {
      await track(() => processing!.answer(batch.id, questionId, input, key))
    } catch (failure) {
      if (confirmedAnswerRefusal(failure)?.kind === 'stale') {
        // The form says why from this read.
        void queryClient.invalidateQueries({
          queryKey: serverQueryKey(scope, 'processing', batch.id),
        })
      }
      throw failure
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', batch.id) }),
      queryClient.invalidateQueries({
        queryKey: serverQueryKey(scope, 'operator-review', batch.id),
      }),
      // The answer changes the lot in Capture; adopt it rather than wait for an update push.
      reload(),
    ])
  }

  function review() {
    reviewLots(validSelected)
  }

  function prepare() {
    prepareLots(validSelected)
  }

  function prepareLots(lotIds: string[], finishesOrder?: boolean) {
    if (!commandsReadyNow()) {
      return
    }
    void perform('Reading the fixed target and preparing selected effects…', async () => {
      const result = await client.prepare(
        batch.id,
        {
          expected_batch_revision: batch.revision,
          selected_lot_ids: lotIds,
          ...(finishesOrder === undefined ? {} : { finishes_order: finishesOrder }),
        },
        crypto.randomUUID(),
      )
      if (result.status === 'blocked') {
        if (result.issue_groups) {
          // Too many to send at once: one line says how many, and the groups list them.
          setIssueGroups({ batchId: batch.id, pageId: result.issue_groups })
          setError(result.issues.map((value) => value.message).join(' '))
        } else {
          setBlocked({ batchId: batch.id, issues: result.issues })
        }
        return
      }
      setLastPreview(result.preparation)
      navigate('approve', result.preparation.id)
    })
  }

  function approve() {
    if (!commandsReadyNow()) {
      return
    }
    if (!displayedPreview) {
      return
    }
    const exact = displayedPreview
    void perform('Retaining exact approval…', async () => {
      const accepted = await client.approve(
        {
          preparation_id: exact.id,
          expected_plan_sha256: exact.plan_sha256,
          expected_review_fingerprint: exact.review_fingerprint,
          selected_lot_ids: exact.selected_lot_ids,
          expected_target_revision: exact.target_revision,
        },
        crypto.randomUUID(),
      )
      setLastPreview(null)
      navigate('results', accepted.run_id)
    })
  }

  /**
   * Stops a round's files. Each file attached moves the round's revision, so a refusal for that
   * alone is asked again once, of the round as it is by then.
   */
  async function stopFiles(run: ManualRunDto) {
    const stop = ({ run_id: id, revision }: ManualRunDto) =>
      client.stopRecordFiles(id, { expected_run_revision: revision }, crypto.randomUUID())

    try {
      await stop(run)
    } catch (error) {
      if (classifyFailure(error).kind !== 'conflict') {
        throw error
      }
      await stop(await client.run(run.run_id))
    }
  }

  function command(run: ManualRunDto, action: RunAction, selection?: RunRecoverySelection) {
    if (!commandsReadyNow()) {
      return
    }
    void perform('Retaining original-run command…', async () => {
      const input = { expected_run_revision: run.revision }
      if (action === 'recover') {
        await client.recover(
          run.run_id,
          { ...input, ...recoveryOf(selection) },
          crypto.randomUUID(),
        )
      } else if (action === 'stopRecordFiles') {
        await stopFiles(run)
      } else {
        await client[action](run.run_id, input, crypto.randomUUID())
      }
    })
  }

  const { lastRead } = workspaceFresh
  // A command opens what it made before the list is read again, so nothing is missing until then.
  const listLanded = !busy && lastRead !== undefined && lastRead > commandOrder
  const notLanded: ListRead = connectionLost ? 'failed' : 'waiting'
  const listRead = listLanded ? 'landed' : notLanded
  // A wait alone is said on each command; a command under way or a lost connection has its banner.
  const waitReason =
    waitingForFirstRead && !displayOnly && !busy && !connectionLost ? 'Updating…' : undefined
  const disabled = Boolean(busy) || connectionLost || waitingForFirstRead
  // Changes' commands give the wait as their reason, so it doesn't also disable them.
  const changesDisabled = disabled && waitReason === undefined
  let content: ReactNode
  if (!workspace) {
    content = null
  } else if (stage === 'review') {
    content = (
      <ReviewWorkspace
        batch={batch}
        workspace={workspace}
        operatorReview={operatorReview}
        operatorReviewPending={operatorReviewPending}
        media={mediaQuery.data}
        mediaUnavailable={mediaFresh.phase === 'failed'}
        mediaLoading={media !== undefined && mediaQuery.isPending}
        processing={processingFresh.data}
        fieldQuestions={fieldQuestions}
        displayOnly={displayOnly}
        waitReason={waitReason}
        selected={validSelected}
        setSelection={setSelected}
        maxSelected={MAX_SELECTED_LOTS}
        busy={disabled}
        stale={stale}
        toggle={toggle}
        review={review}
        reviewLots={reviewLots}
        answerQuestion={processing ? answerQuestion : undefined}
        answerWaitReason={
          processingFresh.commandsReady ? undefined : (processingFresh.reason ?? 'Updating…')
        }
        prepare={prepare}
        onDirtyChange={drafts.forSource('review')}
      />
    )
  } else if (stage === 'approve') {
    content = (
      <ReadyToAdd
        batch={batch}
        workspace={workspace}
        preview={displayedPreview}
        busy={changesDisabled}
        listRead={listRead}
        choose={choosePreparation}
        pinnedPreparationId={preparationId}
        prepareLots={prepareLots}
        approve={approve}
        readTree={client.tree}
        writesTo={writesTo}
        released={releasedLots(operatorReview)}
      />
    )
  } else {
    content = (
      <Added
        batch={batch}
        workspace={workspace}
        media={mediaQuery.data}
        focusedRunId={runId}
        busy={changesDisabled}
        listRead={listRead}
        command={command}
        targetUrl={targetUrl}
        writesTo={writesTo}
        released={releasedLots(operatorReview)}
      />
    )
  }
  return (
    <>
      {stage === 'review' ? (
        // Review's tabs already name the page; the heading stays for screen readers.
        <VisuallyHidden as="div">
          <Heading>Review selected lots</Heading>
        </VisuallyHidden>
      ) : (
        <Heading $onField>{stage === 'approve' ? 'Ready to add' : 'Added'}</Heading>
      )}
      {workspace?.preparations_truncated && (
        <Banner tone="warn">
          Changes lists only the most recent unapproved preparations. To approve an older one,
          prepare its lots again.
        </Banner>
      )}
      {busy && (
        <div role="status">
          <Banner tone="warn">{busy}</Banner>
        </div>
      )}
      {(connectionLost || error) && (
        <div role="alert">
          <Banner tone="bad">
            {connectionLost && (
              <Paragraph>
                Status unavailable. Showing the last retained snapshot; commands are disabled until
                the application can verify current state.
              </Paragraph>
            )}
            {error && <Paragraph>{error}</Paragraph>}
            <Button
              disabled={Boolean(busy)}
              onClick={() => {
                void refresh().catch(() => undefined)
              }}
            >
              Refresh retained state
            </Button>
          </Banner>
        </div>
      )}
      {blocked?.batchId === batch.id && (
        <ApprovalCheck batch={batch} issues={blocked.issues} refused />
      )}
      {issueGroups?.batchId === batch.id && client.issuePage && (
        <PreparationIssues
          key={issueGroups.pageId}
          pageId={issueGroups.pageId}
          batch={batch}
          read={client.issuePage}
        />
      )}
      {changedElsewhere && lastRead !== undefined && (
        <Banner tone="warn">
          Saved capture changed in another client. Your review display has not silently changed.
          <br />
          <Button
            disabled={Boolean(busy)}
            onClick={() => {
              void reload()
            }}
          >
            Load current saved choices
          </Button>
        </Banner>
      )}
      <ReadState
        phase={workspaceFresh.phase}
        hasData={workspace !== undefined}
        skeleton={stage === 'review' ? <ReviewSkeleton /> : <ChangesSkeleton />}
      >
        <CommandWaitContext.Provider value={waitReason}>{content}</CommandWaitContext.Provider>
      </ReadState>
    </>
  )
}
