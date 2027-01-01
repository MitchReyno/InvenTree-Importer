import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import styled from 'styled-components'
import {
  VisuallyHidden,
  media,
  Banner,
  Button,
  HelpButton,
  PageStack,
  Pill,
  raisedOnField,
  Skeleton,
  Small,
  StandingNote,
} from '#/components/ui'
import { ChoicePicker } from '#/forms'
import { ReviewMapSkeleton } from './ReviewMapSkeleton'
import type { CaptureSnapshotDto, MediaSnapshotDto } from '@invimport/contracts'
import { RegionStage } from './RegionStage'
import { drawnRegionNames, reviewMap, type MapEdge } from '#/operator/review-map'
import { joinNames } from '#/media/removal'
import { isSameItem } from '#/operator/region-ask'
import { regionChanged, regionPlace, useRegionChoice } from '#/operator/useRegionChoice'
import { useShownRegions, type ShownRegion } from '#/operator/useShownRegions'
import { worstStanding, type Standing } from '#/queries/standing'
import { color, radius, size, space, type, typeVar, zIndex } from '#/theme/generated/tokens'
import type { CaptureEdit } from '#/capture/types'

type Props = {
  batch: CaptureSnapshotDto
  /** Undefined while the media read is unavailable. */
  evidence: MediaSnapshotDto['evidence'] | undefined
  /** How the evidence stands, and so what the map says of it. */
  standing: Standing
  /** Deleted files, so names are numbered as Capture numbers them. */
  removed?: MediaSnapshotDto['removed']
  retiredLotIds: ReadonlySet<string>
  /** Each lot's direct predecessors, whose evidence its successors inherit. */
  predecessors?: ReadonlyMap<string, readonly string[]>
  disabled: boolean
  link: (evidenceId: string, lotId: string, linked: boolean) => Promise<unknown>
  newLotFrom: (evidenceId: string, label: string) => Promise<void>
  /** Moves a region's observation to another lot, or out of any (`observation_move`). */
  moveRegion?: (region: ShownRegion, lotId: string | null) => Promise<unknown>
  newLotFromRegion?: (region: ShownRegion, label: string) => Promise<void>
  /** Marks a region as the same physical item as another of its lot, or clears the mark. */
  markSameItem?: (region: ShownRegion, sameAs: ShownRegion | null) => Promise<unknown>
  /** Adjusts or adds a region on the selected photo (the capture edit `kind: 'observation'`). */
  editRegion?: CaptureEdit
  onRegionDirtyChange?: (dirty: boolean) => void
  /** An unsaved region draft holds the selected photo until it is saved or discarded. */
  selectionLocked?: boolean
  /** Counts discards of the batch's local edits. */
  discarded?: number
  /** Opens the existing split or merge command; absent where restructuring is unavailable. */
  openRestructure?: (kind: 'split' | 'merge' | 'move', lotIds: string[]) => void
  /** Lots already added to inventory, which cannot be restructured. */
  approvedLotIds: ReadonlySet<string>
  /** Locks split, merge and move until the latest operator review is read. */
  restructureUnavailable?: boolean
  /** How that review stands while it is unread: the lot history it gives can change any count. */
  lineageStanding?: Standing
  loading: boolean
  /** Drawn at the foot of the Lots column, e.g. the Tell Examine composer. */
  aside?: ReactNode
}

const MAX_MERGE_LOTS = 10
/* literal-allowed: the canvas's connector gutter */
const CONNECTOR_GUTTER = '140px'

const MAP_LEGEND =
  "Solid: the file shows the lot. Dotted: a document line, the lot's shared Part or an earlier lot supports it. Choose a file to highlight its links."

