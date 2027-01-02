import { useRef, useState } from 'react'
import {
  Banner,
  Heading,
  Link,
  Paragraph,
  Small,
  Button,
  Kbd,
  StickyFooter,
  KeyValue,
  SourceChip,
  type KeyValueRow,
  RecordChain,
  type RecordLink,
  DebugDetails,
} from '#/components/ui'
import styled from 'styled-components'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { alreadyAdded } from '@invimport/contracts'
import { mayBeAdded } from '#/changes/round-words'
import type {
  CaptureSnapshotDto,
  ManualWorkspaceDto,
  MediaSnapshotDto,
  OperatorLotDto,
  ProcessingAnswerDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import { useDirtySources } from '#/operator/useDirtySources'
import { display } from '#/capture/display'
import {
  blockingIssues,
  closedBySession,
  countsEach,
  toSettle,
  lotLocationFact,
  quantityProvenance,
  partProvenance,
  questionInRead,
  type OpenQuestion,
  type SettleTarget,
} from '#/operator/review-model'
import { ClosedQuestion } from '#/components/processing/questions/ClosedQuestion'
import { QuestionAnswer } from '#/components/processing/questions/QuestionAnswer'
import { closedLinks } from '#/processing/answered-items'
import { CompareMatches } from './CompareMatches'
import { ProvenanceChip } from './ProvenanceChip'
import { partFacts, type PartFacts } from '#/operator/part-facts'
import { LotRoundNote } from './LotRoundNote'
import { SharedTagsChoice } from './SharedTagsChoice'
import { IssuePanel } from './IssuePanel'
import { QuickLotEdit } from './QuickLotEdit'
import { ExcludeForm } from './ExcludeLot'
import { RestructureDialog, type RestructureKind } from './RestructureDialog'
import { batchHref } from '#/navigation/batch-route'
import { AgentLine } from './AgentLine'
import { AgentQuestion } from './AgentQuestion'
import { LotFlags } from './LotFlags'
import type { LotStatus } from '#/processing/source'
import { problemActions } from '#/operator/problem-actions'
import type { Provenance } from '#/operator/review-model'
import { useApiClients, useBatchCommands } from '#/context'
import { useFocusOnLeaving } from '#/navigation/focus-after'
import type { DirtyReport } from '#/navigation/unsaved-changes'

type Lot = CaptureSnapshotDto['lots'][number]
type Part = CaptureSnapshotDto['parts'][number]

interface Props {
  batch: CaptureSnapshotDto
  lot: Lot
  part: Part | undefined
  workspace: ManualWorkspaceDto
  operatorLot?: OperatorLotDto
  /** Evidence group membership for group location assignments; undefined while unread. */
  media?: Pick<MediaSnapshotDto, 'evidence' | 'groups'>
  /** Active lot IDs, used for shared-Part counts and impact previews. */
  activeLotIds: string[]
  disabled: boolean
  /** Locks values already typed; a newer batch doesn't, as a save checks what it replaces. */
  typedDisabled?: boolean
  inspect: (lotId: string) => void
  /** The Processing read, for the question being answered, whichever the lot offers now. */
  processing?: ProcessingSnapshotDto
  /** The lot's open Processing question, which problems can offer to answer. */
  openQuestion?: OpenQuestion | null
  /** Answers the open question in place, queued to the asking session. */
  answerQuestion?: (questionId: string, input: ProcessingAnswerDto, key: string) => Promise<void>
  /** Why answering here waits, such as the question coming from a read still landing. */
  answerWaitReason?: string
  /** Marks this one lot reviewed; refused while it has unresolved problems. */
  markReviewed?: () => void
  /** Opens Review's shared Part editor for this Part. */
  /** Opens the subject editor for a lot or Part; also the lot's "Edit lot details". */
  editPart?: (partId: string) => void
  /** Locks the subject editor entry points (busy, archived or unsaved work). */
  subjectsDisabled?: boolean
  /** Moves focus to the lot's evidence, where a proposed value's source is shown. */
  openEvidence?: () => void
  /** The operator pressed E for this lot, so its quick editor is open. */
  quickEditRequested?: boolean
  /** The requested quick editor was closed. */
  onQuickEditClosed?: () => void
  /** What a link to this lot asked to settle, which takes focus once it shows. */
  settle?: SettleTarget | null
  /** That was shown, or is no longer there to settle. */
  onSettleShown?: () => void
  /** The lot's latest agent status line, where a session works on it. */
  agent?: LotStatus | null
  /** The agent line was read after the last status hint. */
  agentCurrent?: boolean
  onDirtyChange?: DirtyReport
}

/** Why this lot cannot be marked reviewed yet, in words; null when it can. */
function reviewBlockReason(lot: OperatorLotDto | undefined) {
  if (!lot) {
    return null
  }
  if (lot.excluded) {
    return 'Include it again to review it'
  }
  if (lot.approved) {
    const round = lot.last_round
    if (round && mayBeAdded(round)) {
      return 'It may be in InvenTree already'
    }
    return round && !alreadyAdded(round)
      ? `Round ${round.round_number} has this lot`
      : 'Already added'
  }
  if (lot.review_state === 'reviewed') {
    return 'Already reviewed'
  }
  const blocking = blockingIssues(lot)
  if (blocking.length) {
    return countsEach(blocking)
      ? `Fix ${blocking.length} blocking ${blocking.length === 1 ? 'problem' : 'problems'} first`
      : 'Fix what blocks this lot first'
  }
  const warnings = lot.issues.filter(
    (issue) => issue.severity === 'warning' && !issue.disposition,
  ).length
  if (warnings) {
    return `Dismiss or fix ${warnings} ${warnings === 1 ? 'warning' : 'warnings'} first`
  }
  return null
}

/** A round that has the lot may not have added it yet; without `last_round` it isn't known. */
const isAdded = (lot: OperatorLotDto | undefined) =>
  Boolean(lot?.approved && (!lot.last_round || alreadyAdded(lot.last_round)))

/** The InvenTree records this lot becomes, each opening Review › Records. */
export function recordLinks(
  batch: CaptureSnapshotDto,
  lot: Lot,
  part: Part | undefined,
  operatorLot: OperatorLotDto | undefined,
  location: { value: string; provenance: Provenance },
): RecordLink[] {
  const records = batchHref(batch.id, { tab: 'review', view: 'records' })
  const partState: RecordLink['state'] =
    part?.choice.mode === 'set' ? 'exists' : part?.choice.mode === 'create' ? 'new' : 'choose'
  const partLabel =
    part?.choice.mode === 'create' ? part.choice.spec.name : (part?.label ?? 'Not chosen')
  const located = !(
    ['unset', 'unknown', 'cleared', 'unconfirmed', 'conflict'] as Provenance[]
  ).includes(location.provenance)
  // A batch location draft is only created at approval, so it is new, not existing.
  const draft = location.value.endsWith('created only after approval')

  return [
    { kind: 'Part', label: partLabel, state: partState, href: records },
    {
      kind: 'Stock item',
      label: lot.label,
      state: isAdded(operatorLot) ? 'exists' : 'new',
      href: records,
    },
    {
      kind: 'Location',
      label: located ? location.value : 'Not set',
      state: draft ? 'new' : located ? 'exists' : 'choose',
      href: records,
    },
  ]
}

function partValue(batch: CaptureSnapshotDto, part: Part | undefined) {
  if (!part) {
    return 'No Part proposal'
  }
  if (part.choice.mode === 'create') {
    // TODO(#1503): also said of a Part an earlier round made.
    return `Create shared Part: ${part.choice.spec.name}`
  }
  if (part.choice.mode !== 'set') {
    return `${part.label} · no existing Part chosen`
  }
  const choice = part.choice.value
  const observed = batch.observations.find((value) => value.id === choice.observation_id)
  return `${observed?.label ?? 'Observed Part'} (#${choice.pk})`
}

function legacyIssues(workspace: ManualWorkspaceDto, lot: Lot) {
  return workspace.lots.find((value) => value.lot_id === lot.id)?.issues ?? []
}

/** Chosen facts with provenance, shared scope and the commands that change them. */
export function DecisionPanel({
  batch,
  lot,
  part,
  workspace,
  operatorLot,
  media,
  activeLotIds,
  disabled,
  typedDisabled = disabled,
  inspect,
  markReviewed,
  processing,
  openQuestion = null,
  answerQuestion,
  answerWaitReason,
  editPart,
  subjectsDisabled = false,
  openEvidence,
  quickEditRequested = false,
  onQuickEditClosed,
  onDirtyChange,
  agent = null,
  agentCurrent = true,
  settle = null,
  onSettleShown,
}: Props) {
  const { edit, problem, reviewUnread, read, reload } = useBatchCommands()
  const { operator } = useApiClients()
  const drafts = useDirtySources(onDirtyChange)
  const [comparing, setComparing] = useState(false)
  const [editingOwn, setEditingOwn] = useState(false)
  const editing = editingOwn || quickEditRequested

  function setEditing(open: boolean) {
    setEditingOwn(open)
    if (!open) {
      onQuickEditClosed?.()
    }
  }

  const [excluding, setExcluding] = useState(false)
  // The question being answered is pinned, so a later read cannot drop its draft or retry.
  const [answering, setAnswering] = useState<OpenQuestion | null>(null)
  const answeringNow = answering ? questionInRead(processing, answering.id) : undefined
  const answeringAnother =
    answering !== null && openQuestion !== null && openQuestion.id !== answering.id
  // With nothing typed there is nothing to lose, so the question offered now can be opened instead.
  const canOpenAnswer = !answering || (answeringAnother && !drafts.isDirty('answer'))
  // A clean form follows its question: to a moved revision, or away once the question has closed.
  if (answering && processing && !drafts.isDirty('answer')) {
    const open = answeringNow?.question.state === 'open' ? answeringNow : null
    if (open?.captureRevision !== answering.captureRevision) {
      setAnswering(open)
    }
  }
  const heading = useRef<HTMLHeadingElement>(null)
  const { ref: answerArea } = useFocusOnLeaving(heading)
  const [restructure, setRestructure] = useState<RestructureKind | null>(null)
  const sharing = batch.lots.filter(
    (other) =>
      other.id !== lot.id &&
      part !== undefined &&
      other.part_subject_id === part.id &&
      activeLotIds.includes(other.id),
  )

  const restructureLocked = disabled || drafts.dirty || !operator || Boolean(operatorLot?.approved)
  const reviewBlock = reviewBlockReason(operatorLot)
  const location = lotLocationFact(batch, lot, media)

  const partLabel = part?.choice.mode === 'create' ? 'New shared Part' : 'Existing Part'
  const partText = partValue(batch, part)
  const quantityText = display(lot.quantity, batch, 'quantity')
  const estimateText = `${lot.estimated_quantity}${lot.quantity_basis ? ` · ${lot.quantity_basis}` : ''}`
  const lotRows: KeyValueRow[] = [
    {
      label: partLabel,
      value: partText,
      state: 'plain',
      source: valueSource({
        field: partLabel,
        value: partText,
        provenance: part ? partProvenance(part.choice) : 'unset',
      }),
    },
    ...partFactRows(partFacts(batch, part), part),
    {
      label: 'Quantity',
      value: quantityText,
      state: 'plain',
      source: valueSource({
        field: 'Quantity',
        value: quantityText,
        provenance: quantityProvenance(lot.quantity),
      }),
    },
    ...(lot.estimated_quantity
      ? [
          {
            label: 'Examine estimate',
            value: estimateText,
            state: 'plain' as const,
            source: valueSource({
              field: 'Examine estimate',
              value: estimateText,
              provenance: 'unset',
              estimated: true,
              openEvidence,
            }),
          },
        ]
      : []),
    {
      label: 'Location',
      value: location.value,
      state: 'plain',
      source: valueSource({
        field: 'Location',
        value: location.value,
        provenance: location.provenance,
      }),
    },
  ]
  return (
    <>
      <Heading ref={heading} tabIndex={-1}>
        {lot.label}
      </Heading>
      <RecordChain links={recordLinks(batch, lot, part, operatorLot, location)} />
      <LotRoundNote batch={batch} lot={lot} round={operatorLot?.last_round} on="Lots" />
      <AgentLine batchId={batch.id} status={agent} current={agentCurrent} />
      <AgentQuestion
        batchId={batch.id}
        question={openQuestion}
        waitReason={answerWaitReason}
        answeringAnother={answeringAnother}
        onAnswer={answerQuestion && canOpenAnswer ? () => setAnswering(openQuestion) : undefined}
        focus={settle === 'question'}
        onFocused={onSettleShown}
      />
      {closedBySession(processing, lot).map((question) => (
        <ClosedQuestion
          key={question.id}
          question={question}
          {...closedLinks(processing!.jobs, question, batch.id)}
        />
      ))}
      {answerQuestion && answering && (
        <AnswerArea ref={answerArea}>
          <QuestionAnswer
            key={`${answering.id}:${answering.captureRevision}`}
            batchId={batch.id}
            lot={lot.label}
            question={answering.question}
            captureRevision={answering.captureRevision}
            currentQuestion={answeringNow?.question}
            currentCaptureRevision={answeringNow?.captureRevision ?? answering.captureRevision}
            disabled={
              disabled || drafts.hasOtherSources('answer') || answerWaitReason !== undefined
            }
            blockedReason={answerWaitReason}
            answer={async (questionId, input, key) => {
              await answerQuestion(questionId, input, key)
              drafts.forSource('answer')(false)
              setAnswering(null)
            }}
            onDirtyChange={drafts.forSource('answer')}
          />
          {!drafts.isDirty('answer') && (
            <Button size="sm" variant="ghost" onClick={() => setAnswering(null)}>
              Close the answer
            </Button>
          )}
        </AnswerArea>
      )}
      <Flags>
        <LotFlags
          batch={batch}
          lotId={lot.id}
          report={drafts.forSource('flags')}
          focusProblem={settle === 'problem'}
          onFocused={onSettleShown}
        />
      </Flags>
      <KeyValue rows={lotRows} />
      <PartExtras aria-label="Shared Part proposal">
        <Small>{part?.label ?? 'No shared proposal'}</Small>
        <DebugDetails label="Shared Part proposal">
          <p>Shared prerequisite only.</p>
        </DebugDetails>
        {sharing.length > 0 && (
          <SharedLine aria-label="Lots sharing this Part proposal">
            Shared with {sharing.length} other lot{sharing.length === 1 ? '' : 's'}:{' '}
            {sharing.map((other, index) => (
              <span key={other.id}>
                {index > 0 && ', '}
                <Button variant="link" type="button" onClick={() => inspect(other.id)}>
                  {other.label}
                </Button>
              </span>
            ))}
          </SharedLine>
        )}
        {part && (
          <SharedTagsChoice
            batch={batch}
            part={part}
            disabled={disabled || drafts.dirty}
            edit={edit}
          />
        )}
        {part && part.choice.mode !== 'create' && (
          <span>
            <Button
              size="sm"
              disabled={disabled || drafts.dirty}
              onClick={() => setComparing(true)}
            >
              Compare matches
            </Button>
          </span>
        )}
      </PartExtras>
      {operatorLot ? (
        <IssuePanel
          batch={batch}
          issues={toSettle(operatorLot)}
          partLotLabels={[lot.id, ...operatorLot.shared_lot_ids].map(
            (id) => batch.lots.find((value) => value.id === id)?.label ?? id,
          )}
          client={operator}
          actionsFor={(issue) =>
            problemActions(issue, {
              batchId: batch.id,
              lotId: lot.id,
              partId: part?.id ?? null,
              openQuestion,
            })
          }
          onEditValues={() => setEditing(true)}
          onEditPart={editPart && part ? () => editPart(part.id) : undefined}
          // Any save remounts Review, so each draft waits for the others.
          disabled={disabled || drafts.hasOtherSources('warning')}
          reload={reload}
          onDirtyChange={drafts.forSource('warning')}
        />
      ) : (
        legacyIssues(workspace, lot).map((problem, index) => (
          <Banner tone="warn" key={`${problem.code}:${index}`}>
            {problem.message}
            {problem.run_id && (
              <>
                <br />
                <Link
                  href={batchHref(batch.id, {
                    tab: 'changes',
                    view: 'added',
                    runId: problem.run_id,
                  })}
                >
                  Inspect original run
                </Link>
              </>
            )}
          </Banner>
        ))
      )}
      <Actions aria-label="Edit this lot">
        <Button
          size="sm"
          disabled={disabled || (editing ? drafts.isDirty('quick') : drafts.dirty)}
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? 'Close lot editor' : 'Edit lot values'}
        </Button>
        {editPart && (
          <Button size="sm" disabled={subjectsDisabled} onClick={() => editPart(lot.id)}>
            Edit lot details
          </Button>
        )}
        {editPart && part && (
          <Button size="sm" disabled={subjectsDisabled} onClick={() => editPart(part.id)}>
            Edit shared Part
          </Button>
        )}
        {operator && (
          <>
            <Button size="sm" disabled={restructureLocked} onClick={() => setRestructure('split')}>
              Split lot…
            </Button>
            <Button size="sm" disabled={restructureLocked} onClick={() => setRestructure('move')}>
              Move to Part proposal…
            </Button>
          </>
        )}
      </Actions>
      {operatorLot?.approved && (
        <Small>Approved lots keep their original identity and cannot be restructured.</Small>
      )}
      {editing && (
        <QuickLotEdit
          batch={batch}
          lot={lot}
          disabled={typedDisabled || drafts.hasOtherSources('quick')}
          edit={edit}
          onDirtyChange={drafts.forSource('quick')}
        />
      )}
      {comparing && part && (
        <CompareMatches
          batch={batch}
          part={part}
          affectedLotIds={[lot.id, ...sharing.map((other) => other.id)]}
          disabled={typedDisabled || drafts.hasOtherSources('compare')}
          edit={edit}
          problem={problem}
          reviewUnread={reviewUnread}
          onClose={() => setComparing(false)}
          onDirtyChange={drafts.forSource('compare')}
          onEditPart={editPart && (() => editPart(part.id))}
        />
      )}
      {excluding && !lot.excluded && (
        <ExcludeForm
          lot={lot}
          disabled={typedDisabled || drafts.hasOtherSources('exclude')}
          edit={edit}
          onDone={() => setExcluding(false)}
          onDirtyChange={drafts.forSource('exclude')}
        />
      )}
      {markReviewed && operatorLot ? (
        <StickyFooter
          label="Lot actions"
          leading={
            lot.excluded ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || drafts.dirty}
                onClick={() => void edit({ kind: 'lot_exclusion', lot_id: lot.id, reason: null })}
              >
                Include again
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={excluding}
                // A typed reason closes only through Cancel, so it is never dropped unseen.
                disabled={
                  disabled ||
                  operatorLot.approved ||
                  (excluding ? drafts.isDirty('exclude') : drafts.dirty)
                }
                onClick={() => setExcluding(!excluding)}
              >
                Exclude…
              </Button>
            )
          }
          summary={
            <>
              {lot.excluded && <Small>Excluded: {lot.excluded.reason}</Small>}
              <Small>{reviewBlock ?? reviewSentence(operatorLot, workspace, lot)}</Small>
            </>
          }
          primary={
            <Button
              variant="primary"
              aria-keyshortcuts="R"
              disabled={disabled || drafts.dirty || reviewBlock !== null}
              onClick={markReviewed}
            >
              Mark reviewed <ButtonKbd aria-hidden="true">R</ButtonKbd>
            </Button>
          }
        />
      ) : (
        <Paragraph>{reviewSentence(operatorLot, workspace, lot)}</Paragraph>
      )}
      {restructure && operator && (
        <RestructureDialog
          kind={restructure}
          batch={batch}
          lotIds={[lot.id]}
          client={operator}
          disabled={typedDisabled}
          reviewUnread={reviewUnread}
          read={read}
          reload={reload}
          onClose={() => setRestructure(null)}
          onDirtyChange={drafts.forSource('restructure')}
        />
      )}
    </>
  )
}

