import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import styled from 'styled-components'
import {
  RECORD_TYPES,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type LotRoundDto,
  type RecordTypeDto,
} from '@invimport/contracts'
import { batchHref, parseBatchRoute, processingStepFor } from '#/navigation/batch-route'
import { serverQueryKey } from '#/queries/scope'
import { useFieldQuestions } from '#/processing/useFieldQuestions'
import { recipientOf, sendRequest, type RecordAsk } from '#/processing/agent-requests'
import { ENDED_SESSIONS } from '#/processing/source'
import { clearDrafts } from '#/processing/pending-messages'
import { useFreshRead } from '#/queries/useFreshRead'
import { useRestoredSnapshot, useSnapshotWriter } from '#/queries/useSnapshot'
import { useFocusOnLeaving } from '#/navigation/focus-after'
import { useDirtySources } from '#/operator/useDirtySources'
import { recordForKey } from '#/records/catalogue-drafts'
import { forgetSent, sentKey } from '#/records/sent-answers'
import { TYPE_LABELS, STATE_LABELS } from '#/records/model'
import {
  checksStanding,
  existingRead,
  locationPath,
  locationPathText,
  locationUse,
  locationUseText,
  stockCountText,
} from '#/records/locations'
import {
  deriveExistingKeys,
  needsAskSessions,
  useBatchRecords,
  useExistingValues,
  type RecordsClient,
} from '#/records/useBatchRecords'
import { color, radius, size, space, type, typeVar } from '#/theme/generated/tokens'
import {
  StandingNote,
  media,
  Banner,
  Button,
  Pill,
  Link,
  Small,
  Summary,
  RecordStatePill,
  FilterChips,
  VisuallyHidden,
  ReadState,
  onField,
  groundBehindOnField,
  raisedOnField,
} from '#/components/ui'
import { useReportRefreshing } from '#/context'
import { RecordsSkeleton } from './RecordsSkeleton'
import { MappingReader } from '#/components/capture/MappingReader'
import { RecordDetail } from './RecordDetail'
import { HiddenRequests } from '#/components/processing/HiddenRequests'
import { ParameterMatrix } from './ParameterMatrix'
import type { RecordSave } from './draft'
import {
  useApiClients,
  useServerScope,
  useRetainedPollInterval,
  ReloadContext,
  SavingContext,
  AskReasonContext,
  useBatchCommands,
  useEdits,
} from '#/context'

type Props = {
  batch: CaptureSnapshotDto
  client: RecordsClient | undefined
  onDirtyChange: (dirty: boolean) => void
  /** Loads the current batch; record drafts stay, so a refused save can be retried. */
  reload?: () => Promise<boolean>
  /** Bumped when the batch discards local edits; record drafts are dropped too. */
  discarded?: number
  /** From the route: the type and record to open first. */
  initialType?: string
  initialRecord?: string
  /** Drawn from restored snapshots before Capture's read lands; nothing can be changed. */
  displayOnly?: boolean
  /** What the last round to have each lot did with it. */
  rounds?: ReadonlyMap<string, LotRoundDto>
}

