import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Banner,
  SegmentedControl,
  Kbd,
  media,
  Panel,
  Paragraph,
  Small,
  Button,
  ShortcutsButton,
  DebugDetails,
  HelpButton,
  raisedOnField,
} from '#/components/ui'
import { subjectStatuses, type LotStatus } from '#/processing/source'
import styled from 'styled-components'
import { color, radius, space } from '#/theme/generated/tokens'
import type {
  CaptureSnapshotDto,
  ManualWorkspaceDto,
  MediaSnapshotDto,
  OperatorReviewDto,
  ProcessingAnswerDto,
  FieldQuestionDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import { ReviewQueue, visibleQueueLotIds } from './ReviewQueue'
import {
  canSelect,
  blockingIssues,
  openWarnings,
  openQuestionsByLot,
  questionedLotIds,
  parseReviewLocation,
  reviewHash,
  settleFromHash,
  retiredLotIds,
  type ReviewFilter,
  type ReviewLocation,
  type ReviewView,
} from '#/operator/review-model'
import { useDirtySources } from '#/operator/useDirtySources'
import { retainEvidenceQuery } from '#/operator/evidence-location'
import { useReviewKeyboard } from '#/operator/useReviewKeyboard'
import { ReviewFilters } from '#/components/operator/ReviewFilters'
import { LotEvidence } from '#/components/operator/LotEvidence'
import { DecisionPanel } from '#/components/operator/DecisionPanel'
import { TableWorkspace } from '#/components/operator/TableWorkspace'
import { UnassignedObservations } from '#/components/operator/UnassignedObservations'
import { ADD_LOT, ADD_PART, ReviewSubjectEditor } from './ReviewSubjectEditor'
import { useApiClients, useBatchCommands } from '#/context'
import { QUICK_QUANTITY_INPUT_ID } from '#/components/operator/QuickLotEdit'
import { useAcceptedOperatorReview } from '#/operator/useAcceptedOperatorReview'
import type { DirtyReport } from '#/navigation/unsaved-changes'

interface Props {
  batch: CaptureSnapshotDto
  workspace: ManualWorkspaceDto
  operatorReview?: OperatorReviewDto
  /** The operator review for this revision is still being read; commands wait quietly. */
  operatorReviewPending?: boolean
  /** Its latest read failed or can't be made. */
  operatorReviewFailed?: boolean
  media?: MediaSnapshotDto
  mediaUnavailable?: boolean
  mediaLoading?: boolean
  processing?: ProcessingSnapshotDto
  /** The Processing read's agent status lines were read after the last status hint. */
  agentLinesCurrent?: boolean
  fieldQuestions?: readonly FieldQuestionDto[]
  /** Drawn from restored snapshots before Capture's read lands; commands are already disabled. */
  displayOnly?: boolean
  /** Why commands wait for a read still landing; they then stay focusable and say so quietly. */
  waitReason?: string
  selected: string[]
  maxSelected: number
  busy: boolean
  stale: boolean
  /** `stale` because the batch moved on, which was read, rather than because a read failed. */
  superseded: boolean
  toggle: (id: string) => void
  review: () => void
  reviewLots: (ids: string[]) => void
  /** Answers a lot's open question in place; absent without a Processing client. */
  answerQuestion?: (questionId: string, input: ProcessingAnswerDto, key: string) => Promise<void>
  /** Why answering a Processing question waits for this visit's own Processing read. */
  answerWaitReason?: string
  /** Replaces the shared selection; the Table may select more than the Workspace cap. */
  setSelection: (ids: string[]) => void
  prepare: () => void
  onDirtyChange?: DirtyReport
}

const EDIT_PARAM = 'edit'

function editParam(hash: string) {
  return new URLSearchParams(hash.split('?')[1] ?? '').get(EDIT_PARAM)
}

/** Adds or removes the open subject editor from a Review hash, keeping other parameters. */
export function withEditParam(hash: string, subjectId: string | null) {
  const [path, query = ''] = hash.split('?')
  const params = new URLSearchParams(query)
  if (subjectId) {
    params.set(EDIT_PARAM, subjectId)
  } else {
    params.delete(EDIT_PARAM)
  }
  const next = params.toString()
  return `${path}${next ? `?${next}` : ''}`
}

function initialEditor(batch: CaptureSnapshotDto) {
  const value = editParam(location.hash)
  const lots = batch.lots.filter((lot) => !lot.retired)
  const known = [...lots, ...batch.parts].some((subject) => subject.id === value)
  return value && (known || value === ADD_LOT || value === ADD_PART) ? value : null
}

function initialLocation(batch: CaptureSnapshotDto): ReviewLocation {
  const parsed = parseReviewLocation(location.hash)
  const known = batch.lots.some((lot) => lot.id === parsed.lotId)
  return { ...parsed, lotId: known ? parsed.lotId : null }
}

/** Why the selected scope cannot be marked reviewed yet, if anything. */
function selectionProblem(
  selected: string[],
  workspace: ManualWorkspaceDto,
  operatorReview: OperatorReviewDto | undefined,
  maxSelected: number,
) {
  if (!selected.length) {
    return null
  }
  if (selected.length > maxSelected) {
    return `Select at most ${maxSelected} lots to review or prepare together.`
  }
  if (operatorReview) {
    const lots = operatorReview.lots.filter((lot) => selected.includes(lot.lot_id))
    if (lots.length !== selected.length) {
      return 'A selected lot was split or merged; reselect from the current lots.'
    }
    if (lots.some((lot) => blockingIssues(lot).length)) {
      return 'Fix blocking problems in the selected lots first.'
    }
    if (lots.some((lot) => openWarnings(lot).length)) {
      return 'Fix or dismiss warnings in the selected lots first.'
    }
    return null
  }
  const statuses = workspace.lots.filter((value) => selected.includes(value.lot_id))
  return statuses.some((value) => value.issues.length > 0)
    ? 'Fix blocking problems in the selected lots first.'
    : null
}

function scopeReviewed(
  selected: string[],
  workspace: ManualWorkspaceDto,
  operatorReview?: OperatorReviewDto,
) {
  if (!selected.length) {
    return false
  }
  if (operatorReview) {
    const lots = operatorReview.lots.filter((lot) => selected.includes(lot.lot_id))
    return lots.length === selected.length && lots.every((lot) => lot.review_state === 'reviewed')
  }
  const statuses = workspace.lots.filter((value) => selected.includes(value.lot_id))
  return statuses.length === selected.length && statuses.every((value) => value.reviewed)
}

/** Review remounts after each save; history state keeps a return to the list across them. */
const LIST_CHOSEN = 'reviewListChosen'

function listChosen() {
  return (history.state as Record<string, unknown> | null)?.[LIST_CHOSEN] === true
}

/** Rewrites the URL, keeping the list choice unless it is being set or cleared. */
function writeHash(hash: string, chosen = listChosen()) {
  history.replaceState(chosen ? { [LIST_CHOSEN]: true } : null, '', hash)
}

export function ReviewWorkspace({
  batch,
  workspace,
  operatorReview: observedOperatorReview,
  operatorReviewPending = false,
  operatorReviewFailed = false,
  media,
  mediaUnavailable,
  mediaLoading,
  processing,
  agentLinesCurrent = true,
  fieldQuestions,
  displayOnly = false,
  waitReason,
  selected,
  maxSelected,
  busy,
  stale,
  superseded,
  toggle,
  review,
  reviewLots,
  answerQuestion,
  answerWaitReason,
  setSelection,
  prepare,
  onDirtyChange,
}: Props) {
  const { edit } = useBatchCommands()
  const { operator } = useApiClients()
  const currentOperatorReview =
    observedOperatorReview?.revision === batch.revision ? observedOperatorReview : undefined
  const operatorReview = useAcceptedOperatorReview(currentOperatorReview)
  // Restored data has no operator review read yet; that is a wait, not an unavailable review.
  const reviewUnavailable =
    !displayOnly && operator !== undefined && currentOperatorReview === undefined
  // While its read is still landing the review is fenced quietly, with no banner.
  const reviewWaiting = reviewUnavailable && operatorReviewPending
  const scopeWaitReason = waitReason ?? (reviewWaiting && !busy ? 'Updating…' : undefined)
  const drafts = useDirtySources(onDirtyChange)
  // What is typed can still be saved on a newer batch: the save checks what it replaces.
  const typedReadable = drafts.dirty && !operatorReviewFailed
  const typed = superseded && typedReadable
  const typedDisabled =
    busy ||
    (stale && !typed) ||
    (reviewUnavailable && !typedReadable) ||
    batch.archived ||
    drafts.hasOtherSources('workspace')
  const [navigationBlocked, setNavigationBlocked] = useState(false)
  const [route, setRoute] = useState(() => initialLocation(batch))
  // The lot whose quick editor E asked to open; any successful navigation drops the request.
  const [quickEditLotId, setQuickEditLotId] = useState<string | null>(null)
  const [editing, setEditing] = useState(() => initialEditor(batch))
  // What the link that opened this lot asked to settle, until it has been shown.
  const [settle, setSettle] = useState(() => (displayOnly ? null : settleFromHash(location.hash)))
  const evidenceRef = useRef<HTMLElement>(null)
  const queueRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef(route.lotId)
  const retired = retiredLotIds(operatorReview, batch)
  const activeLotIds = batch.lots.filter((lot) => !retired.has(lot.id)).map((lot) => lot.id)
  const openQuestions = openQuestionsByLot(processing, batch)
  const questioned = questionedLotIds(processing, batch, fieldQuestions)
  const agentLines = processing ? subjectStatuses(processing) : new Map<string, LotStatus>()
  const visibleIds = visibleQueueLotIds(batch, operatorReview, route.filter, questioned)
  const focused = route.lotId && activeLotIds.includes(route.lotId) ? route.lotId : null

  // Review opens on the first queued lot, so its evidence shows without a separate step.
  const autoShown = useRef(false)
  const skipEvidenceFocus = useRef(false)
  useEffect(() => {
    // Restored data shown before Capture lands never changes the URL; the live workspace does.
    if (
      displayOnly ||
      autoShown.current ||
      listChosen() ||
      route.view !== 'evidence' ||
      focused ||
      !visibleIds.length
    ) {
      return
    }
    autoShown.current = true
    // Opening the first lot for the operator is not their move, so focus stays where it is.
    skipEvidenceFocus.current = true
    navigate({ lotId: visibleIds[0] })
  })

  useEffect(() => {
    if (focused && skipEvidenceFocus.current) {
      skipEvidenceFocus.current = false
    } else if (focused) {
      // A link to what holds the lot focuses that line instead.
      if (!settle) {
        evidenceRef.current?.focus({ preventScroll: true })
      }
    } else if (previousFocus.current) {
      queueRef.current?.focus({ preventScroll: true })
    }
    previousFocus.current = focused
    // Only a move to another lot takes focus, not the end of what a link asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused])

  // A link to a lot, such as the approval check's, opens it here too. Review writes its own moves
  // with replaceState, which fires no hashchange. Unsaved work keeps the lot it belongs to.
  const { isDirty } = drafts
  useEffect(() => {
    function follow() {
      const next = parseReviewLocation(location.hash)
      if (isDirty() || !next.lotId || !batch.lots.some((lot) => lot.id === next.lotId)) {
        return
      }
      setNavigationBlocked(false)
      setQuickEditLotId(null)
      setRoute(next)
      setSettle(settleFromHash(location.hash))
    }

    addEventListener('hashchange', follow)
    return () => removeEventListener('hashchange', follow)
  }, [batch.lots, isDirty])

  /** The link is spent, so nothing takes focus again and the same link works a second time. */
  const settleShown = useCallback(() => {
    setSettle(null)
    const [path, query = ''] = location.hash.split('?')
    const params = new URLSearchParams(query)
    params.delete('settle')
    const rest = params.toString()
    writeHash(`${path}${rest ? `?${rest}` : ''}`)
  }, [])

  function navigate(next: Partial<ReviewLocation>): boolean {
    if (drafts.isDirty()) {
      setNavigationBlocked(true)
      return false
    }
    setNavigationBlocked(false)
    // A quick-edit request belongs to the lot and view being left; a blocked move keeps it.
    setQuickEditLotId(null)
    // Nor does what a link asked for follow the operator to another lot.
    setSettle(null)
    const value = { ...route, ...next }
    setRoute(value)
    const sameLot = value.lotId === route.lotId
    const hash = sameLot
      ? retainEvidenceQuery(reviewHash(batch.id, value), location.hash)
      : reviewHash(batch.id, value)
    writeHash(withEditParam(hash, editing))
    return true
  }

  function openEditor(subjectId: string) {
    if (drafts.isDirty()) {
      setNavigationBlocked(true)
      return
    }
    setNavigationBlocked(false)
    setEditing(subjectId)
    writeHash(withEditParam(location.hash, subjectId))
  }

  function closeEditor() {
    drafts.forSource('subject')(false)
    setEditing(null)
    writeHash(withEditParam(location.hash, null))
  }

  function retainEditorRoute(retain: boolean) {
    writeHash(withEditParam(location.hash, retain ? editing : null))
  }

  function inspect(id: string | null) {
    if (navigate({ lotId: id, view: id ? 'evidence' : route.view })) {
      writeHash(location.hash, id === null)
    }
  }

  function move(offset: number) {
    if (!visibleIds.length) {
      return
    }
    const index = focused ? visibleIds.indexOf(focused) : -1
    const nextIndex = Math.min(Math.max(index + offset, 0), visibleIds.length - 1)
    inspect(visibleIds[nextIndex])
  }

  useReviewKeyboard(
    {
      next: () => move(1),
      previous: () => move(-1),
      markReviewed: () => {
        if (
          focused &&
          !drafts.isDirty() &&
          !reviewUnavailable &&
          !busy &&
          !stale &&
          !selectionProblem([focused], workspace, operatorReview, maxSelected)
        ) {
          reviewLots([focused])
        }
      },
      editQuantity: () => {
        if (focused) {
          setQuickEditLotId(focused)
          requestAnimationFrame(() => document.getElementById(QUICK_QUANTITY_INPUT_ID)?.focus())
        }
      },
      viewEvidence: () => evidenceRef.current?.focus(),
    },
    route.view === 'evidence' && !displayOnly,
  )

  const lot = batch.lots.find((value) => value.id === focused)
  const part = batch.parts.find((value) => value.id === lot?.part_subject_id)
  const operatorLot = operatorReview?.lots.find((value) => value.lot_id === lot?.id)
  const problem = selectionProblem(selected, workspace, operatorReview, maxSelected)
  const reviewed = scopeReviewed(selected, workspace, operatorReview)
  return (
    <>
      {navigationBlocked && drafts.dirty && (
        <div role="status">
          <Banner tone="warn">
            Save or explicitly discard local edits before switching lots or views.
          </Banner>
        </div>
      )}
      {reviewUnavailable && !reviewWaiting && (
        <div role="status">
          <Banner tone="warn">
            Commands wait until the batch’s latest review is loaded. Anything you haven’t saved is
            kept.
          </Banner>
        </div>
      )}
      <ScopeBar>
        <div>
          <strong>{selected.length} selected</strong>
          <Small>{activeLotIds.length - selected.length} remain outside this scope.</Small>
          {problem && <Small role="status">{problem}</Small>}
        </div>
        <Button
          size="sm"
          disabled={
            !scopeWaitReason &&
            (drafts.dirty ||
              reviewUnavailable ||
              busy ||
              stale ||
              Boolean(problem) ||
              !selected.length)
          }
          reasonDisplay="quiet"
          disabledReason={scopeWaitReason}
          onClick={review}
        >
          Mark selected reviewed
        </Button>
        <Button
          size="sm"
          disabled={
            !scopeWaitReason &&
            (drafts.dirty || reviewUnavailable || busy || stale || Boolean(problem) || !reviewed)
          }
          reasonDisplay="quiet"
          disabledReason={scopeWaitReason}
          onClick={prepare}
        >
          Prepare exact selected effects
        </Button>
      </ScopeBar>
      {!workspace.supported && (
        <Banner tone="warn">
          Adding stock isn’t available for this target, so lots can be reviewed but not added.
        </Banner>
      )}
      {editing && (
        <ReviewSubjectEditor
          batch={batch}
          subjectId={editing}
          subjectDisabled={
            busy ||
            operatorReviewFailed ||
            (stale && !typed) ||
            batch.archived ||
            drafts.hasOtherSources('subject')
          }
          attachmentDisabled={
            busy || stale || batch.archived || drafts.hasOtherSources('attachment')
          }
          dirty={drafts.dirty}
          edit={edit}
          onDirtyChange={drafts.forSource('subject')}
          onAttachmentDirtyChange={drafts.forSource('attachment')}
          onClose={closeEditor}
          retainRoute={retainEditorRoute}
        />
      )}
      <Toolbar>
        {operatorReview && (
          <SegmentedControl
            label="Review view"
            options={[
              { id: 'evidence', label: 'Workspace' },
              { id: 'table', label: 'Table' },
            ]}
            value={route.view}
            onChange={(view) => navigate({ view: view as ReviewView })}
          />
        )}
        <SubjectActions aria-label="Manual subjects">
          <Button
            size="sm"
            type="button"
            disabled={busy || batch.archived || drafts.dirty}
            onClick={() => openEditor(ADD_LOT)}
          >
            Add physical lot
          </Button>
          <Button
            size="sm"
            type="button"
            disabled={busy || batch.archived || drafts.dirty}
            onClick={() => openEditor(ADD_PART)}
          >
            Add shared Part proposal
          </Button>
          {/* A Part linked to no lot has no lot to focus, so it keeps its own entry point. */}
          {batch.parts
            .filter((item) => !batch.lots.some((value) => value.part_subject_id === item.id))
            .map((item) => (
              <Button
                key={item.id}
                size="sm"
                type="button"
                disabled={busy || batch.archived || drafts.dirty}
                onClick={() => openEditor(item.id)}
              >
                Edit unlinked shared Part: {item.label}
              </Button>
            ))}
        </SubjectActions>
        {operatorReview && (
          <KeyboardHelp>
            <ShortcutsButton summary="J / K move · R mark reviewed · E edit quantity · V view evidence">
              <li>
                <Kbd>J</Kbd>/<Kbd>K</Kbd> move
              </li>
              <li>
                <Kbd>R</Kbd> mark reviewed
              </li>
              <li>
                <Kbd>E</Kbd> edit quantity
              </li>
              <li>
                <Kbd>V</Kbd> view evidence
              </li>
            </ShortcutsButton>
          </KeyboardHelp>
        )}
      </Toolbar>
      {operatorReview && (
        <ReviewFilters
          review={operatorReview}
          filter={route.filter}
          questionLotIds={questioned}
          questionsKnown={processing !== undefined}
          choose={(filter: ReviewFilter) => navigate({ filter })}
        />
      )}
      {route.filter === 'needs_answer' && processing === undefined && (
        <Small role="status">
          Open questions have not been read from Processing, so this list may be incomplete.
        </Small>
      )}
      {operatorReview && operator && route.view === 'table' ? (
        <TableWorkspace
          batch={batch}
          review={operatorReview}
          client={operator}
          media={mediaUnavailable ? undefined : media}
          lotIds={route.filter === 'retired' ? [] : visibleIds}
          activeLotIds={activeLotIds}
          disabled={busy || stale || reviewUnavailable || drafts.hasOtherSources('workspace')}
          typedDisabled={typedDisabled}
          maxReviewLots={maxSelected}
          selected={selected}
          setSelection={setSelection}
          selectable={(id) => canSelect(workspace, id)}
          inspect={inspect}
          reviewLots={reviewLots}
          onDirtyChange={drafts.forSource('workspace')}
        />
      ) : (
        <ReviewGrid $focused={Boolean(lot)}>
          <QueueFocus ref={queueRef} tabIndex={-1} data-area="queue">
            <ReviewQueue
              batch={batch}
              workspace={workspace}
              operatorReview={operatorReview}
              filter={route.filter}
              lotIds={visibleIds}
              selected={selected}
              focused={focused}
              busy={busy || reviewUnavailable}
              maxSelected={maxSelected}
              toggle={toggle}
              inspect={inspect}
            />
          </QueueFocus>
          {lot && (
            <BackButton data-area="back" onClick={() => inspect(null)}>
              ← Physical lots and selection
            </BackButton>
          )}
          <Panel data-area="evidence" ref={evidenceRef} tabIndex={-1} aria-label="Human evidence">
            {lot ? (
              <LotEvidence
                batch={batch}
                lot={lot}
                part={part}
                operatorLot={operatorLot}
                media={media}
                mediaUnavailable={mediaUnavailable}
                mediaLoading={mediaLoading}
                processing={processing}
                // Accepting remounts Review at the new revision, so any open draft fences it.
                editDisabled={busy || stale || batch.archived || drafts.dirty}
              />
            ) : (
              <Paragraph>Choose a lot to compare its evidence and saved choices.</Paragraph>
            )}
            {/* Review always opens a lot, so observations in no lot are listed beside it. */}
            <UnassignedObservations
              batch={batch}
              edit={edit}
              disabled={busy || stale || batch.archived || drafts.dirty}
            />
          </Panel>
          <Panel data-area="details" aria-label="Decision">
            {lot ? (
              <DecisionPanel
                key={lot.id}
                batch={batch}
                lot={lot}
                part={part}
                workspace={workspace}
                operatorLot={operatorLot}
                media={mediaUnavailable ? undefined : media}
                activeLotIds={activeLotIds}
                disabled={
                  busy ||
                  stale ||
                  reviewUnavailable ||
                  batch.archived ||
                  drafts.hasOtherSources('workspace')
                }
                typedDisabled={typedDisabled}
                inspect={inspect}
                markReviewed={() => reviewLots([lot.id])}
                processing={processing}
                openQuestion={openQuestions.get(lot.id) ?? null}
                answerQuestion={answerQuestion}
                answerWaitReason={answerWaitReason}
                agent={agentLines.get(lot.id) ?? null}
                agentCurrent={agentLinesCurrent}
                settle={settle}
                onSettleShown={settleShown}
                editPart={openEditor}
                subjectsDisabled={busy || batch.archived || drafts.dirty}
                openEvidence={() => evidenceRef.current?.focus()}
                quickEditRequested={quickEditLotId === lot.id}
                onQuickEditClosed={() => setQuickEditLotId(null)}
                onDirtyChange={drafts.forSource('workspace')}
              />
            ) : (
              <>
                <ChooseLot>
                  <Paragraph>Choose a lot to review.</Paragraph>
                  <HelpButton
                    label="About reviewing"
                    explanation="Marking a lot reviewed changes nothing in InvenTree. Nothing is added until you approve it in Changes."
                  />
                </ChooseLot>
                <DebugDetails label="Decision">
                  <p>
                    Preparation performs bounded read-only checks, then freezes the selected
                    effects.
                  </p>
                </DebugDetails>
              </>
            )}
          </Panel>
        </ReviewGrid>
      )}
    </>
  )
}

const ScopeBar = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[6]};
  flex-wrap: wrap;
  padding: ${space[3]} ${space[5]};
  background: ${color.surface};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  > div {
    margin-right: auto;
  }
  ${media.compact} {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: ${space[3]};
    > div {
      grid-column: 1 / -1;
      margin-right: 0;
    }
    > button {
      min-width: 0;
      width: 100%;
    }
  }
  ${raisedOnField}
`
const SubjectActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
  margin-right: auto;
`
// Phones have no keyboard to use the shortcuts with.
const KeyboardHelp = styled.span`
  ${media.compact} {
    display: none;
  }
`
const Toolbar = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: ${space[4]} ${space[8]};
`
const ReviewGrid = styled.div<{ $focused: boolean }>`
  display: grid;
  grid-template-columns: minmax(260px, 0.8fr) minmax(320px, 1.6fr) minmax(300px, 1.3fr);
  gap: ${space[6]};
  align-items: start;
  ${media.wide} {
    grid-template-columns: minmax(260px, 0.8fr) minmax(260px, 1.2fr);
    [data-area='evidence'] {
      grid-column: 2;
    }
    [data-area='details'] {
      grid-column: 2;
    }
    [data-area='queue'] {
      grid-column: 1;
      grid-row: 1/3;
    }
  }
  ${media.compact} {
    display: block;
    [data-area='queue'] {
      display: ${(p) => (p.$focused ? 'none' : 'block')};
    }
    [data-area='evidence'],
    [data-area='details'] {
      display: ${(p) => (p.$focused ? 'block' : 'none')};
    }
  }
`
const BackButton = styled(Button)`
  display: none;
  ${media.compact} {
    display: block;
    margin-bottom: ${space[6]};
  }
`
const QueueFocus = styled.div`
  min-width: 0;
`

const ChooseLot = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  > p {
    margin: 0;
  }
`
