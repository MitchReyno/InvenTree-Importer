import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import styled from 'styled-components'
import type {
  CaptureSnapshotDto,
  LotRoundDto,
  ManualPreviewDto,
  ManualWorkspaceDto,
  PreparationNodeDto,
  PreparationTreeDto,
} from '@invimport/contracts'
import {
  byType,
  categoryTree,
  issuesToSettle,
  leftOutLots,
  locationTree,
  nodeLines,
  onRecord,
  overridingLocation,
  previewNodes,
  readyLotIds,
  STATE_LABELS,
  summary,
  withTicks,
} from '#/changes/model'
import { draftIdOf, withCatalogueDetails } from '#/changes/catalogue-rows'
import { MAX_SELECTED_LOTS, type ListRead } from '#/manual/types'
import { batchHref } from '#/navigation/batch-route'
import { reviewHash } from '#/operator/review-model'
import { draftHref } from '#/records/catalogue-drafts'
import { serverQueryKey } from '#/queries/scope'
import { color, radius, size, space } from '#/theme/generated/tokens'
import {
  Banner,
  ChangeSummary,
  DebugDetails,
  SegmentedControl,
  StickyFooter,
  TargetChip,
  Heading,
  Link,
  Panel,
  Paragraph,
  Pill,
  ReadState,
  Skeleton,
  Small,
  RecordStatePill,
  PhotoStage,
  media,
} from '#/components/ui'
import { ChoicePicker, HeldCheckbox } from '#/forms'
import { notAddedReason, stoppedBy, stopsAgain } from '#/changes/round-words'
import { ApprovalCheck } from '#/components/review/ApprovalCheck'
import { CommandButton } from './CommandButton'
import { PlannedOrder } from './PlannedOrder'
import { PlannedArchive } from './PlannedArchive'
import { PlannedProvenanceFiles } from './PlannedProvenanceFiles'
import { PreparationTreeView } from './PreparationTreeView'
import { keptChoices, shownChoices, type OrderChoices } from '#/changes/order-choices'
import { lotCrops } from '#/processing/proposed-lots'
import { tileFit } from '#/media/photo-frame'
import { useCommandWait, useServerScope } from '#/context'
import { approvalDestination, type ApprovalTarget } from '#/header/approval-target'

interface Props {
  batch: CaptureSnapshotDto
  workspace: ManualWorkspaceDto
  preview: ManualPreviewDto | null
  pinnedPreparationId?: string
  busy: boolean
  listRead?: ListRead
  choose: (preview: ManualPreviewDto) => void
  /**
   * Prepares exactly these lots, with these ticks for the batch's order; the new preparation is
   * then shown.
   */
  prepareLots: (lotIds: string[], choices: OrderChoices) => void
  approve: () => void
  readTree?: (preparationId: string) => Promise<PreparationTreeDto>
  /** Where approvals write; undefined until the connection read has said. */
  writesTo?: ApprovalTarget
  /** The round that had each lot and never added it. */
  released?: ReadonlyMap<string, LotRoundDto>
}

