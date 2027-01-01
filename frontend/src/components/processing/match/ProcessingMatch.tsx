import { outcomeUnknown } from '#/operator/command-failure'
import { useRef, useState } from 'react'
import styled from 'styled-components'
import { useQueryClient } from '@tanstack/react-query'
import type {
  CaptureSnapshotDto,
  MatchAnswerDto,
  MatchBatchAnswerDto,
  MatchQuestionDto,
} from '@invimport/contracts'
import { Banner, Button, onField, PageStack, Pill, ReadState } from '#/components/ui'
import { useRetainedPollInterval, useServerScope } from '#/context'
import { batchHref } from '#/navigation/batch-route'
import {
  BATCH_ADD_STOCK_OPTION,
  batchAddStockQuestions,
  matchCommandFailure,
  matchStanding,
} from '#/processing/match-question'
import { identitySource, matchSummary } from '#/processing/match-view'
import type { ProcessingClient } from '#/processing/types'
import { serverQueryKey } from '#/queries/scope'
import { useCachedData } from '#/queries/useCachedData'
import { useFreshRead } from '#/queries/useFreshRead'
import { color, space, type, typeVar } from '#/theme/generated/tokens'
import { MatchBatchAnswer } from './MatchBatchAnswer'
import { MatchQuestionForm } from './MatchQuestionForm'
import { MatchQuestionOutcome } from './MatchQuestionOutcome'
import { MatchTable, type MatchRow, type MatchStanding } from './MatchTable'
import { ProcessingSkeleton } from '#/components/processing/ProcessingSkeleton'
import { Card } from '#/components/processing/ProcessingParts'

type Props = {
  batch: CaptureSnapshotDto
  client: ProcessingClient
  /** The match question the address names, shown above the table. */
  questionId?: string
  retiredLotIds: ReadonlySet<string>
  /**
   * The batch's Processing read, which says if it is archived (Capture's can lag behind): whether
   * it was made since the last live hint, as shown and at a press.
   */
  processing: { archived: boolean; settled: boolean; settledNow: () => boolean }
  /** Shown from restored snapshots: nothing can be sent. */
  displayOnly: boolean
  /** The answer form has an unsaved draft. */
  dirty: boolean
  onDirtyChange: (dirty: boolean) => void
  /** Reloads the batch once an answer moved its capture revision. */
  onSaved: () => Promise<void>
}

/** What a command in flight is for: a lot's row, Check again for every lot, or an answer. */
type Busy = { kind: 'lot'; lotId: string } | { kind: 'check' } | { kind: 'answer' } | null

/**
 * Processing › Match: each lot with what Match searched it by, its
 * result and what Research and Images run in which mode. Match has no sessions, so its question
 * and candidates show here, where other steps open a session drawer.
 */