/** Review › Records: every record the batch touches, by type, edited once for all its lots. */
export function RecordsStage({
  batch,
  client,
  onDirtyChange,
  reload,
  discarded = 0,
  initialType,
  initialRecord,
  displayOnly = false,
  rounds,
}: Props) {
  const { editOrUnknown, observe } = useBatchCommands()
  const edits = useEdits()

  // Record editors need an outcome: false when nothing was saved, null when that isn't known.
  const save: RecordSave = async (change, basis, after, replan, given) => {
    const saved = await (replan
      ? editOrUnknown(change, after, basis, replan, given)
      : basis
        ? editOrUnknown(change, after, basis)
        : editOrUnknown(change))
    return saved === undefined ? true : saved
  }

  const { processing } = useApiClients()
  const routeType = RECORD_TYPES.find((value) => value === initialType) ?? null
  const recordsFresh = useBatchRecords(client, batch.id, batch.revision)
  const query = recordsFresh.query
  const drafts = useDirtySources(onDirtyChange)
  const { isDirty } = drafts
  const [chosenType, setChosenType] = useState<RecordTypeDto | null>(routeType)
  const [chosenKey, setChosenKey] = useState<string | null>(
    routeType && initialRecord ? `${routeType}:${initialRecord}` : null,
  )
  const [filter, setFilter] = useState<RecordFilter>('all')
  const [blocked, setBlocked] = useState(false)
  // Work that ends by itself, such as a failed read, leaves nothing to save or discard.
  if (blocked && !drafts.dirty) {
    setBlocked(false)
  }
  const [discards, setDiscards] = useState(0)
  const title = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLElement>(null)
  const [saving, setSaving] = useState(false)
  const [seenDiscard, setSeenDiscard] = useState(discarded)
  if (seenDiscard !== discarded) {
    setSeenDiscard(discarded)
    setBlocked(false)
    // Unsent Ask messages are record drafts too; the remount must not restore them.
    clearDrafts(`${batch.id}:ask:`)
  }
  // A failed read after a save keeps the last good records, so the open drafts stay mounted.
  const lastGood = useRef(query.data)
  if (query.data) {
    lastGood.current = query.data
  }
  // After a reload, the records last read in this tab show read-only until their read lands.
  const restoredRecords = useRestoredSnapshot('records', batch.id)
  const restored =
    restoredRecords?.revision === batch.revision && !query.data && !lastGood.current
      ? restoredRecords
      : undefined
  const fromSnapshot = restored !== undefined
  useSnapshotWriter('records', batch.id, recordsFresh.verifiedData, recordsFresh.verifiedOrder)
  const records = query.data ?? lastGood.current ?? restored
  // Once this mount has read Records, a form the page's edits hold compares its own newest read.
  const [readHere, setReadHere] = useState(false)
  if (!readHere && recordsFresh.commandsReady) {
    setReadHere(true)
  }
  useReportRefreshing(records !== undefined && query.isFetching)
  const type: RecordTypeDto =
    chosenType ??
    records?.counts.find((count) => count.new + count.existing + count.decide > 0)?.type ??
    'part'
  const ofType = records ? records.records.filter((record) => record.type === type) : []
  const shown = ofType.filter((record) => matchesFilter(record, filter))
  const found = recordForKey(ofType, type, chosenKey)
  // A record a later read drops stays open while anything in it is unsaved.
  const [lastOpen, setLastOpen] = useState({ key: chosenKey, record: found })
  if (found && (found !== lastOpen.record || chosenKey !== lastOpen.key)) {
    setLastOpen({ key: chosenKey, record: found })
  }
  const dropped = !found && chosenKey === lastOpen.key && drafts.dirty ? lastOpen.record : null
  const selected = found ?? dropped
  const { ref: detail } = useFocusOnLeaving(list)
  const wasDropped = useRef(false)
  useEffect(() => {
    // Discarding its last change closes a dropped record, and the button pressed goes with it.
    if (wasDropped.current && !selected && document.activeElement === document.body) {
      list.current?.focus()
    }
    wasDropped.current = dropped !== null
  }, [dropped, selected])
  // The target is read only for the mapped keys required by the selected detail or shown Locations.
  const existingKeys = records ? deriveExistingKeys(batch, type, shown, selected) : []
  const existing = useExistingValues(
    client,
    batch.id,
    records?.revision ?? batch.revision,
    existingKeys,
    () => {
      void reload?.()
    },
  )

  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const askDemanded =
    Boolean(processing?.chat) &&
    !displayOnly &&
    !fromSnapshot &&
    needsAskSessions(batch, records?.records, type, selected)
  // Shares Processing's read only while a surface could offer Ask; an ask names its session from
  // it and carries no revision, so it waits for a read started after the last live hint.
  const sessions = useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batch.id),
    queryFn: () => processing!.read(batch.id),
    enabled: askDemanded,
    refetchInterval: askDemanded ? pollInterval : false,
  })
  const fieldQuestions = useFieldQuestions(
    processing,
    batch.id,
    !displayOnly && !fromSnapshot && Boolean(selected?.asked),
  )
  // An ask names its session from the records shown, so restored records can't send one either.
  // It names its session from the records shown, so they must be this mount's own read as well.
  const askWaits =
    displayOnly ||
    fromSnapshot ||
    !recordsFresh.commandsReady ||
    !recordsFresh.settledAfterHint ||
    query.isPlaceholderData ||
    query.data?.revision !== batch.revision ||
    !sessions.settledAfterHint ||
    sessions.data?.capture_revision !== query.data?.revision
  const askReason = askWaits ? (sessions.reason ?? 'Updating…') : undefined

  /** Whether the reads that choose an ask's session and record are current, asked at the press. */
  function askReadyNow() {
    const recordsShown =
      recordsFresh.commandsReadyNow() &&
      recordsFresh.settledAfterHintNow() &&
      !query.isPlaceholderData &&
      query.data?.revision === batch.revision
    return (
      !displayOnly &&
      !fromSnapshot &&
      recordsShown &&
      sessions.settledAfterHintNow() &&
      sessions.query.data?.capture_revision === query.data?.revision
    )
  }

  // The session of that step working on the record's Part or one of its lots.
  const askFor =
    (record: BatchRecordDto) =>
    (step: string): RecordAsk | undefined => {
      const chat = processing?.chat
      if (!chat) {
        return undefined
      }
      // The Part's own session first, then a lot's; never one that will not read it.
      const owners = [...record.part_ids, ...record.lot_ids]
      const job = owners
        .flatMap((owner) =>
          (sessions.data?.jobs ?? []).filter(
            (item) =>
              item.subject_id === owner &&
              item.session_state &&
              !ENDED_SESSIONS.has(item.session_state) &&
              processingStepFor(item.stage) === step,
          ),
        )
        .at(0)
      // An archived batch takes no messages.
      const recipient = batch.archived ? undefined : recipientOf(job)
      return {
        ...(recipient ? { recipient } : {}),
        source: { recordKey: record.key, captureRevision: records!.revision },
        readyNow: askReadyNow,
        send: (request, receiptOnly) => sendRequest(chat, batch.id, request, receiptOnly),
      }
    }

  // A link to a record, such as a Needs you item, opens it unless a draft is open (the navigation
  // guard keeps the route then). The stage replaces history itself, so it follows the hash directly.
  useEffect(() => {
    function follow() {
      const parsed = parseBatchRoute(location.hash.slice(1))
      const route = parsed.kind === 'route' && parsed.batchId === batch.id ? parsed.route : null
      if (route?.tab !== 'review' || route.view !== 'records' || isDirty()) {
        return
      }
      const nextType = RECORD_TYPES.find((value) => value === route.recordType) ?? null
      setBlocked(false)
      setChosenType(nextType)
      setChosenKey(nextType && route.recordId ? `${nextType}:${route.recordId}` : null)
    }

    addEventListener('hashchange', follow)
    return () => removeEventListener('hashchange', follow)
  }, [batch.id, isDirty])

  if (!client) {
    return <Banner tone="plain">Records are not available in this setup.</Banner>
  }
  // Shown without the records too: a sent message can be checked while they don't load.
  const hiddenAsks = processing?.chat && (
    <HiddenRequests
      prefix={`${batch.id}:ask:`}
      send={(request, receiptOnly) => sendRequest(processing.chat!, batch.id, request, receiptOnly)}
    />
  )
  if (!records && query.isPending && query.fetchStatus !== 'paused') {
    return (
      <>
        {hiddenAsks}
        <ReadState phase="empty" skeleton={<RecordsSkeleton />}>
          {null}
        </ReadState>
      </>
    )
  }
  if (!records) {
    return (
      <>
        {hiddenAsks}
        <div role="alert">
          <Banner tone="bad">
            Records are unavailable. Each lot’s values are still in{' '}
            <a href={batchHref(batch.id, { tab: 'review', view: 'lots' })}>Lots</a>.
          </Banner>
        </div>
      </>
    )
  }
  // Just after a save the previous read stands in until the new revision's read arrives.
  const refreshing = query.isPlaceholderData && query.isFetching
  const stale = query.isError || (!refreshing && records.revision !== batch.revision)
  // Edits wait for a read of this mount's own, so cached records never enable one.
  const unsavable = query.isError || !readHere || batch.archived || fromSnapshot || displayOnly
  const disabled = stale || refreshing || !recordsFresh.commandsReady || unsavable

  function choose(nextType: RecordTypeDto, key: string | null) {
    if (drafts.isDirty()) {
      setBlocked(true)
      return
    }
    setBlocked(false)
    setChosenType(nextType)
    setChosenKey(key)
    const recordId = key?.slice(nextType.length + 1)
    history.replaceState(
      history.state,
      '',
      batchHref(batch.id, { tab: 'review', view: 'records', recordType: nextType, recordId }),
    )
  }

  async function discardChanges() {
    if (!(await edits.settled(async () => (await reload?.()) ?? false))) {
      return
    }
    if (selected) {
      clearDrafts(`${batch.id}:ask:${selected.key}:`)
      selected.lot_ids.forEach((lot) => forgetSent(sentKey(batch.id, lot)))
    }
    // The matrix's conflict questions are drafts of this page too.
    for (const record of records?.records ?? []) {
      if (record.type === 'parameter') {
        clearDrafts(`${batch.id}:ask:${record.key}:conflict`)
      }
    }
    // The detail mounts again before the focus moves to it.
    flushSync(() => {
      drafts.clear()
      setDiscards((value) => value + 1)
      setBlocked(false)
    })
    const next = dropped ? null : title.current
    ;(next ?? list.current)?.focus()
  }

  return (
    <ReloadContext.Provider value={reload}>
      <AskReasonContext.Provider value={askReason}>
        <SavingContext.Provider value={{ saving, setSaving }}>
          {hiddenAsks}
          <Header>
            <PageHeading>Every InvenTree record this batch touches</PageHeading>
            <FilterChips
              label="Filter records"
              value={filter}
              onChange={(id) => setFilter(id as RecordFilter)}
              options={RECORD_FILTERS.map(([id, label]) => ({
                id,
                label,
                count: ofType.filter((record) => matchesFilter(record, id)).length,
              }))}
            />
          </Header>
          <Layout>
            <Rail aria-label="Record types">
              {records.counts.map((count) => (
                <TypeButton
                  key={count.type}
                  type="button"
                  aria-current={count.type === type ? 'true' : undefined}
                  onClick={() => choose(count.type, null)}
                >
                  <strong>{TYPE_LABELS[count.type]}</strong>
                  {count.decide > 0 ? (
                    <Counts>
                      <VisuallyHidden>
                        {count.new} new · {count.existing} existing,{' '}
                      </VisuallyHidden>
                      <Pill tone="warn">{count.decide} to decide</Pill>
                    </Counts>
                  ) : (
                    <Counts>
                      {count.new} new · {count.existing}
                      <VisuallyHidden> existing</VisuallyHidden>
                    </Counts>
                  )}
                </TypeButton>
              ))}
            </Rail>
            <List ref={list} tabIndex={-1} aria-label={TYPE_LABELS[type]}>
              {ofType.length === 0 && (
                <Small>No {TYPE_LABELS[type].toLowerCase()} in this batch.</Small>
              )}
              {ofType.length > 0 && shown.length === 0 && (
                <Small>No {TYPE_LABELS[type].toLowerCase()} match this filter.</Small>
              )}
              {type === 'location' && <StandingNote standing={checksStanding(existing)} />}
              {shown.map((record) => {
                // A path still being read is left out of the row until it arrives.
                const located =
                  record.type === 'location'
                    ? locationPath(batch, record, existingRead(existing))
                    : null
                const path =
                  located && located.kind !== 'reading' ? locationPathText(located) : undefined
                const detail = rowDetail(batch, record)

                return (
                  <RecordButton
                    key={record.key}
                    type="button"
                    aria-label={record.label}
                    aria-description={`${STATE_LABELS[record.state]}. ${detail}`}
                    aria-current={record.key === selected?.key ? 'true' : undefined}
                    onClick={() => choose(type, record.key)}
                  >
                    <strong>{record.label}</strong>
                    <RecordStatePill state={record.state}>
                      {STATE_LABELS[record.state]}
                    </RecordStatePill>
                    {path && <RowDetail>{path}</RowDetail>}
                    {detail && <RowDetail>{detail}</RowDetail>}
                  </RecordButton>
                )
              })}
            </List>
            <Detail>
              {stale && (
                <Banner
                  tone="warn"
                  action={
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        void (async () => {
                          await reload?.()
                          await query.refetch()
                        })()
                      }}
                    >
                      Load current values
                    </Button>
                  }
                >
                  Records may be out of date, so some fields wait for current values.
                  {!dropped && ' Unsaved record changes stay.'}
                </Banner>
              )}
              {dropped && (
                <div role="alert">
                  <Banner
                    tone="warn"
                    action={
                      <Button size="sm" variant="ghost" onClick={() => void discardChanges()}>
                        Discard changes
                      </Button>
                    }
                  >
                    {dropped.label} isn’t one of this batch’s records any more. It is shown as it
                    was last read, and nothing in it can be saved. Copy any unsaved change you still
                    need before you discard it.
                    {blocked && ' Discard its changes before opening another record.'}
                  </Banner>
                </div>
              )}
              {blocked && !dropped && (
                <div role="alert">
                  <Banner
                    tone="warn"
                    action={
                      <Button size="sm" variant="ghost" onClick={() => void discardChanges()}>
                        Discard changes
                      </Button>
                    }
                  >
                    Save or discard this record’s changes before opening another.
                  </Banner>
                </div>
              )}
              {type === 'parameter' && (
                <ParameterMatrix
                  key={`${discards}:${discarded}`}
                  batch={batch}
                  records={records.records}
                  open={(key) => choose('parameter', key)}
                  edit={save}
                  ask={(record, step) => askFor(record)(step)}
                  disabled={disabled}
                  reportFor={drafts.forSource}
                />
              )}
              {selected ? (
                <Shown ref={detail}>
                  <RecordNav aria-label="Record">
                    <Link href={batchHref(batch.id, { tab: 'review', view: 'records' })}>
                      Records
                    </Link>
                    <span aria-hidden="true">›</span>
                    <span>{TYPE_LABELS[type]}</span>
                    <span aria-hidden="true">›</span>
                    <strong>{selected.label}</strong>
                    <Steps>
                      {(() => {
                        const index = shown.findIndex((record) => record.key === selected.key)
                        const previous = index > 0 ? shown[index - 1] : undefined
                        const next = index >= 0 ? shown[index + 1] : undefined
                        return (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!previous}
                              aria-label={`Previous record${previous ? `: ${previous.label}` : ''}`}
                              onClick={() => previous && choose(type, previous.key)}
                            >
                              ‹
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!next}
                              aria-label={`Next record${next ? `: ${next.label}` : ''}`}
                              onClick={() => next && choose(type, next.key)}
                            >
                              ›
                            </Button>
                          </>
                        )
                      })()}
                    </Steps>
                  </RecordNav>
                  <RecordDetail
                    key={`${selected.key}:${discards}:${discarded}`}
                    batch={batch}
                    record={selected}
                    records={records.records}
                    save={save}
                    disabled={disabled || dropped !== null}
                    unsavable={unsavable || dropped !== null}
                    dropped={dropped !== null}
                    reportFor={drafts.forSource}
                    dirty={drafts.dirty}
                    ask={askFor(selected)}
                    questions={fieldQuestions}
                    // The server refuses to read a Part or a lot the batch no longer uses.
                    readPart={
                      displayOnly || fromSnapshot || dropped ? undefined : client?.existingPart
                    }
                    readBoughtAs={
                      displayOnly || fromSnapshot || dropped ? undefined : client?.boughtAs
                    }
                    titleRef={title}
                    rounds={rounds}
                    // A new location's path comes from its parent's existing values.
                    existing={
                      (selected.mapped || selected.type === 'location') && client?.existingLookup
                        ? existing
                        : undefined
                    }
                  />
                </Shown>
              ) : (
                <Empty>Choose a record to see its values and who set them.</Empty>
              )}
              <details>
                <Summary>Read another existing record</Summary>
                <MappingReader observe={observe} />
              </details>
            </Detail>
          </Layout>
        </SavingContext.Provider>
      </AskReasonContext.Provider>
    </ReloadContext.Provider>
  )
}