/** How the evidence became lots, with the direct edits that change it. */
export function ReviewMap({
  batch,
  evidence,
  standing,
  removed,
  retiredLotIds,
  predecessors,
  disabled,
  link,
  newLotFrom,
  moveRegion,
  newLotFromRegion,
  markSameItem,
  editRegion,
  onRegionDirtyChange,
  selectionLocked = false,
  discarded = 0,
  openRestructure,
  approvedLotIds,
  restructureUnavailable = false,
  lineageStanding = 'updating',
  loading,
  aside,
}: Props) {
  const [targets, setTargets] = useState<Record<string, string>>({})
  const [merging, setMerging] = useState<string[]>([])
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  // The batch may name a restored photo's region before the media read does. Until it is drawn, no
  // region of its group can be moved or marked.
  const regionOf = useShownRegions(batch.evidence_observations, drawnRegionNames(batch, evidence))
  const paths = useConnectorPaths(canvas, { batch, evidence, retiredLotIds, predecessors })

  if (loading) {
    // The page's own layout, so the columns and Tell Examine stay where the map draws them.
    return (
      <MapShell
        canvas={canvas}
        aside={aside}
        ready
        notice={<VisuallyHidden role="status">Loading</VisuallyHidden>}
        title={<Skeleton width="30%" height={space[9]} />}
        evidence={
          <Column aria-hidden="true">
            <ReviewMapSkeleton />
          </Column>
        }
        lots={
          <div aria-hidden="true">
            <ReviewMapSkeleton />
          </div>
        }
      />
    )
  }
  if (!evidence) {
    return (
      <MapShell
        canvas={canvas}
        aside={aside}
        notice={
          <Banner tone="bad">
            Evidence is unavailable, so the map cannot be drawn. Each lot&apos;s evidence is still
            in Lots.
          </Banner>
        }
      />
    )
  }

  const map = reviewMap(batch, evidence, retiredLotIds, predecessors, removed)
  const fileLabel = new Map(map.files.map((file) => [file.id, file.label]))
  const regions = map.files.flatMap((file) =>
    file.regions.map((region) => ({ ...region, file: file.label })),
  )

  const placeOf = (id: string) => regionPlace(batch.evidence_observations, id)

  const lotLabel = new Map(map.lots.map((lot) => [lot.id, lot.label]))
  // A merge or split retires lots; only active, unadded lots stay chosen.
  const chosen = merging.filter((id) => lotLabel.has(id) && !approvedLotIds.has(id))
  const restructureLocked = disabled || restructureUnavailable

  // Lots a file can still be linked to directly; a choice that has since left the list is no choice.
  const linkOptions = (file: (typeof map.files)[number]) =>
    map.lots.filter(
      (lot) => !file.links.some((item) => item.lotId === lot.id && item.via === 'direct'),
    )

  const targetFor = (file: (typeof map.files)[number]) => {
    const chosenLot = targets[file.id]
    return chosenLot && linkOptions(file).some((lot) => lot.id === chosenLot) ? chosenLot : ''
  }

  // Until the latest review is read, a retired lot's files may already be inherited by its successors.
  const lineagePending = restructureUnavailable && retiredLotIds.size > 0
  const fromRetired = new Set(
    evidence
      .filter((file) => file.linked_subject_ids.some((id) => retiredLotIds.has(id)))
      .map((file) => file.id),
  )

  const pending = map.files.filter(
    (file) => file.unused && lineagePending && fromRetired.has(file.id),
  )
  const unusedCount = map.files.filter((file) => file.unused).length - pending.length
  const singleObservation = map.lots.filter(
    (lot) => lot.singleSource && lot.observations > 0,
  ).length
  const singleFile = map.lots.filter((lot) => lot.singleSource && lot.observations === 0).length
  const edges = map.files.flatMap((file) =>
    file.edges.map((edge) => ({ ...edge, fileId: file.id })),
  )

  return (
    <MapShell
      canvas={canvas}
      aside={aside}
      ready
      title={
        <>
          <TitleRow>
            <DiagramTitle>How photos became lots</DiagramTitle>
            <HelpButton label="How to read the map" explanation={MAP_LEGEND} />
            <StandingNote
              standing={lineagePending ? worstStanding([standing, lineageStanding]) : standing}
            />
            {unusedCount > 0 && (
              <Pill status="warning">
                {unusedCount} {unusedCount === 1 ? 'file' : 'files'} in no lot
              </Pill>
            )}
            {singleObservation > 0 && (
              <Pill status="warning">
                {singleObservation} {singleObservation === 1 ? 'lot' : 'lots'} on a single
                observation
              </Pill>
            )}
            {singleFile > 0 && (
              <Pill status="warning">
                {singleFile} {singleFile === 1 ? 'lot' : 'lots'} on a single file
              </Pill>
            )}
          </TitleRow>
          {editRegion && selectedFile && evidence.find((file) => file.id === selectedFile) && (
            <RegionStage
              // A discard of the batch's local edits drops the region draft too.
              key={`${selectedFile}:${discarded}`}
              batch={batch}
              evidence={evidence.find((file) => file.id === selectedFile)!}
              label={fileLabel.get(selectedFile) ?? 'Selected file'}
              disabled={disabled}
              save={editRegion}
              onDirtyChange={onRegionDirtyChange}
            />
          )}
        </>
      }
      evidence={
        <Column aria-labelledby="map-evidence">
          <Title id="map-evidence">Evidence</Title>
          <Rows>
            {map.files.map((file, index) => (
              <li
                key={file.id}
                aria-label={file.label}
                data-selected={selectedFile === file.id || undefined}
                data-unused={file.unused || undefined}
              >
                <Head data-file-anchor={file.id}>
                  <FileToggle
                    type="button"
                    aria-pressed={selectedFile === file.id}
                    disabled={selectionLocked}
                    aria-label={`Show links for ${file.label}`}
                    onClick={() => setSelectedFile(selectedFile === file.id ? null : file.id)}
                  >
                    <Number>{index + 1}</Number>
                    <strong>{file.label}</strong>
                  </FileToggle>
                  {file.unused && (
                    <Pill tone="warn">
                      {pending.includes(file) ? 'No lot yet · checking history' : 'Used by no lot'}
                    </Pill>
                  )}
                </Head>
                {file.links.length > 0 && (
                  <Links>
                    Supports:
                    {file.links.map(({ lotId, via }) => (
                      <Chip key={lotId}>
                        {lotLabel.get(lotId)}
                        {via !== 'direct' ? (
                          <Muted>{via === 'part' ? ' via shared Part' : ' via earlier lot'}</Muted>
                        ) : (
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`Unlink ${lotLabel.get(lotId)} from ${file.label}`}
                            onClick={() => void link(file.id, lotId, false)}
                          >
                            ×
                          </button>
                        )}
                      </Chip>
                    ))}
                  </Links>
                )}
                {file.regions.length > 0 && (
                  <Regions aria-label={`Regions of ${file.label}`}>
                    {file.regions.map((region) => {
                      const shown = regionOf(region.id)
                      return (
                        <li key={region.id}>
                          <span>
                            {region.name}
                            {shown?.describedBy && (
                              <Muted id={shown.noteId}>
                                {' '}
                                · same item as {joinNames(shown.others)}
                              </Muted>
                            )}{' '}
                            <span aria-hidden="true">→</span>
                            {region.lotId && <VisuallyHidden> supports</VisuallyHidden>}{' '}
                            {region.lotId ? lotLabel.get(region.lotId) : <Muted>no lot</Muted>}
                          </span>
                          {/* A pair in no lot is offered only its way apart. */}
                          {markSameItem && (region.lotId || region.sameItemAs) && (
                            <SameItem
                              region={region}
                              others={regions.filter(
                                (other) =>
                                  other.lotId === region.lotId &&
                                  other.id !== region.id &&
                                  !other.sameItemAs &&
                                  regionOf(other.id),
                              )}
                              disabled={disabled || !shown}
                              describedBy={shown?.describedBy}
                              placeOf={placeOf}
                              isSameItem={(other) =>
                                isSameItem(batch.evidence_observations, region.id, other)
                              }
                              mark={async (sameAs) => {
                                const other = sameAs === null ? null : regionOf(sameAs)
                                // Not saved, so the choice is kept.
                                return shown && (other || sameAs === null)
                                  ? markSameItem(shown, other)
                                  : false
                              }}
                            />
                          )}
                          {moveRegion && (
                            <RegionMove
                              region={region}
                              shown={shown}
                              lots={map.lots}
                              disabled={disabled}
                              placeOf={placeOf}
                              move={moveRegion}
                              newLot={newLotFromRegion}
                            />
                          )}
                        </li>
                      )
                    })}
                  </Regions>
                )}
                <Controls>
                  <LinkPicker
                    label={`Link ${file.label} to a lot`}
                    clearable
                    labelHidden
                    menuInLayer
                    compact
                    noun="lots"
                    placeholder="Link to a lot…"
                    choices={linkOptions(file).map((lot) => ({ value: lot.id, label: lot.label }))}
                    value={targetFor(file)}
                    disabled={disabled}
                    onChange={(value) => setTargets({ ...targets, [file.id]: value })}
                  />
                  <Button
                    size="sm"
                    disabled={disabled || !targetFor(file)}
                    onClick={() => void link(file.id, targetFor(file), true)}
                  >
                    Link
                  </Button>
                  {file.unused && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled || (lineagePending && fromRetired.has(file.id))}
                      aria-label={`New lot from this: ${file.label}`}
                      onClick={() => void newLotFrom(file.id, file.label)}
                    >
                      New lot from this
                    </Button>
                  )}
                </Controls>
              </li>
            ))}
          </Rows>
        </Column>
      }
      lots={
        <>
          <Rows>
            {map.lots.map((lot) => (
              <li
                key={lot.id}
                aria-label={lot.label}
                data-selected={
                  (selectedFile !== null &&
                    map.files.find((file) => file.id === selectedFile)?.lotIds.includes(lot.id)) ||
                  undefined
                }
              >
                <Head data-lot-anchor={lot.id}>
                  {openRestructure && (
                    <CheckHit>
                      <input
                        type="checkbox"
                        aria-label={`Choose ${lot.label} to merge or move`}
                        checked={chosen.includes(lot.id)}
                        disabled={restructureLocked || approvedLotIds.has(lot.id)}
                        onChange={() =>
                          setMerging(
                            merging.includes(lot.id)
                              ? merging.filter((id) => id !== lot.id)
                              : [...merging, lot.id],
                          )
                        }
                      />
                    </CheckHit>
                  )}
                  <strong>{lot.label}</strong>
                  {lot.observations > 0 && <Muted>· {lot.observations} obs.</Muted>}
                  {lot.counted !== null && (
                    <Muted>
                      · {lot.counted} counted
                      {lot.seenAgain > 0 && ` · ${lot.seenAgain} seen twice`}
                    </Muted>
                  )}
                  {lot.singleSource &&
                    (lot.observations > 0 ? (
                      <Pill status="warning">1 obs.</Pill>
                    ) : (
                      <Pill status="warning">Rests on one file</Pill>
                    ))}
                  {lot.fileIds.length === 0 && (
                    <Pill tone="warn">
                      {lineagePending ? 'No evidence yet · checking history' : 'No evidence'}
                    </Pill>
                  )}
                </Head>
                {lot.fileIds.length > 0 && (
                  <Muted>From: {lot.fileIds.map((id) => fileLabel.get(id)).join(', ')}</Muted>
                )}
                {openRestructure && (
                  <Controls>
                    <Button
                      size="sm"
                      disabled={restructureLocked || approvedLotIds.has(lot.id)}
                      aria-label={`Split ${lot.label}`}
                      onClick={() => openRestructure('split', [lot.id])}
                    >
                      Split
                    </Button>
                  </Controls>
                )}
              </li>
            ))}
          </Rows>
          {openRestructure && restructureUnavailable && (
            <Muted role="status">
              Split, merge and move, and evidence inherited through them, wait for the latest review
              to load.
            </Muted>
          )}
          {openRestructure && (
            <Fix role="group" aria-labelledby="map-fix">
              <FixTitle id="map-fix">Fix lots directly</FixTitle>
              <Button
                size="sm"
                disabled={restructureLocked || chosen.length < 2 || chosen.length > MAX_MERGE_LOTS}
                onClick={() => openRestructure('merge', chosen)}
              >
                Merge {chosen.length} lots
              </Button>
              <Button
                size="sm"
                disabled={restructureLocked || chosen.length < 1 || chosen.length > MAX_MERGE_LOTS}
                onClick={() => openRestructure('move', chosen)}
              >
                Move {chosen.length} {chosen.length === 1 ? 'lot' : 'lots'} to a Part proposal
              </Button>
            </Fix>
          )}
        </>
      }
      drawing={
        <Drawing aria-hidden="true">
          {edges.map((edge) => (
            <Connector
              key={`${edge.fileId}:${edge.lotId}`}
              edge={edge}
              d={paths[`${edge.fileId}:${edge.lotId}`]}
              selected={edge.fileId === selectedFile}
            />
          ))}
        </Drawing>
      }
    />
  )
}