/** Changes › Ready to add: reviewed lots, what will change, and one approval of exactly that. */
export function ReadyToAdd({
  batch,
  workspace,
  preview,
  pinnedPreparationId,
  busy,
  listRead = 'landed',
  choose,
  prepareLots,
  approve,
  readTree,
  writesTo,
  released,
}: Props) {
  const scope = useServerScope()
  const waiting = useCommandWait()
  const ownedTest = writesTo?.writes === 'owned_test'
  const [view, setView] = useState<'type' | 'tree'>('type')
  const [grouping, setGrouping] = useState<'category' | 'location'>('category')
  // The operator's ticks; null follows the shown preparation, or `offered` before one.
  const [chosen, setChosen] = useState<string[] | null>(null)
  // What the operator last said of the order, so another choice of lots doesn't tick it again.
  const [said, setSaid] = useState<OrderChoices>({})
  const [chosenFor, setChosenFor] = useState(preview?.id)
  if (chosenFor !== preview?.id) {
    setChosenFor(preview?.id)
    setChosen(null)
  }
  const treeQuery = useQuery({
    queryKey: serverQueryKey(scope, 'preparation-tree', preview?.id ?? ''),
    queryFn: () => readTree!(preview!.id),
    enabled: preview !== null && readTree !== undefined,
    // A preparation never changes, so its tree is read once.
    staleTime: Infinity,
  })
  const current =
    preview !== null && workspace.preparations.some((value) => value.id === preview.id)
  const tree = treeQuery.data?.preparation_id === preview?.id ? treeQuery.data : undefined
  const prepared: PreparationNodeDto[] = preview
    ? withCatalogueDetails(tree?.nodes ?? previewNodes(preview), preview)
    : []

  // A current preparation's lots stay listed; a stale one's count only if still ready.
  const ready = [
    ...new Set([...(current ? preview.selected_lot_ids : []), ...readyLotIds(workspace)]),
  ]
  // One the next round would stop at again stays unticked until the operator has settled it.
  const offered = ready.filter((id) => {
    const round = released?.get(id)
    return !round || !stopsAgain(stoppedBy(round))
  })
  // A ticked lot that is no longer ready drops out, so it is never sent or counted.
  const ticked = (
    chosen ??
    preview?.selected_lot_ids ??
    offered.slice(0, MAX_SELECTED_LOTS)
  ).filter((lot) => ready.includes(lot))
  const untickedAll = ticked.length === 0
  // Approval waits while the shown preparation is not exactly the ticked lots.
  const matches =
    preview !== null &&
    ticked.length === preview.selected_lot_ids.length &&
    ticked.every((lot) => preview.selected_lot_ids.includes(lot))
  // Every view and count shows the preparation as the ticks leave it, until it is prepared again.
  const nodes = preview ? withTicks(prepared, preview.selected_lot_ids, ticked) : prepared
  const untickedSincePrepared = nodes !== prepared
  const counts = summary(nodes)
  const toSettle = issuesToSettle(workspace)
  const blocked = new Set(toSettle.map((issue) => issue.lot_id))
  // The rest wait only for a review, or were left out by the operator.
  const leftOut = leftOutLots(workspace).filter((lot) => !blocked.has(lot.lotId))
  const treeShown = view === 'tree' && Boolean(tree?.nodes)

  const lotLabel = (id: string) => batch.lots.find((lot) => lot.id === id)?.label ?? 'Another lot'

  const lotHref = (id: string) => batchHref(batch.id, { tab: 'review', view: 'lots', lotId: id })

  function hrefFor(node: PreparationNodeDto) {
    if (node.lot_id) {
      return lotHref(node.lot_id)
    }
    if (node.part_subject_id) {
      return batchHref(batch.id, {
        tab: 'review',
        view: 'records',
        recordType: 'part',
        recordId: node.part_subject_id,
      })
    }
    const draftId = draftIdOf(node)
    return draftId ? draftHref(batch, draftId) : undefined
  }

  function prepare(lotIds: string[]) {
    const kept = keptChoices(preview, said)
    setSaid({ ...said, ...kept })
    prepareLots(lotIds, kept)
  }

  function tickOrder(choice: OrderChoices) {
    setSaid({ ...said, ...choice })
    prepareLots(preview!.selected_lot_ids, { ...shownChoices(preview), ...choice })
  }

  function toggle(id: string) {
    const next = ticked.includes(id) ? ticked.filter((value) => value !== id) : [...ticked, id]
    setChosen(next)
    if (preview && next.length > 0) {
      prepare(next)
    }
  }

  // Approval waits until the tree shows every write the plan makes; a preview alone never does.
  const shown = tree?.complete === true
  // An operator approves writes to a server the page can name, so approval waits for the answer.
  const destinationKnown = writesTo !== undefined
  // While the workspace waits, a read may still settle these, so the wait is the reason given.
  const settled = waiting !== undefined || (current && shown && destinationKnown)
  const approvable = !busy && matches && settled && !batch.archived
  // The order's ticks prepare exactly what is shown again.
  const orderHeld = busy || waiting !== undefined || !current || !matches
  // The lots the operator ticked, which approval waits to match the shown preparation.
  const lots = preview ? ticked.length : 0

  return (
    <Layout data-columns="two" data-view={treeShown ? 'tree' : 'type'}>
      {pinnedPreparationId && !current && listRead === 'landed' && (
        <Banner tone="warn">
          This preparation can’t be approved here: it is stale, already approved or older than those
          shown, and no other has been put in its place. Choose a current one, or change the lots
          below.
        </Banner>
      )}
      <Panel aria-labelledby="ready-lots">
        <Heading id="ready-lots">Lots to include</Heading>
        {ready.length === 0 ? (
          <Paragraph>No reviewed lots are ready. Review lots in Review › Lots first.</Paragraph>
        ) : (
          <>
            <Small>
              Up to {MAX_SELECTED_LOTS} lots at a time. Changing the lots prepares them again.
            </Small>
            <LotRows>
              {ready.map((id) => {
                const lot = batch.lots.find((value) => value.id === id)
                const cover = lot ? lotCrops(batch, lot, THUMB)[0] : undefined
                const effect = preview?.effects.find((value) => value.lot_id === id)
                const place = effect ? overridingLocation(batch, effect) : null
                const round = released?.get(id)
                return (
                  <LotRow key={id}>
                    <HeldCheckbox
                      aria-label={lotLabel(id)}
                      aria-describedby={round && `not-added-${id}`}
                      checked={ticked.includes(id)}
                      held={
                        busy ||
                        waiting !== undefined ||
                        (!ticked.includes(id) && ticked.length >= MAX_SELECTED_LOTS)
                      }
                      onChange={() => toggle(id)}
                    />
                    <Thumb data-thumb aria-hidden="true">
                      {cover ? (
                        <PhotoStage
                          image={cover}
                          alt=""
                          fit={tileFit(cover, THUMB)}
                          fallback={<span>▧</span>}
                        />
                      ) : (
                        <span>▧</span>
                      )}
                    </Thumb>
                    <LotText>
                      <strong>{lotLabel(id)}</strong>
                      {effect && (
                        <Small>
                          {effect.quantity} pcs{place && ` · ${place}`}
                        </Small>
                      )}
                      {round && (
                        <NotAdded id={`not-added-${id}`}>
                          <Pill tone="warn">Not added in round {round.round_number}</Pill>
                          <Small>{notAddedReason(round, { closed: batch.archived })}</Small>
                        </NotAdded>
                      )}
                    </LotText>
                  </LotRow>
                )
              })}
            </LotRows>
            {untickedAll && <Small role="status">Tick at least one lot to add.</Small>}
            {(!matches || !current) &&
              ticked.length > 0 &&
              (preview === null || !(busy || waiting)) && (
                <CommandButton disabled={busy} onClick={() => prepare(ticked)}>
                  Show what will change
                </CommandButton>
              )}
          </>
        )}
        {toSettle.length > 0 && <ApprovalCheck batch={batch} issues={toSettle} />}
        {leftOut.length > 0 && (
          <>
            <SectionHeading as="h3">Left out</SectionHeading>
            <LeftOut>
              {groupByReason(leftOut).map(({ reason, filter, lotIds }) => (
                <li key={reason}>
                  <strong>{reason}</strong>
                  <Small>
                    {lotIds.length} {lotIds.length === 1 ? 'lot' : 'lots'}:{' '}
                    {lotIds.map(lotLabel).join(', ')}
                  </Small>
                  <Link href={reviewHash(batch.id, { lotId: lotIds[0], view: 'evidence', filter })}>
                    Review {lotIds.length === 1 ? 'it' : 'them'}
                  </Link>
                </li>
              ))}
            </LeftOut>
          </>
        )}
        {(workspace.preparations.length > 1 || (workspace.preparations.length > 0 && !current)) && (
          <ChoicePicker
            label="Prepared selection"
            noun="prepared selections"
            placeholder="Choose a prepared selection"
            choices={workspace.preparations.map((value) => ({
              value: value.id,
              label: value.effects.map((effect) => effect.lot_label).join(', '),
            }))}
            value={current ? preview.id : ''}
            onChange={(id) => {
              const value = workspace.preparations.find((item) => item.id === id)
              if (value) {
                setSaid({})
                choose(value)
              }
            }}
          />
        )}
      </Panel>
      <Panel aria-labelledby="what-will-change">
        <HeadRow>
          <div>
            <Heading id="what-will-change">What will change in InvenTree</Heading>
            {preview && (
              <Small>
                {counts.new} new · {counts.update} update to InvenTree
              </Small>
            )}
          </div>
          {preview && (
            <Controls>
              <SegmentedControl
                label="View"
                options={[
                  { id: 'type', label: 'By type' },
                  ...(tree?.nodes ? [{ id: 'tree', label: 'Tree' }] : []),
                ]}
                value={view === 'tree' && tree?.nodes ? 'tree' : 'type'}
                onChange={(id) => setView(id as 'type' | 'tree')}
              />
              {view === 'tree' && tree?.nodes && (
                <SegmentedControl
                  label="Group by"
                  options={[
                    { id: 'category', label: 'Category' },
                    { id: 'location', label: 'Location' },
                  ]}
                  value={grouping}
                  onChange={(id) => setGrouping(id as 'category' | 'location')}
                />
              )}
            </Controls>
          )}
        </HeadRow>
        {!preview && pinnedPreparationId && listRead === 'waiting' ? (
          <ReadState phase="empty" skeleton={<Skeleton width="100%" height={space[12]} />}>
            {null}
          </ReadState>
        ) : !preview ? (
          <Paragraph>Nothing is prepared yet.</Paragraph>
        ) : (
          <>
            {(treeQuery.isError || tree?.nodes === null) && (
              <Small role="status">
                The full list isn’t available, so only stock, Parts and locations show. Approval
                waits until every change can be shown.
              </Small>
            )}
            {tree?.nodes && !tree.complete && (
              <Small role="status">
                This preparation makes changes this page can’t show, so it can’t be approved here.
              </Small>
            )}
            {!destinationKnown && (
              <Small role="status">
                Approval waits until the connection check says where approvals write.
              </Small>
            )}
            {untickedSincePrepared && (
              <Small role="status">
                Lots you unticked show as Not ticked, but they aren’t prepared without them yet.
                Approval waits until they are.
              </Small>
            )}
            {treeShown ? (
              <PreparationTreeView
                label={grouping === 'category' ? 'By category' : 'By location'}
                items={(grouping === 'category' ? categoryTree : locationTree)(nodes)}
                lotHref={lotHref}
              />
            ) : (
              <ChangeSummary
                sections={byType(nodes).map((section) => ({
                  title: section.title,
                  count: section.nodes.length,
                  items: section.nodes.map((node) => ({
                    id: node.key,
                    label: node.label,
                    href: hrefFor(node),
                    pill: (
                      <RecordStatePill state={node.state}>
                        {STATE_LABELS[node.state]}
                      </RecordStatePill>
                    ),
                    detail:
                      [...nodeLines(node), onRecord(node, nodes)]
                        .filter((line) => line !== null)
                        .join(' · ') || undefined,
                  })),
                }))}
              />
            )}
            {treeQuery.isPending && readTree && (
              // The rest of the records arrive below the ones the preparation already names.
              <ReadState phase="empty" skeleton={<Skeleton width="100%" height={space[12]} />}>
                {null}
              </ReadState>
            )}
            {preview.order_plan && (
              <PlannedOrder
                plan={preview.order_plan}
                lotLabel={lotLabel}
                disabled={orderHeld}
                onFinishes={(finishes) => tickOrder({ finishes_order: finishes })}
              />
            )}
            {preview.evidence_archive && (
              <PlannedArchive
                archive={preview.evidence_archive}
                disabled={orderHeld}
                onAttaches={(attaches) => tickOrder({ attaches_archive: attaches })}
              />
            )}
            <PlannedProvenanceFiles counts={preview.record_file_counts} />
            <DebugDetails
              label="Exact approval binding"
              rows={[
                { label: 'Plan', value: preview.plan_sha256 },
                { label: 'Review', value: preview.review_fingerprint },
                ...preview.effects.map((effect) => ({
                  label: effect.lot_label,
                  value: effect.barcode,
                  key: effect.lot_id,
                })),
              ]}
            />
          </>
        )}
      </Panel>
      <StickyFooter
        label="Approve"
        leading={ownedTest ? <TargetChip>Test InvenTree</TargetChip> : undefined}
        summary={
          preview ? (
            <Small>
              {counts.new} new · {counts.update} update
              {ownedTest && ' · adds to the owned test target only'}
            </Small>
          ) : (
            <Small>Nothing prepared</Small>
          )
        }
        primary={
          <CommandButton variant="primary" size="lg" disabled={!approvable} onClick={approve}>
            Approve {lots} {lots === 1 ? 'lot' : 'lots'} and add to {approvalDestination(writesTo)}
          </CommandButton>
        }
      />
    </Layout>
  )
}