type RecordFilter = 'all' | 'new' | 'update' | 'choose' | 'edited'

const RECORD_FILTERS: [RecordFilter, string][] = [
  ['all', 'All'],
  ['new', 'New'],
  ['update', 'Updates'],
  ['choose', 'Needs a decision'],
  ['edited', 'Edited by you'],
]

function matchesFilter(record: BatchRecordDto, filter: RecordFilter) {
  if (filter === 'all') {
    return true
  }
  if (filter === 'edited') {
    return record.fields.some((field) => field.origin.kind === 'operator')
  }

  return record.state === filter
}

function lotsText(record: BatchRecordDto) {
  const lots = record.lot_ids.length
  return lots ? `Used by ${lots} ${lots === 1 ? 'lot' : 'lots'}` : ''
}

/** A location says why the batch uses it and how much stock goes there; others, their lots. */
function rowDetail(batch: CaptureSnapshotDto, record: BatchRecordDto) {
  if (record.type !== 'location') {
    return lotsText(record)
  }

  return `${locationUseText(locationUse(batch, record))} · ${stockCountText(record)}`
}

const Header = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: ${space[4]} ${space[8]};
`
const RecordNav = styled.nav`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  color: ${color.muted};
  font-size: ${typeVar.small.size};
  strong {
    color: ${color.fg};
  }
  ${groundBehindOnField}
