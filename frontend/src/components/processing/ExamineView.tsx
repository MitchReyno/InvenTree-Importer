import { useRef, useState, useSyncExternalStore } from 'react'
import styled from 'styled-components'
import { useWriteGate } from '#/context'
import {
  attemptSend,
  sameRecipient,
  type AgentRecipient,
  type AgentRequest,
} from '#/processing/agent-requests'
import { QueuedRequest, RefusedRequest, UnconfirmedRequest } from './UnconfirmedRequest'
import type {
  BatchRecordDto,
  CaptureSnapshotDto,
  FieldQuestionDto,
  MediaSnapshotDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import { evidenceDisplayNames } from '#/media/identity-labels'
import {
  knownSources,
  operatorReading,
  readingLine,
  readingName,
  readingSource,
} from '#/operator/value-evidence'
import { examineRecords } from '#/processing/examine-fields'
import { mediaKindsOf } from '@invimport/contracts'
import { observationImage } from '#/media/images'
import { batchHref } from '#/navigation/batch-route'
import { color, space, type } from '#/theme/generated/tokens'
import {
  Button,
  Count,
  DebugDetails,
  Pill,
  SegmentedControl,
  SourceChip,
  linkTouchArea,
  Small,
  RegionChip,
  REGION_CHIP_HEIGHT,
} from '#/components/ui'
import { RegionStage } from '#/components/review/RegionStage'
import { Card, CardTitle, Muted, plural } from './ProcessingParts'
import { ProcessingSources } from './ProcessingSources'
import type { Save } from '#/components/review/records/draft'
import { useSentLots } from '#/records/sent-answers'
import { LotFields } from './LotFields'
import { ReadingMark } from '#/components/operator/ReadingMark'
import type { CaptureEdit } from '#/capture/types'
import { useDirtySources } from '#/operator/useDirtySources'
import { ReadingEdit } from './ReadingEdit'

type Observation = NonNullable<CaptureSnapshotDto['evidence_observations']>[number]
type Job = ProcessingSnapshotDto['jobs'][number]

/** Lots shown before "Show N more lots", which lists the rest with their fields. */
const LOTS_SHOWN = 5

function region(observation: Observation) {
  const r = observation.region
  return r.kind === 'lines'
    ? `lines ${r.from_line}–${r.to_line}`
    : `region ${r.x},${r.y} · ${r.width}×${r.height}`
}

function withCount(words: string, observation: Observation) {
  return observation.visible_count === null
    ? words
    : `${words} · ${observation.visible_count} visible`
}

/** The reading in full, with how many were visible. */
function readings(observation: Observation) {
  return withCount(readingLine(observation.readings), observation)
}

/** The same with long text cut, for a crop's description and a lot's list of members. */
function shortReadings(observation: Observation) {
  const name = readingName(observation.readings) || readingLine(observation.readings)
  return withCount(name, observation)
}

/** Each photo's file name and group, from the media snapshot when it has been read. */
function photoNames(media: MediaSnapshotDto | undefined) {
  const names = new Map<string, { name: string; group: string | null }>()
  if (!media) {
    return names
  }
  const display = evidenceDisplayNames(media.evidence, media.removed)
  for (const item of media.evidence) {
    const group = media.groups.find((candidate) => candidate.id === item.group_id)?.label ?? null
    for (const version of item.versions) {
      names.set(version.id, { name: display.get(item.id) ?? item.label, group })
    }
  }
  return names
}

/** A photo's request and how it stands; `refused` queued nothing, so asking again is a new one. */
export type SharperRequests = Record<
  string,
  { request: AgentRequest; state: 'sending' | 'unconfirmed' | 'refused' | 'sent'; problem?: string }
>

/** Asking the Examine lead session, through its chat, for a sharper photo. */
export interface SharperAsk {
  /** The lead session, while it takes messages. */
  recipient?: AgentRecipient
  /** Why asking waits, such as the read naming the lead session still landing. */
  reason?: string
  /** Whether that read is still current, asked at the press. */
  readyNow: () => boolean
  send: (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>
}

/** Sharper-photo requests by evidence version; every mounted view sees each update. */
export function createSharperRequestStore() {
  let current: SharperRequests = {}
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(version: string, entry: SharperRequests[string]) {
      current = { ...current, [version]: entry }
      listeners.forEach((listener) => listener())
    },
    clear(version: string) {
      const { [version]: _cleared, ...rest } = current
      current = rest
      listeners.forEach((listener) => listener())
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export type SharperRequestStore = ReturnType<typeof createSharperRequestStore>

/**
 * What the Examine lead session found: every region it read in each photo with the lot it
 * belongs to, then each lot with its observations, candidates and quantity basis.
 */
export function ExamineView({
  batch,
  lead,
  media,
  questionedLots = new Set(),
  edit,
  sharper,
  onDirtyChange,
  locked = false,
  requestStore,
  records,
  questions,
}: {
  batch: CaptureSnapshotDto
  lead: Job | undefined
  /** Names photos by file and group; without it they are numbered. */
  media?: MediaSnapshotDto
  /** Lots with an open question, which read "Question" rather than "Stable". */
  questionedLots?: ReadonlySet<string>
  /** Corrects a reading or region through the capture edit `kind: 'observation'`. */
  edit?: CaptureEdit
  /** Absent where sessions take no chat. */
  sharper?: SharperAsk
  /** Reports an unsaved correction to the navigation guard. */
  onDirtyChange?: (dirty: boolean) => void
  /** Another unsaved Processing draft would be lost when a correction reloads Processing. */
  locked?: boolean
  /** Outlives Processing's reload on each capture revision, so a retry keeps its key. */
  requestStore?: SharperRequestStore
  /** The batch's records, which say how each lot uses its values. */
  records?: readonly BatchRecordDto[]
  /** The lots' open field questions. */
  questions?: readonly FieldQuestionDto[]
}) {
  const [lens, setLens] = useState<'photo' | 'lot'>('photo')
  const [allLots, setAllLots] = useState(false)
  const sentLots = useSentLots(batch.id)
  const known = knownSources(batch)
  const mediaKinds = mediaKindsOf(media ?? { evidence: [] })
  const [editing, setEditing] = useState<string | null>(null)
  const [adjusting, setAdjusting] = useState<string | null>(null)
  // One correction at a time: saving reloads Processing, which would drop any other draft.
  const drafts = useDirtySources(onDirtyChange)
  const dirtyEditor = drafts.forSource
  const anyDirty = drafts.dirty

  const lockedFor = (editor: string) => locked || drafts.hasOtherSources(editor)

  const saveAnswer: Save = async (change, fieldBasis, after, replan, given) =>
    (await edit?.(change, after, fieldBasis, replan, given)) ?? true

  // Requests are kept per evidence version with their key and wording until confirmed, so a retry
  // resends exactly the same request, even after the photo's name arrives or Processing reloads.
  // A request outlives a reload mid-send, so its reply reaches whichever view is mounted then.
  const [ownStore] = useState(createSharperRequestStore)
  const store = requestStore ?? ownStore
  const requests = useSyncExternalStore(store.subscribe, store.get)
  const record = store.set
  const gate = useWriteGate()
  // The request last looked up for a photo that has gone, whose answer has no row of its own.
  const [lookedUp, setLookedUp] = useState<string | null>(null)
  // The last evidence seen per version, so a failed media read keeps an open region editor.
  const seenEvidence = useRef(new Map<string, NonNullable<typeof media>['evidence'][number]>())

  async function sendSharper(version: string, request: AgentRequest, receiptOnly?: boolean) {
    record(version, { request, state: 'sending' })
    const result = await attemptSend(() => sharper!.send(request, receiptOnly === true), {
      sentBefore: receiptOnly !== undefined,
      gate,
    })
    // One discarded while it was out stays gone.
    if (store.get()[version]?.request.key !== request.key) {
      return
    }
    if (result.outcome === 'saved') {
      record(version, { request, state: 'sent' })
    } else {
      record(version, { request, state: result.outcome, problem: result.problem })
    }
  }

  function askForSharper(version: string, name: string) {
    if (!sharper?.recipient || sharper.reason || !sharper.readyNow()) {
      return
    }
    void sendSharper(version, {
      ...sharper.recipient,
      key: crypto.randomUUID(),
      text: `Please ask for a sharper photo of “${name}”: its markings are hard to read.`,
    })
  }

  function retrySharper(version: string, request: AgentRequest) {
    const current = sharper!.readyNow() && sameRecipient(request, sharper!.recipient)
    void sendSharper(version, request, !current)
  }

  const observations = batch.evidence_observations.filter((item) => item.status === 'active')
  const lots = new Map(batch.lots.map((lot) => [lot.id, lot]))
  // Photos in the order their first observation was read.
  const photos = [...new Set(observations.map((item) => item.evidence_version_id))]
  const names = photoNames(media)
  // A lot that has lost its observations keeps its records, now stale, until it is retired.
  const examinedLots = new Set(
    (lead?.proposals ?? []).flatMap((proposal) =>
      examineRecords([proposal], proposal.value.subject_id, new Map()).length
        ? [proposal.value.subject_id]
        : [],
    ),
  )
  const formed = batch.lots.filter(
    (lot) => !lot.retired && (lot.evidence_observation_ids.length > 0 || examinedLots.has(lot.id)),
  )
  // A sent answer may be refused and reopen, so its lot shows wherever it comes in the list.
  const shownLots = formed.filter(
    (lot, index) => allLots || index < LOTS_SHOWN || sentLots.has(lot.id),
  )
  // Removed evidence takes its observations from the batch; their lots' records stay, now stale.
  // A request outlives its photo here, so it can still be resolved.
  const orphans = Object.entries(requests).filter(
    ([version, { state }]) =>
      !photos.includes(version) &&
      (state === 'unconfirmed' ||
        state === 'refused' ||
        (state === 'sent' && lookedUp === version)),
  )

  const orphaned =
    sharper &&
    orphans.map(([version, { request, state, problem }]) =>
      state === 'sent' ? (
        <QueuedRequest key={version} text={request.text} onDismiss={() => store.clear(version)} />
      ) : state === 'refused' ? (
        <RefusedRequest
          key={version}
          text={request.text}
          problem={problem ?? ''}
          onDismiss={() => store.clear(version)}
        />
      ) : (
        <UnconfirmedRequest
          key={version}
          text={request.text}
          problem={problem}
          onRetry={() => {
            setLookedUp(version)
            void sendSharper(version, request, true)
          }}
          onDiscard={() => store.clear(version)}
        />
      ),
    )
  if (!observations.length && !formed.length) {
    return orphaned?.length ? <>{orphaned}</> : null
  }
  const capture = batchHref(batch.id, { tab: 'capture' })

  const evidenceOf = (version: string) => {
    const live = media?.evidence.find((item) =>
      item.versions?.some((value) => value.id === version),
    )
    if (live) {
      seenEvidence.current.set(version, live)
    }
    return live ?? seenEvidence.current.get(version)
  }

  const crop = (observation: Observation) =>
    observation.region.kind === 'pixels' ? (
      <RegionChip
        image={observationImage(
          batch.id,
          { ...observation, region: observation.region },
          'thumbnail',
        )}
        alt={`Region: ${shortReadings(observation)}`}
        height={REGION_CHIP_HEIGHT.examine}
      />
    ) : null

  // How sure Examine was of a reading, or "You" for the operator's; both lenses show it.
  const readingMark = (observation: Observation) => {
    const source = readingSource(observation)
    return (
      <ReadingMark
        readings={observation.readings}
        operator={operatorReading(observation)}
        chip={
          <SourceChip
            {...source}
            field="Reading"
            value={readings(observation)}
            evidence={crop(observation) ?? `Document ${region(observation)}`}
            onOpen={() => {
              location.hash = capture
            }}
          />
        }
      />
    )
  }

  return (
    <>
      {orphaned}
      <Lens>
        <Muted>
          {plural(photos.length, 'file')} · {plural(observations.length, 'observation')} ·{' '}
          {plural(formed.length, 'lot')}
        </Muted>
        <SegmentedControl
          label="Examine lens"
          options={[
            { id: 'photo', label: 'By photo' },
            { id: 'lot', label: 'By lot' },
          ]}
          value={lens}
          onChange={(id) => {
            // Switching lens would unmount an unsaved correction.
            if (!anyDirty) {
              setLens(id as 'photo' | 'lot')
            }
          }}
        />
        {anyDirty && <Muted>Save or discard the correction first.</Muted>}
      </Lens>
      {lens === 'photo' && photos.length > 0 && (
        <Card aria-label="Regions by photo">
          <CardTitle>Regions by photo</CardTitle>
          {photos.map((version, index) => {
            const named = names.get(version)
            const shown = observations.filter((item) => item.evidence_version_id === version)
            // Retired predecessors keep observations but no longer count as lots fed.
            const fed = new Set(
              shown.flatMap((item) =>
                item.lot_id && lots.get(item.lot_id) && !lots.get(item.lot_id)!.retired
                  ? [item.lot_id]
                  : [],
              ),
            )
            return (
              <Photo key={version} aria-label={named?.name ?? `Photo ${index + 1}`}>
                <PhotoHead>
                  <b>{named?.name ?? `Photo ${index + 1}`}</b>
                  <Muted>
                    {/* Without the media read the group is unknown, so it is left out. */}
                    {named && `${named.group ?? 'Not in a group'} · `}
                    {plural(shown.length, 'observation')} · feeds {plural(fed.size, 'lot')}
                  </Muted>
                  <Button as="a" size="sm" variant="ghost" href={capture}>
                    Evidence in Capture
                  </Button>
                  {edit && (
                    <>
                      <Button
                        size="sm"
                        aria-pressed={editing === version}
                        disabled={anyDirty}
                        onClick={() => setEditing(editing === version ? null : version)}
                      >
                        Edit readings
                      </Button>
                      {evidenceOf(version) && (
                        <Button
                          size="sm"
                          aria-pressed={adjusting === version}
                          disabled={anyDirty}
                          onClick={() => setAdjusting(adjusting === version ? null : version)}
                        >
                          Adjust regions
                        </Button>
                      )}
                    </>
                  )}
                  {sharper?.recipient && requests[version]?.state !== 'unconfirmed' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={requests[version]?.state === 'sending'}
                      reasonDisplay="quiet"
                      disabledReason={sharper.reason}
                      onClick={() => askForSharper(version, named?.name ?? `Photo ${index + 1}`)}
                    >
                      Ask for a sharper photo
                    </Button>
                  )}
                </PhotoHead>
                {sharper && requests[version]?.state === 'unconfirmed' && (
                  <UnconfirmedRequest
                    text={requests[version].request.text}
                    problem={requests[version].problem}
                    onRetry={() => retrySharper(version, requests[version].request)}
                    onDiscard={() => store.clear(version)}
                  />
                )}
                {requests[version]?.state === 'refused' && (
                  <Small role="alert">{requests[version].problem}</Small>
                )}
                {requests[version]?.state === 'sent' && (
                  <Small role="status">Asked Examine for a sharper photo.</Small>
                )}
                {edit && adjusting === version && evidenceOf(version) && (
                  <RegionStage
                    batchId={batch.id}
                    evidence={evidenceOf(version)!}
                    label={named?.name ?? `Photo ${index + 1}`}
                    observations={observations}
                    // Saving waits for the media read, which checks the region's photo.
                    disabled={lockedFor('region') || !media}
                    save={edit}
                    onDirtyChange={dirtyEditor('region')}
                  />
                )}
                <List>
                  {shown.map((observation) => {
                    const lot = observation.lot_id ? lots.get(observation.lot_id) : undefined
                    return (
                      <li key={observation.id}>
                        {crop(observation)}
                        <Reading>
                          <span>{readings(observation)}</span>
                          {observation.operator_edited && observation.origin !== 'operator' && (
                            <Pill status="edited">Corrected by you</Pill>
                          )}
                          {edit && editing === version && (
                            <ReadingEdit
                              observation={observation}
                              save={edit}
                              locked={lockedFor(`reading:${observation.id}`)}
                              onDirty={dirtyEditor(`reading:${observation.id}`)}
                            />
                          )}
                          {readingMark(observation)}
                          <DebugDetails
                            label="Region"
                            rows={[{ label: 'Region', value: region(observation) }]}
                          />
                        </Reading>
                        {lot ? (
                          <a
                            href={batchHref(batch.id, {
                              tab: 'review',
                              view: 'lots',
                              lotId: lot.id,
                            })}
                          >
                            {lot.label}
                          </a>
                        ) : (
                          <Pill tone="outline" glyph="">
                            No lot
                          </Pill>
                        )}
                      </li>
                    )
                  })}
                </List>
              </Photo>
            )
          })}
        </Card>
      )}
      <Card aria-label="Lots formed">
        <FormedHead>
          <CardTitle>Lots formed</CardTitle>
          <Count value={formed.length} />
          <Button as="a" size="sm" href={batchHref(batch.id, { tab: 'review', view: 'map' })}>
            Open the map
          </Button>
        </FormedHead>
        {shownLots.map((lot) => {
          const examined = examineRecords(lead?.proposals ?? [], lot.id, mediaKinds)
          // The field list stands for every record of its kind: older ones are superseded, and
          // the session history keeps them. A kind it doesn't show keeps its summary line.
          const shown = new Set<string>(
            examined.map((record) =>
              record.kind === 'identity' ? 'examine-identity/2' : 'examine-facts/1',
            ),
          )
          const candidates = (lead?.proposals ?? []).filter(
            (proposal) =>
              proposal.value.subject_id === lot.id && !shown.has(proposal.value.schema_version),
          )
          const members = observations.filter((item) => item.lot_id === lot.id)
          return (
            <LotBlock key={lot.id} aria-label={`Lot ${lot.label}`}>
              <LotHead>
                <strong>
                  <a href={batchHref(batch.id, { tab: 'review', view: 'lots', lotId: lot.id })}>
                    {lot.label}
                  </a>
                </strong>
                <Muted>
                  {plural(members.length, 'observation')}
                  {members.length > 0 &&
                    `: ${members
                      .map(
                        (item) => names.get(item.evidence_version_id)?.name ?? shortReadings(item),
                      )
                      .join(', ')}`}
                </Muted>
                <Pills>
                  {lot.origin === 'agent' &&
                    (lot.operator_edited ? (
                      <Pill tone="neutral">Edited</Pill>
                    ) : (
                      <Pill status="new">New</Pill>
                    ))}
                  {lot.reexamine && <Pill status="warning">Re-examine</Pill>}
                  {questionedLots.has(lot.id) ? (
                    <Pill status="needs-answer">Question</Pill>
                  ) : (
                    <Pill tone="ok">Stable</Pill>
                  )}
                </Pills>
              </LotHead>
              {lot.estimated_quantity && (
                <Muted>
                  Estimated {lot.estimated_quantity} · {lot.quantity_basis}
                </Muted>
              )}
              <List>
                {members.map((observation) => (
                  <li key={observation.id}>
                    {crop(observation)}
                    <Reading>
                      <span>{readings(observation)}</span>
                      {readingMark(observation)}
                    </Reading>
                  </li>
                ))}
              </List>
              <LotFields
                known={known}
                records={examined}
                review={{
                  batch,
                  lotId: lot.id,
                  records,
                  questions,
                  save: saveAnswer,
                  // One draft at a time, as saving any of them reloads Processing.
                  lockedFor: (source) => !edit || lockedFor(`answer:${lot.id}:${source}`),
                  reportFor: (source) => dirtyEditor(`answer:${lot.id}:${source}`),
                }}
              />
              {candidates.map((proposal) => (
                <Candidate key={proposal.id}>
                  <span>
                    <strong>Candidate:</strong> {proposal.value.summary}{' '}
                    {proposal.currentness?.state === 'stale' && <Pill tone="warn">Stale</Pill>}
                    {proposal.currentness?.state === 'provisional' && (
                      <Pill tone="neutral">Question open</Pill>
                    )}
                  </span>
                  <ProcessingSources proposal={proposal.value} />
                </Candidate>
              ))}
            </LotBlock>
          )
        })}
        {shownLots.length < formed.length && (
          <Button size="sm" variant="ghost" onClick={() => setAllLots(true)}>
            Show {plural(formed.length - shownLots.length, 'more lot')}
          </Button>
        )}
      </Card>
    </>
  )
}

const Lens = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
`

const Photo = styled.section`
  display: grid;
  gap: ${space[3]};
  padding: ${space[4]} 0;
  border-top: 1px solid ${color.line};
  &:first-of-type {
    border-top: 0;
  }
`

const PhotoHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[2]} ${space[4]};
  > :last-child {
    margin-left: auto;
  }
`

const List = styled.ul`
  display: grid;
  gap: ${space[4]};
  margin: ${space[2]} 0 ${space[4]};
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: ${space[4]};
    min-width: 0;
  }
  a {
    color: ${color.accent};
    ${linkTouchArea}
  }
`

const Reading = styled.span`
  display: grid;
  justify-items: start;
  gap: ${space[2]};
  /* Wraps below a wide chip rather than squeezing beside it. */
  flex: 1 1 14rem;
  min-width: 0;
  overflow-wrap: anywhere;
  summary {
    ${type.small}
    color: ${color.muted};
  }
`

const FormedHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  ${CardTitle} {
    margin: 0;
  }
  > :last-child {
    margin-left: auto;
  }
`

const LotBlock = styled.section`
  display: grid;
  justify-items: start;
  gap: ${space[2]};
  padding: ${space[4]} 0;
  border-top: 1px solid ${color.line};
  a {
    color: ${color.fg};
    ${linkTouchArea}
  }
`

const LotHead = styled.div`
  overflow-wrap: anywhere;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[2]} ${space[4]};
  width: 100%;
`

const Pills = styled.span`
  display: inline-flex;
  gap: ${space[2]};
  margin-left: auto;
`

const Candidate = styled.div`
  display: grid;
  gap: ${space[2]};
`