/** Moves one region to another lot, or makes a new lot from it. */
function RegionMove({
  region,
  shown,
  lots,
  disabled,
  placeOf,
  move,
  newLot,
}: {
  region: { id: string; label: string; name: string; lotId: string | null }
  /** Absent while a region of its group isn't drawn, when it can't be moved. */
  shown: ShownRegion | null
  lots: { id: string; label: string }[]
  disabled: boolean
  placeOf: (observationId: string) => string
  move: (region: ShownRegion, lotId: string | null) => Promise<unknown>
  newLot?: (region: ShownRegion, label: string) => Promise<void>
}) {
  const choice = useRegionChoice(
    () => placeOf(region.id),
    (value) => value === (region.lotId ?? 'none'),
  )
  const chosen = choice.value
  const targets = lots.filter((lot) => lot.id !== region.lotId)
  // A lot that is no longer offered, such as a retired one, is not kept.
  const target =
    (chosen === 'none' && region.lotId !== null) || targets.some((lot) => lot.id === chosen)
      ? chosen
      : ''
  return (
    <Controls>
      <LinkPicker
        label={`Move ${region.name} to`}
        clearable
        labelHidden
        menuInLayer
        compact
        noun="lots"
        placeholder="Move to a lot…"
        choices={[
          ...targets.map((lot) => ({ value: lot.id, label: lot.label })),
          ...(region.lotId !== null ? [{ value: 'none', label: 'No lot' }] : []),
        ]}
        value={target}
        disabled={disabled || !shown}
        describedBy={shown?.describedBy}
        onChange={choice.choose}
      />
      <Button
        size="sm"
        disabled={disabled || !shown || !target}
        aria-label={`Move ${region.name}`}
        aria-describedby={shown?.describedBy}
        onClick={() =>
          shown && void choice.send(() => move(shown, target === 'none' ? null : target))
        }
      >
        Move
      </Button>
      {newLot && (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !shown}
          aria-label={`New lot from region: ${region.name}`}
          aria-describedby={shown?.describedBy}
          onClick={() => shown && void newLot(shown, region.label)}
        >
          New lot from this
        </Button>
      )}
      {choice.dropped && <Small role="status">{regionChanged(region.name)}</Small>}
    </Controls>
  )
}