type ValueSource = {
  field: string
  value: string
  provenance: Provenance
  /** Examine's estimate, which is used or waits for the operator, by its confidence. */
  estimated?: boolean
  openEvidence?: () => void
}

/** Who a value came from: Examine's estimate, which opens the evidence, or its provenance. */
function valueSource({ field, value, provenance, estimated = false, openEvidence }: ValueSource) {
  if (estimated) {
    return (
      <SourceChip
        source="Examine"
        certainty="Estimated"
        tone="likely"
        field={field}
        value={value}
        why="Examine’s estimate from the evidence. One it is sure of is used as the quantity; confirm or replace any other."
        onOpen={openEvidence}
      />
    )
  }

  return <ProvenanceChip provenance={provenance} field={field} value={value} />
}

/** The new Part's maker and markings; supplier prices stay out (review-records). */
function partFactRows(facts: PartFacts, part: Part | undefined): KeyValueRow[] {
  const rows: [string, string | undefined, boolean][] = [
    ['Manufacturer', facts.manufacturer, false],
    ['MPN', facts.mpn, true],
    ['Package', facts.package, false],
    ['Date code', facts.dateCode, true],
  ]
  return rows.flatMap(([label, value, mono]) =>
    value
      ? [
          {
            label,
            value,
            mono,
            state: 'plain' as const,
            source: part
              ? valueSource({ field: label, value, provenance: partProvenance(part.choice) })
              : undefined,
          },
        ]
      : [],
  )
}

