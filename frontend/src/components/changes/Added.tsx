import { useMemo, useState } from 'react'
import styled from 'styled-components'
import {
  FilterChips,
  media,
  Banner,
  Pill,
  StatusTimeline,
  Heading,
  Link,
  Panel,
  Paragraph,
  Small,
  TargetChip,
  groundBehindOnField,
  PageStack,
  ReadState,
  Skeleton,
} from '#/components/ui'
import { claimedLotIds, leftOutLots, readyLotIds } from '#/changes/model'
import { notAddedReason, stoppedBy, stopsAgain } from '#/changes/round-words'
import { needsSomebody, notMade, unanswered } from '@invimport/contracts'
import { fileNames } from '#/changes/file-effects'
import type {
  CaptureSnapshotDto,
  LotRoundDto,
  ManualRunDto,
  ManualWorkspaceDto,
  MediaSnapshotDto,
} from '@invimport/contracts'
import type { ListRead, RunAction, RunRecoverySelection } from '#/manual/types'
import { batchHref } from '#/navigation/batch-route'
import { color, space } from '#/theme/generated/tokens'
import { waitingFor } from '#/changes/runner-waits'
import { activeRun, uncertain, roundSummary, RoundOutcome } from './RoundOutcome'
import type { ApprovalTarget } from '#/header/approval-target'