/** "Same item as…": one bag photographed twice counts once in its lot. */
function SameItem({
  region,
  others,
  disabled,
  describedBy,
  placeOf,
  isSameItem,
  mark,
}: {
  region: { id: string; name: string; sameItemAs?: string }
  others: { id: string; name: string; file: string }[]
  disabled: boolean
  /** The text naming what the region is the same item as, for the control that ends it. */
  describedBy: string | undefined
  placeOf: (observationId: string) => string
  isSameItem: (other: string) => boolean
  mark: (sameAs: string | null) => Promise<unknown>
}) {
  // Marking joins both regions' groups, so the choice is about both.
  const choice = useRegionChoice((other) => `${placeOf(region.id)} ${placeOf(other)}`, isSameItem)
  const chosen = choice.value
  if (region.sameItemAs) {
    return (
      <Controls>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          aria-label={`${region.name} is not the same item`}
          aria-describedby={describedBy}
          onClick={() => void mark(null)}
        >
          Not the same item
        </Button>
      </Controls>
    )
  }
  if (!others.length) {
    return null
  }
  const target = others.some((other) => other.id === chosen) ? chosen : ''
  return (
    <Controls>
      <LinkPicker
        label={`${region.name} is the same item as`}
        clearable
        labelHidden
        menuInLayer
        compact
        noun="regions"
        placeholder="Same item as…"
        choices={others.map((other) => ({
          value: other.id,
          label: `${other.name} · ${other.file}`,
        }))}
        value={target}
        disabled={disabled}
        onChange={choice.choose}
      />
      <Button
        size="sm"
        disabled={disabled || !target}
        aria-label={`Mark ${region.name} as the same item`}
        onClick={() => void choice.send(() => mark(target))}
      >
        Mark
      </Button>
      {choice.dropped && (
        <Small role="status">{regionChanged('This region or the other one')}</Small>
      )}
    </Controls>
  )
}