export function ProcessingMatch({
  batch,
  client,
  questionId,
  retiredLotIds,
  processing,
  displayOnly,
  dirty,
  onDirtyChange,
  onSaved,
}: Props) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const pollInterval = useRetainedPollInterval()
  // Under the batch's Processing key, so the live hints and polls that refresh Processing refresh it.
  const fresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batch.id, 'match'),
    queryFn: () => client.match!(batch.id),
    enabled: client.match !== undefined,
    refetchInterval: pollInterval,
  })
  const match = fresh.data
  // A draft pins `batch` at the revision it was written on, so the lots come from the newest read.
  const captureKey = serverQueryKey(scope, 'capture', batch.id)
  const read = useCachedData<CaptureSnapshotDto>(captureKey, { lastKnown: true })
  const captureReadable = useCachedData(captureKey) !== undefined
  const capture = read && BigInt(read.revision) > BigInt(batch.revision) ? read : batch
  const [pinned, setPinned] = useState<MatchQuestionDto | null>(null)
  const [answeredHere, setAnsweredHere] = useState<ReadonlySet<string>>(() => new Set())
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState('')
  // A command's key is kept until it is confirmed or refused, so a retry can't apply it twice.
  // TODO(#1855): leaving the step loses it.
  const sends = useRef(new Map<string, { key: string; unanswered: boolean }>())

  const routed = questionId ? match?.questions.find((item) => item.id === questionId) : undefined
  // Pins the first open read of the named question; polling never swaps the form's question.
  if (!questionId) {
    if (pinned) {
      setPinned(null)
    }
  } else if (
    pinned?.id !== questionId &&
    routed?.state === 'open' &&
    fresh.verified &&
    !answeredHere.has(routed.id)
  ) {
    setPinned(routed)
  }

  if (!client.match) {
    return (
      <Banner tone="plain">
        Match isn’t available in this setup, so nothing is searched here.
      </Banner>
    )
  }

  const { archived } = processing
  const fenced = archived || displayOnly
  const failed = fresh.phase === 'failed'
  const answerReady = !fenced && !busy && fresh.commandsReady
  // Check again and Decide again carry no revision, so they wait for a read after the last hint.
  const revisionlessReason = revisionlessUnavailable()

  function revisionlessUnavailable() {
    if (archived) {
      return 'Resume the batch to change its matches.'
    }
    if (displayOnly || busy || !fresh.settledAfterHint || !processing.settled) {
      return fresh.reason ?? 'Updating…'
    }
    return undefined
  }

  /** Whether what Match says of the lots, a lot it has nothing on included, is so now. */
  function pairStanding(): MatchStanding {
    const apart = match !== undefined && match.capture_revision !== capture.revision
    if (failed || (apart && !captureReadable)) {
      return 'unavailable'
    }
    return apart || !fresh.nonStatusCurrent ? 'updating' : 'current'
  }

  const lotLabel = (lotId: string) =>
    capture.lots.find((lot) => lot.id === lotId)?.label ?? 'This lot'

  const liveLots = capture.lots.filter((lot) => !lot.retired && !retiredLotIds.has(lot.id))
  const rows: MatchRow[] = liveLots.map((lot) => ({
    lotId: lot.id,
    label: lot.label,
    match: match?.lots.find((item) => item.lot_id === lot.id),
  }))
  // Match's read and Capture's each know of lots and links the other may not have yet.
  const standing = pairStanding()
  const summary = matchSummary(rows.flatMap((row) => (row.match ? [row.match] : [])))
  const batchQuestions = batchAddStockQuestions(match?.questions ?? []).filter(
    (question) => !answeredHere.has(question.id),
  )

  /** Reads Processing and Match again after a command, whatever its outcome. */
  async function refresh() {
    await queryClient.invalidateQueries({
      queryKey: serverQueryKey(scope, 'processing', batch.id),
    })
  }

  /** An answer that moved the capture revision bound a lot's target; the batch reloads for it. */
  async function afterAnswer(captureRevision: string) {
    await refresh()
    if (captureRevision !== batch.revision) {
      await onSaved().catch(() => {})
    }
  }

  /**
   * Sends a command once under a key kept for its intent until the server confirms or refuses it;
   * an unknown outcome keeps the key, so pressing again can't apply it twice. A command that
   * carries its question's revision needs less of the read, which its caller says as `ready`.
   */
  async function run(
    intent: string,
    target: Busy,
    work: (key: string) => Promise<unknown>,
    ready = () => fresh.settledAfterHintNow() && processing.settledNow(),
  ) {
    if (fenced || busy || !ready()) {
      return
    }
    const send = sends.current.get(intent) ?? { key: crypto.randomUUID(), unanswered: false }
    sends.current.set(intent, send)
    setBusy(target)
    setError('')
    try {
      await work(send.key)
      sends.current.delete(intent)
    } catch (failure) {
      setError(matchCommandFailure(failure, send.unanswered))
      send.unanswered = outcomeUnknown(failure, send.unanswered)
      if (!send.unanswered) {
        sends.current.delete(intent)
      }
    } finally {
      setBusy(null)
    }
    await refresh()
  }

  function searchAgain(lotId: string) {
    if (!client.checkMatches) {
      return
    }
    void run(`check:${lotId}`, { kind: 'lot', lotId }, (key) =>
      client.checkMatches!(batch.id, { lot_ids: [lotId] }, key),
    )
  }

  /** The server finds the lots, so one added since this page read the batch is searched too. */
  function checkBatch() {
    if (!client.checkMatches) {
      return
    }
    void run('check', { kind: 'check' }, (key) =>
      client.checkMatches!(batch.id, { scope: 'batch' }, key),
    )
  }

  function decideAgain(lotId: string) {
    if (!client.reopenMatch) {
      return
    }
    void run(`reopen:${lotId}`, { kind: 'lot', lotId }, (key) =>
      client.reopenMatch!(batch.id, lotId, key),
    )
  }

  function addStockToEach() {
    if (!client.answerMatches) {
      return
    }
    const input: MatchBatchAnswerDto = {
      answers: batchQuestions.map((question) => ({
        question_id: question.id,
        expected_question_revision: question.revision,
        option_id: BATCH_ADD_STOCK_OPTION,
      })),
    }

    const send = async (key: string) => {
      const receipt = await client.answerMatches!(batch.id, input, key)
      setAnsweredHere((previous) => new Set([...previous, ...receipt.question_ids]))
      await afterAnswer(receipt.capture_revision)
    }

    void run(`batch:${JSON.stringify(input)}`, { kind: 'answer' }, send, fresh.commandsReadyNow)
  }

  async function answer(id: string, input: MatchAnswerDto, key: string) {
    setBusy({ kind: 'answer' })
    try {
      const receipt = await client.answerMatch!(batch.id, id, input, key)
      setAnsweredHere((previous) => new Set([...previous, id]))
      await afterAnswer(receipt.capture_revision)
    } catch (failure) {
      // A refused answer's question may have been replaced; the form keeps the draft meanwhile.
      void refresh()
      throw failure
    } finally {
      setBusy(null)
    }
  }

  /** The question the address names: its form while it can take an answer, else its outcome. */
  function questionArea() {
    if (!questionId || !match) {
      return null
    }
    const here = answeredHere.has(questionId)
    if (pinned && pinned.id === questionId) {
      const standing = matchStanding(pinned, routed, here)
      // An unsaved draft keeps its form, warning that it can't be sent, until it is discarded.
      if (standing === 'open' || (dirty && standing !== 'answered_here')) {
        const lot = match.lots.find((item) => item.lot_id === pinned.lot_id)
        return (
          <MatchQuestionForm
            key={pinned.id}
            question={pinned}
            current={routed}
            answeredHere={here}
            lot={lotLabel(pinned.lot_id)}
            source={identitySource(lot)}
            disabled={!answerReady || !client.answerMatch}
            readOnly={archived}
            onDirtyChange={onDirtyChange}
            answer={answer}
          />
        )
      }
    }
    if (routed && routed.state !== 'open') {
      const newer = match.lots.find((item) => item.lot_id === routed.lot_id)?.question_id
      return (
        <MatchQuestionOutcome
          question={routed}
          savedHere={here}
          newerHref={
            newer && newer !== routed.id
              ? batchHref(batch.id, { tab: 'processing', step: 'match', questionId: newer })
              : undefined
          }
        />
      )
    }
    if (routed && here) {
      return <MatchQuestionOutcome question={routed} savedHere />
    }
    if (!routed && (fresh.verified || failed)) {
      return (
        <Banner tone="warn">
          {failed
            ? 'The match question can’t be opened until Match can be read.'
            : 'This match question is no longer asked. Choose a current one from the table.'}
        </Banner>
      )
    }
    return null
  }

  return (
    <Page aria-label="Match">
      <Head>
        <div>
          <Title>Match: is this already in InvenTree?</Title>
          <FieldNote>
            The app searches InvenTree and this app’s other batches with each lot’s identity ·{' '}
            {liveLots.length === 1 ? '1 lot' : `${liveLots.length} lots`}
          </FieldNote>
        </div>
        {client.checkMatches && (
          <Button
            size="sm"
            busy={busy?.kind === 'check'}
            disabledReason={revisionlessReason}
            reasonDisplay="quiet"
            onClick={checkBatch}
          >
            Check InvenTree again
          </Button>
        )}
      </Head>
      {match && (
        <Pills aria-label="Match summary">
          {summary.needYou > 0 && (
            <Pill tone="warn" glyph="?">
              {summary.needYou} need you
            </Pill>
          )}
          {summary.existing > 0 && (
            <Pill tone="ok">
              {summary.existing} existing {summary.existing === 1 ? 'Part' : 'Parts'}
            </Pill>
          )}
          {summary.fresh > 0 && <Pill tone="info">{summary.fresh} new</Pill>}
          {summary.searching > 0 && (
            <Pill tone="outline" glyph="…">
              {summary.searching} searching
            </Pill>
          )}
          {summary.unavailable > 0 && (
            <Pill tone="bad" glyph="!">
              {summary.unavailable} couldn’t search
            </Pill>
          )}
          {standing === 'updating' && <Updating>Updating…</Updating>}
        </Pills>
      )}
      {error && (
        <div role="alert">
          <Banner tone="bad">{error}</Banner>
        </div>
      )}
      <ReadState
        phase={fresh.phase}
        hasData={match !== undefined}
        skeleton={<ProcessingSkeleton view="match" />}
        failure={
          <div role="alert">
            <Banner tone="bad">
              Match status unavailable. The last read is shown; its commands are disabled.
            </Banner>
          </div>
        }
      >
        {match && (
          <>
            {!failed && standing === 'unavailable' && (
              <div role="alert">
                <Banner tone="bad">
                  This batch’s lots can’t be read now, so some may be missing here or shown as they
                  were.
                </Banner>
              </div>
            )}
            {questionArea()}
            {!questionId && batchQuestions.length >= 2 && client.answerMatches && (
              <MatchBatchAnswer
                batchId={batch.id}
                questions={batchQuestions}
                lotLabel={lotLabel}
                unavailableReason={answerReady ? undefined : (fresh.reason ?? 'Updating…')}
                busy={busy?.kind === 'answer'}
                addStockToEach={addStockToEach}
              />
            )}
            <Card aria-label="Lots and their matches">
              <MatchTable
                batchId={batch.id}
                rows={rows}
                questions={match.questions}
                standing={standing}
                unavailableReason={revisionlessReason}
                busyLot={busy?.kind === 'lot' ? busy.lotId : null}
                searchAgain={searchAgain}
                decideAgain={decideAgain}
              />
            </Card>
          </>
        )}
      </ReadState>
    </Page>
  )
}

const Page = styled(PageStack).attrs({ as: 'section' })``

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  > div {
    display: grid;
    gap: ${space[1]};
  }
`

const Title = styled.h2`
  margin: 0;
  ${type.h2}
  ${onField}
`

/** Text placed directly on the page, which takes a ground patch behind the whole window. */
const FieldNote = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  ${onField}
`

const Updating = styled.span`
  align-self: center;
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  ${onField}
`

const Pills = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