/** Left-out lots under each reason, in the order the reasons first appear. */
function groupByReason(lots: ReturnType<typeof leftOutLots>) {
  const groups = new Map<
    string,
    { reason: string; filter: (typeof lots)[number]['filter']; lotIds: string[] }
  >()
  for (const lot of lots) {
    const group = groups.get(lot.reason) ?? { reason: lot.reason, filter: lot.filter, lotIds: [] }
    group.lotIds.push(lot.lotId)
    groups.set(lot.reason, group)
  }
  return [...groups.values()]
}

/** Lots beside what will change, narrower beside the Tree; one column below bp-stacked. */
const Layout = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  &[data-view='tree'] {
    /* literal-allowed: the canvas's 320px lot column beside the Tree */
    grid-template-columns: minmax(0, 320px) minmax(0, 1fr);
  }
  gap: ${space[7]};
  align-items: start;
  > :not(section) {
    grid-column: 1 / -1;
  }
  /* The page gap spaces the panels, so they keep no outer margins; doubled to outrank Panel's. */
  && > * {
    margin-top: 0;
    margin-bottom: 0;
  }
  ${media.stacked} {
    &,
    &[data-view='tree'] {
      grid-template-columns: minmax(0, 1fr);
    }
  }
`
const LeftOut = styled.ul`
  display: grid;
  margin: ${space[3]} 0 0;
  padding: 0;
  list-style: none;
  li {
    display: grid;
    justify-items: start;
    gap: ${space[1]};
    padding: ${space[4]} 0;
    border-top: 1px solid ${color.line};
  }
`
const LotRows = styled.div`
  display: grid;
  margin: ${space[4]} 0;
`
const LotRow = styled.label`
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr);
  align-items: center;
  gap: ${space[5]};
  padding: ${space[6]} 0;
  border-top: 1px solid ${color.line};
  cursor: pointer;
  ${media.compact} {
    min-height: ${size.touch};
  }
`
// Matches Thumb's box below.
const THUMB = { width: 34, height: 34 }

const Thumb = styled.span`
  display: grid;
  place-items: center;
  width: ${THUMB.width}px;
  height: ${THUMB.height}px;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.thumb};
  background: ${color.photoStage};
  color: ${color.photoFg};
`
const LotText = styled.span`
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
`
const NotAdded = styled.span`
  display: grid;
  justify-items: start;
  gap: ${space[2]};
  margin-top: ${space[2]};
`
const SectionHeading = styled(Heading)`
  margin-top: ${space[6]};
`
const HeadRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: ${space[4]};
`
const Controls = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
`