/**
 * The Map's frame in every state. Tell Examine (`aside`) keeps one place at the foot of the Lots
 * column, so loading finishing never remounts it mid-send.
 */
function MapShell({
  canvas,
  aside,
  ready = false,
  notice,
  title,
  evidence,
  lots,
  drawing,
}: {
  canvas: React.RefObject<HTMLDivElement | null>
  aside: ReactNode
  ready?: boolean
  notice?: ReactNode
  title?: ReactNode
  evidence?: ReactNode
  lots?: ReactNode
  drawing?: ReactNode
}) {
  return (
    <Diagram>
      {notice}
      {title}
      <Scroller>
        <Layout ref={canvas} data-ready={ready || undefined}>
          {evidence}
          <Column aria-labelledby="map-lots">
            <Title id="map-lots">Lots</Title>
            {lots}
            {aside}
          </Column>
          {drawing}
        </Layout>
      </Scroller>
    </Diagram>
  )
}

/** One decorative curve from a file card to a lot card; the cards say the same in words. */
function Connector({
  edge,
  d,
  selected,
}: {
  edge: MapEdge
  d: string | undefined
  selected: boolean
}) {
  return (
    <path
      d={d ?? 'M0 0'}
      data-style={edge.style}
      data-selected={selected || undefined}
      fill="none"
      style={{
        stroke: selected ? color.accent : color.lineStrong,
        strokeWidth: selected ? 2 : 1.5,
        strokeDasharray: edge.style === 'dotted' ? '2 4' : undefined,
      }}
    />
  )
}