interface Props {
  batch: CaptureSnapshotDto
  workspace: ManualWorkspaceDto
  /** The batch's files, which name what each round sent; absent until they are read. */
  media?: MediaSnapshotDto
  focusedRunId?: string
  busy: boolean
  listRead?: ListRead
  command: (run: ManualRunDto, action: RunAction, selection?: RunRecoverySelection) => void
  /** The InvenTree web address from the connection status, for links to added records. */
  targetUrl: string | null
  /** Where approvals write; undefined until the connection read has said. */
  writesTo?: ApprovalTarget
  /** The round that had each lot and never added it. */
  released?: ReadonlyMap<string, LotRoundDto>
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

/** What the batch's rounds are doing now, if one is in flight. */
function roundsActivity(runs: ManualRunDto[]) {
  const active = runs.filter(activeRun)
  if (active.some((run) => run.state === 'running')) {
    return 'Working in InvenTree'
  }
  if (active.some((run) => run.state === 'stopping')) {
    return 'Stopping'
  }
  const waiting = active.find((run) => run.dispatch_waiting)?.dispatch_waiting
  if (waiting) {
    return `Waiting for the ${waitingFor(waiting)}`
  }
  return active.length ? 'Queued' : null
}

/** Changes › Added: what each approval added, what isn't known yet, and what was refused. */
export function Added({
  batch,
  workspace,
  media: files,
  focusedRunId,
  busy,
  listRead = 'landed',
  command,
  targetUrl,
  writesTo,
  released,
}: Props) {
  const [filter, setFilter] = useState<'all' | 'attention'>('all')
  const names = useMemo(() => fileNames(files ?? { evidence: [] }), [files])
  const runs = workspace.runs
  const focused = focusedRunId ? runs.find((value) => value.run_id === focusedRunId) : null
  const added = new Set(runs.flatMap((run) => run.confirmed_stock_ids)).size
  const uncertainCount = runs.reduce((total, run) => total + uncertain(run), 0)
  // What happened, as each round's own heading says it, whether or not it still needs the operator.
  const unmade = runs.flatMap(notMade).filter((effect) => !effect.prepared_again)
  const refusals = unmade.filter((effect) => effect.rejected)
  const asking = runs.flatMap(unanswered)
  const isRefusalOpen = asking.some((effect) => effect.rejected)
  const claimed = claimedLotIds(workspace)
  // The rest are in no prepared selection, and no round added them or still can.
  const placed = new Set([
    ...claimed,
    ...workspace.preparations.flatMap((value) => value.effects.map((effect) => effect.lot_id)),
  ])
  const notIncluded = batch.lots.filter((lot) => !lot.retired && !placed.has(lot.id))
  // The round an approval just made: until it is read, the list is from before that approval.
  const opening = focusedRunId !== undefined && !focused && listRead !== 'landed'
  const shown = focusedRunId ? (focused ? [focused] : []) : runs

  const attention = runs.filter(needsSomebody).length
  const ordered = [...shown].sort(
    (first, second) => Number(needsSomebody(second)) - Number(needsSomebody(first)),
  )
  // A filter is of every round, so it never hides the one this page is open on.
  const isFiltered = filter === 'attention' && !focusedRunId
  const rounds = isFiltered ? ordered.filter(needsSomebody) : ordered
  const reasons = new Map(leftOutLots(workspace).map((lot) => [lot.lotId, lot.reason]))
  const ready = readyLotIds(workspace)

  const activity = roundsActivity(runs)

  // A shortened list can leave out the preparation that holds the lot.
  const readyReason = workspace.preparations_truncated
    ? 'Ready, not in a preparation listed here'
    : 'Ready, not prepared yet'

  function notIncludedReason(lotId: string) {
    if (!ready.includes(lotId)) {
      return 'Not prepared'
    }
    const round = released?.get(lotId)
    return round && stopsAgain(stoppedBy(round))
      ? notAddedReason(round, { closed: batch.archived })
      : readyReason
  }

  return (
    <Layout>
      <Strip role="region" aria-label="Outcome">
        {writesTo?.writes === 'owned_test' && <TargetChip>Test InvenTree</TargetChip>}
        <Pill tone={added ? 'ok' : 'neutral'}>{plural(added, 'stock item')} added</Pill>
        <Pill tone={uncertainCount ? 'warn' : 'neutral'}>{uncertainCount} uncertain</Pill>
        <Pill tone={asking.length ? 'warn' : 'neutral'}>{unmade.length} not made</Pill>
        <Pill tone={isRefusalOpen ? 'bad' : 'neutral'}>{refusals.length} refused by InvenTree</Pill>
        {activity && <span>{activity}</span>}
      </Strip>
      <Columns>
        <Main>
          {focused && runs.length > 1 && (
            <Small>
              <Link
                href={batchHref(batch.id, { tab: 'changes', view: 'added' })}
                onClick={() => setFilter('all')}
              >
                Show every round
              </Link>
              {attention > 0 && ` · ${attention} need${attention === 1 ? 's' : ''} attention`}
            </Small>
          )}
          {!focusedRunId && runs.length > 1 && (
            <FilterChips
              label="Filter rounds"
              value={filter}
              onChange={(id) => setFilter(id as 'all' | 'attention')}
              options={[
                { id: 'all', label: 'All', count: runs.length },
                { id: 'attention', label: 'Needs attention', count: attention },
              ]}
            />
          )}
          {runs.length === 0 && !opening && (
            <Paragraph $onField>Nothing has been added to InvenTree from this batch yet.</Paragraph>
          )}
          {opening && listRead === 'waiting' && (
            <ReadState phase="empty" skeleton={<Skeleton width="100%" height={space[12]} />}>
              {null}
            </ReadState>
          )}
          {focusedRunId && !focused && !opening && (
            <div role="status">
              <Banner tone="warn">
                That approval round is unavailable, and no other has been put in its place.{' '}
                <Link href={batchHref(batch.id, { tab: 'changes', view: 'added' })}>
                  Show every round
                </Link>
              </Banner>
            </div>
          )}
          {rounds.map((run) => (
            <RoundOutcome
              key={run.run_id}
              batch={batch}
              run={run}
              runs={runs}
              claimed={claimed}
              files={names}
              busy={busy}
              command={command}
              targetUrl={targetUrl}
              writesTo={writesTo}
            />
          ))}
        </Main>
        <Aside aria-label="Batch outcome">
          <Panel aria-labelledby="ready-card">
            <Heading id="ready-card" as="h3">
              Ready to add
            </Heading>
            <Link href={batchHref(batch.id, { tab: 'changes', view: 'ready' })}>
              Ready to add {plural(ready.length, 'lot')}
            </Link>
          </Panel>
          {workspace.preparations.length > 0 && !opening && (
            <Panel aria-labelledby="pending-changes">
              <Heading id="pending-changes">Pending changes</Heading>
              <Rows>
                {workspace.preparations.map((preparation) => {
                  const lots = preparation.effects.map((effect) => effect.lot_label).join(', ')
                  return (
                    <li key={preparation.id}>
                      <Link
                        href={batchHref(batch.id, {
                          tab: 'changes',
                          view: 'ready',
                          preparationId: preparation.id,
                        })}
                        aria-label={`${lots}, prepared and not yet approved`}
                      >
                        {lots}
                      </Link>{' '}
                      <Small>prepared, not yet approved</Small>
                    </li>
                  )
                })}
              </Rows>
            </Panel>
          )}
          {notIncluded.length > 0 && (
            <Panel aria-label="Not included">
              <Heading as="h3">Not included</Heading>
              <Rows>
                {notIncluded.map((lot) => (
                  <li key={lot.id}>
                    <Link
                      href={batchHref(batch.id, { tab: 'review', view: 'lots', lotId: lot.id })}
                    >
                      {lot.label}
                    </Link>
                    <Small>{reasons.get(lot.id) ?? notIncludedReason(lot.id)}</Small>
                  </li>
                ))}
              </Rows>
            </Panel>
          )}
          {runs.length > 0 && (
            <Panel aria-labelledby="activity">
              <Heading id="activity" as="h3">
                Activity
              </Heading>
              <StatusTimeline
                label="Activity"
                entries={runs.map((run, index) => ({
                  text: `Round ${run.round_number} approved: ${roundSummary(run)}`,
                  at: run.approved_at,
                  current: index === runs.length - 1,
                }))}
              />
            </Panel>
          )}
        </Aside>
      </Columns>
    </Layout>
  )
}

const Layout = styled(PageStack)``
/** Rounds beside the batch's other outcomes; one column below bp-stacked. */
const Columns = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: ${space[6]};
  align-items: start;
  ${media.stacked} {
    grid-template-columns: minmax(0, 1fr);
  }
`
const Main = styled.div`
  display: grid;
  gap: ${space[6]};
  min-width: 0;
`
const Aside = styled.aside`
  display: grid;
  gap: ${space[6]};
  min-width: 0;
`
/** List rows with dividers, in place of bullets. */
const Rows = styled.ul`
  display: grid;
  margin: ${space[4]} 0 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: ${space[4]};
    padding: ${space[4]} 0;
    border-top: 1px solid ${color.line};
  }
`
const Strip = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]} ${space[6]};
  ${groundBehindOnField}
`