function reviewSentence(
  operatorLot: OperatorLotDto | undefined,
  workspace: ManualWorkspaceDto,
  lot: Lot,
) {
  if (operatorLot?.review_state === 'changed_after_review') {
    return 'Changed after review: the reviewed facts no longer match. Review again.'
  }
  const reviewed =
    operatorLot?.review_state === 'reviewed' ||
    workspace.lots.find((value) => value.lot_id === lot.id)?.reviewed
  if (reviewed) {
    return 'Reviewed exact current dependencies.'
  }
  return 'Review binds these saved choices, relevant human notes and any warning dismissals.'
}

/** The shortcut drawn in the button's own ink, on any variant or state. */
const ButtonKbd = styled(Kbd)`
  border-color: currentColor;
  background: transparent;
  color: inherit;
`
const Flags = styled.div`
  margin: ${space[5]} 0;
  &:empty {
    display: none;
  }
`

const PartExtras = styled.div`
  display: grid;
  justify-items: start;
  gap: ${space[3]};
  margin: ${space[4]} 0;
  padding-bottom: ${space[5]};
  border-bottom: 1px solid ${color.line};
`
const SharedLine = styled.p`
  margin: 0;
  font-size: ${typeVar.body.size};
`
const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  margin: ${space[4]} 0;
`

/** Only tells where the focus is, so the answer is laid out as part of the lot. */
const AnswerArea = styled.div`
  display: contents;
`