`
const Steps = styled.span`
  display: inline-flex;
  gap: ${space[2]};
  margin-left: auto;
`
const PageHeading = styled.h2`
  margin: 0;
  ${type.h2}
  ${onField}
`
const Layout = styled.div`
  display: grid;
  grid-template-columns: minmax(200px, 240px) minmax(220px, 320px) minmax(0, 1fr);
  gap: ${space[6]};
  align-items: start;
  ${media.stacked} {
    grid-template-columns: 1fr;
  }
`
const column = `
  display: grid;
  gap: ${space[2]};
  padding: ${space[4]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
`
const Rail = styled.nav`
  ${column}
  ${raisedOnField}
`
const List = styled.section`
  ${column}
  ${raisedOnField}
`
const Detail = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
`
/** A selectable row: name left, counts or state right; the current row is accent-weak. */
const choice = `
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: ${space[1]} ${space[4]};
  padding: ${space[4]} ${space[7]};
  border: 1px solid transparent;
  border-radius: ${radius.btn};
  background: none;
  color: ${color.fg};
  text-align: left;
  cursor: pointer;
  &:hover {
    background: ${color.surface2};
  }
  &[aria-current='true'] {
    border-color: ${color.accent};
    background: ${color.accentWeak};
  }
  ${media.compact} {
    min-height: ${size.touch};
  }
`
const TypeButton = styled.button`
  ${choice}
  ${type.body}
`
const Counts = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: ${space[3]};
  color: ${color.muted};
  font-size: ${typeVar.small.size};
  white-space: nowrap;
`
const RecordButton = styled.button`
  ${choice}
  ${type.body}
  border-top-color: ${color.line};
  border-radius: 0;
  /* The selected rule ties on specificity and comes first, so the divider rule must skip it. */
  &:first-of-type:not([aria-current='true']) {
    border-top-color: transparent;
  }
  &[aria-current='true'] {
    border-radius: ${radius.btn};
  }
`
/** Only tells where the focus is when the record goes, so it is laid out as part of the page. */
const Shown = styled.div`
  display: contents;
`

/** An empty state sits in a muted card, never as bare text beside the columns. */
const Empty = styled.p`
  margin: 0;
  padding: ${space[7]} ${space[8]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  color: ${color.muted};
  font-size: ${typeVar.small.size};
  ${raisedOnField}
`
const RowDetail = styled.span`
  grid-column: 1 / -1;
  color: ${color.muted};
  font-size: ${typeVar.small.size};
`