function samePaths(left: Record<string, string>, right: Record<string, string>) {
  const keys = Object.keys(right)
  return keys.length === Object.keys(left).length && keys.every((key) => left[key] === right[key])
}

/** What adds or removes cards; a card that only grows or shrinks is caught by the observer. */
type ConnectorLayout = Pick<Props, 'batch' | 'evidence' | 'retiredLotIds' | 'predecessors'>

/** Measures each card's heading after layout and on resize, and curves between the two. */
function useConnectorPaths(
  canvas: React.RefObject<HTMLDivElement | null>,
  { batch, evidence, retiredLotIds, predecessors }: ConnectorLayout,
) {
  const [paths, setPaths] = useState<Record<string, string>>({})
  useLayoutEffect(() => {
    const root = canvas.current
    if (!root) {
      return
    }

    const measure = () => {
      const origin = root.getBoundingClientRect()
      const next: Record<string, string> = {}
      root.querySelectorAll<HTMLElement>('[data-file-anchor]').forEach((fileHead) => {
        const from = fileHead.getBoundingClientRect()
        const fileId = fileHead.dataset.fileAnchor!
        root.querySelectorAll<HTMLElement>('[data-lot-anchor]').forEach((lotHead) => {
          const to = lotHead.getBoundingClientRect()
          const x1 = from.right - origin.left
          const y1 = from.top + from.height / 2 - origin.top
          const x2 = to.left - origin.left
          const y2 = to.top + to.height / 2 - origin.top
          const bend = Math.max((x2 - x1) / 2, 0)
          next[`${fileId}:${lotHead.dataset.lotAnchor}`] =
            `M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
        })
      })
      // An unchanged layout keeps the same paths, so measuring again costs no extra render.
      setPaths((previous) => (samePaths(previous, next) ? previous : next))
    }

    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(root)
    // The grid aligns columns to the start, so a growing card resizes its column, not the root.
    root.querySelectorAll(':scope > section').forEach((column) => observer?.observe(column))
    return () => observer?.disconnect()
  }, [canvas, batch, evidence, retiredLotIds, predecessors])
  return paths
}

/** The map's notice, title and diagram are the page's top-level sections. */
const Diagram = styled(PageStack)``

const TitleRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]} ${space[4]};
`

const DiagramTitle = styled.h2`
  margin: 0;
  ${type.h2}
`

/** At phone width the diagram keeps its three columns and scrolls sideways. */
const Scroller = styled.div`
  overflow-x: auto;
`

/** Evidence, a gutter the connectors cross, and lots. */
const Layout = styled.div`
  position: relative;
  display: grid;
  align-items: start;
  &[data-ready] {
    grid-template-columns: minmax(260px, 1fr) ${CONNECTOR_GUTTER} minmax(260px, 1fr);
    /* literal-allowed: two 260px columns and the connector gutter */
    min-width: 660px;
  }
  &[data-ready] > section:last-of-type {
    grid-column: 3;
  }
`

const Drawing = styled.svg`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
`

const FileToggle = styled.button`
  display: inline-flex;
  align-items: center;
  gap: ${space[4]};
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  &:hover strong {
    text-decoration: underline;
  }
  ${media.compact} {
    min-height: ${size.touch};
  }
`

const Column = styled.section`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
  padding: ${space[7]} ${space[8]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
`

const Title = styled.h2`
  margin: 0;
  ${type.label}
  color: ${color.muted};
`

const Rows = styled.ul`
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
  gap: ${space[4]};
  > li {
    display: grid;
    gap: ${space[3]};
    padding: ${space[5]} ${space[6]};
    border: 1px solid ${color.line};
    border-radius: ${radius.btn};
    background: ${color.surface};
    position: relative;
    z-index: ${zIndex.raised};
  }
  > li[data-unused] {
    border-style: dashed;
    border-color: ${color.warn};
  }
  > li[data-selected] {
    border-color: ${color.accent};
    background: ${color.accentWeak};
    /* Clears the unlink button's 44px hit area off the controls below it. */
    ${media.compact} {
      gap: ${space[5]};
    }
  }
`

/** The file's place in the list, so a region or lot can name it by number. */
const Number = styled.span`
  display: inline-grid;
  place-items: center;
  min-width: ${space[10]};
  height: ${space[10]};
  padding: 0 ${space[2]};
  border-radius: ${radius.pill};
  background: ${color.fg};
  color: ${color.bg};
  font-size: ${typeVar.small.size};
  font-weight: ${typeVar.bodyStrong.weight};
`

/** A checkbox's clickable area, 44px square below 760px. */
const CheckHit = styled.label`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  ${media.compact} {
    min-width: ${size.touch};
    min-height: ${size.touch};
    margin: calc((${space[10]} - ${size.touch}) / 2) 0;
  }
`

/** Shares the row with the small Link button beside it. */
const LinkPicker = styled(ChoicePicker)`
  flex: 1 1 160px;
  min-width: 0;
`

const Fix = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
`

const FixTitle = styled.span`
  flex-basis: 100%;
  ${type.label}
  color: ${color.muted};
`

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`

const Links = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Chip = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${space[2]};
  padding: 1px ${space[4]};
  border-radius: ${radius.pill};
  background: ${color.surface2};
  color: ${color.fg};
  button {
    display: inline-grid;
    place-items: center;
    min-width: ${space[12]};
    min-height: ${space[12]};
    border: 0;
    border-radius: ${radius.pill};
    background: none;
    color: ${color.muted};
    cursor: pointer;
  }
  button:hover {
    background: ${color.line};
    color: ${color.fg};
  }
  /* A 44px hit area around the 24px glyph, without growing the chip. */
  ${media.compact} {
    button {
      position: relative;
    }
    button::after {
      content: '';
      position: absolute;
      inset: calc((${space[12]} - ${size.touch}) / 2);
    }
  }
`

const Controls = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`

const Regions = styled.ul`
  display: grid;
  gap: ${space[3]};
  margin: 0;
  padding-left: ${space[8]};
`
const Muted = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
