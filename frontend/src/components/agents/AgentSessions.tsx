import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import styled from 'styled-components'
import {
  AGENT_SESSION_FILTERS,
  type AgentSessionDto,
  type AgentSessionFilter,
  type AgentSessionListDto,
  type AgentSettingsDto,
} from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { serverQueryKey } from '#/queries/scope'
import { worstStanding, type Standing } from '#/queries/standing'
import { useFreshRead } from '#/queries/useFreshRead'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'
import {
  AiMark,
  linkTouchArea,
  Banner,
  Button,
  FilterChips,
  Pill,
  onField,
  raisedOnField,
  PageStack,
  ReadState,
  Skeleton,
  StandingNote,
  HelpButton,
} from '#/components/ui'
import { FILTER_LABELS, NOTHING_MATCHES, plural, type SessionListRead } from '#/agents/session-list'
import { useSessionList } from '#/agents/useSessionList'
import { freshEligibility } from '#/processing/fresh-eligibility'
import {
  SETTINGS_VERIFY_MS,
  useSettingsCatchUp,
  useSettingsStanding,
} from '#/processing/useSettingsCatchUp'
import { PauseButton } from './PauseButton'
import { PauseAllAgents } from './PauseAllAgents'
import { AgentsSkeleton } from './AgentsSkeleton'
import { AgentSessionTable } from './AgentSessionTable'
import { LoadMore } from './LoadMore'
import type { FailureLoader } from './SessionFailureDetails'
import type { RawOutputReader } from './RawOutputDialog'
import { rawOutputReader } from '#/agents/raw-output'
import { useServerScope, useRetainedPollInterval } from '#/context'

export type BatchNames = {
  title: string
  subjects: ReadonlyMap<string, string>
  /** Lots that are not retired, which Review can open. */
  liveLots?: ReadonlySet<string>
}

type Props = {
  client: {
    sessions: SessionListRead
    failure?: FailureLoader
    rawOutput?: RawOutputReader['rawOutput']
    rawOutputTurn?: RawOutputReader['rawOutputTurn']
    settings: () => Promise<AgentSettingsDto>
    /** Pauses or resumes one batch's sessions; absent where this setup cannot. */
    pause?: (batchId: string, paused: boolean) => Promise<unknown>
    /** Pauses or resumes every batch's sessions at once. */
    pauseAll?: (paused: boolean) => Promise<unknown>
  }
}

function renderDefaultProvider(
  settings: {
    data?: AgentSettingsDto
    refetch: () => Promise<unknown>
  },
  standing: Standing,
) {
  if (standing === 'unavailable') {
    return (
      <Muted role="status">
        Unavailable{' '}
        <Button size="sm" variant="ghost" onClick={() => void settings.refetch()}>
          Retry
        </Button>
      </Muted>
    )
  }
  if (settings.data) {
    const provider = settings.data.default_provider
    if (!provider) {
      return standing === 'current' ? (
        <span>No model chosen</span>
      ) : (
        <StandingNote standing={standing} />
      )
    }
    const label = provider === 'codex' ? 'Codex' : 'Claude Code'
    return (
      <span>
        {label} · {settings.data.providers[provider].default_model}
      </span>
    )
  }
  return <Skeleton width="10rem" height="1rem" />
}

type BatchSummary = AgentSessionListDto['batches'][number]

function displayNamesFromPage(
  batch: BatchSummary,
  batchRows: readonly AgentSessionDto[],
): BatchNames | undefined {
  const hasDisplay =
    batch.title !== undefined ||
    batchRows.some(
      (row) =>
        row.batch_title !== undefined ||
        row.subject_label !== undefined ||
        row.subject_live_lot !== undefined,
    )
  if (!hasDisplay) {
    return undefined
  }
  const title =
    batch.title ?? batchRows.find((row) => row.batch_title !== undefined)?.batch_title ?? 'Batch'
  const subjects = new Map<string, string>()
  const liveLots = new Set<string>()
  for (const row of batchRows) {
    if (row.subject_id !== null && row.subject_label) {
      subjects.set(row.subject_id, row.subject_label)
    }
    if (row.subject_id !== null && row.subject_live_lot) {
      liveLots.add(row.subject_id)
    }
  }
  return { title, subjects, liveLots }
}

/**
 * The batches to show, in the summary's order. A batch past the summary's cap is known only by
 * its loaded rows, so it counts just those.
 */
function shownBatches(list: AgentSessionListDto, rows: readonly AgentSessionDto[]) {
  const listed = new Set(list.batches.map((batch) => batch.batch_id))
  const extra = new Map<string, BatchSummary>()
  for (const row of rows) {
    if (listed.has(row.batch_id)) {
      continue
    }
    const known = extra.get(row.batch_id)
    const loaded = (known?.matching ?? 0) + 1
    extra.set(row.batch_id, {
      batch_id: row.batch_id,
      archived: row.archived,
      sessions: loaded,
      matching: loaded,
      first_started_at: null,
    })
  }
  return [...list.batches, ...extra.values()]
}

/** Every agent session in scope, one row per session, grouped by batch, opening on what needs attention. */
export function AgentSessions({ client }: Props) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const poll = useRetainedPollInterval()

  // A pause shows once the list is read again, so a refused one leaves the old state shown.
  const reread = () =>
    queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'agent-sessions') })

  const [filter, setFilter] = useState<AgentSessionFilter>('needs_attention')
  // A live hint reads it again; it polls while hints are off or don't cover every batch.
  const sessionList = useSessionList(client.sessions, {
    filter,
    includeDisplay: true,
    refetchInterval: poll,
  })
  const { fresh, rows, statusStale, rowStale, rowFailed } = sessionList
  // Until the chosen filter's first read lands, the last one keeps the summary and chips in place.
  const selected = sessionList.list
  const list = selected ?? sessionList.previous
  const query = fresh.query
  const settingsKey = serverQueryKey(scope, 'agent-settings')
  const settingsFresh = useFreshRead({
    queryKey: settingsKey,
    queryFn: () => client.settings(),
    refetchInterval: SETTINGS_VERIFY_MS,
  })
  const settings = settingsFresh.query
  const settingsStanding = useSettingsStanding(settingsFresh)
  useSettingsCatchUp(
    rows.map((row) => row.start_fresh),
    serverQueryKey(scope, 'agent-sessions'),
    settings.data?.revision,
    settingsKey,
  )

  const freshReason = (session: AgentSessionDto) =>
    freshEligibility(
      session.start_fresh,
      { current: !rowStale.has(session.job_id), failed: rowFailed.has(session.job_id) },
      {
        revision: settings.data?.revision,
        current: settingsStanding === 'current',
        failed: settingsStanding === 'unavailable',
      },
    )

  // Pause and Resume send no revision, so they wait for a read started after the last live hint.
  const pauseReason = fresh.settledAfterHint ? undefined : (fresh.reason ?? 'Updating…')
  const groups = selected ? shownBatches(selected, rows) : []
  const names = new Map<string, BatchNames>()
  for (const batch of groups) {
    const batchRows = rows.filter((row) => row.batch_id === batch.batch_id)
    const derived = displayNamesFromPage(batch, batchRows)
    if (derived) {
      names.set(batch.batch_id, derived)
    }
  }

  // A limit that can't be read is left out, rather than shown as the one in force.
  const limit = settingsStanding === 'unavailable' ? undefined : settings.data?.session_concurrency
  const listCurrent = sessionList.standing === 'current'

  const inUse = list?.totals.slots_in_use ?? 0
  const queued = list?.totals.queued ?? 0

  return (
    <Page>
      <Head>
        <TitleRow>
          <Title>
            <AiMark size="lg">Agents</AiMark>
          </Title>
          <HelpButton
            label="About Agents"
            explanation="Every agent session across your batches. Open a batch's Processing to see its steps and chat with it."
          />
          {list && (
            <StandingNote
              standing={worstStanding([
                sessionList.standing,
                limit === undefined ? 'current' : settingsStanding,
              ])}
            />
          )}
        </TitleRow>
        {list && (
          <Button as="a" href="#settings">
            Agent settings
          </Button>
        )}
      </Head>
      <ReadState
        phase={fresh.phase}
        hasData={list !== undefined}
        skeleton={<AgentsSkeleton />}
        failure={
          <div role="alert">
            <Banner tone="bad" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>
              Session connection unavailable. Retained results may be stale.
            </Banner>
          </div>
        }
      >
        {list && (
          <>
            <Summary aria-label="Summary">
              <Block>
                <Label>Working now</Label>
                {limit !== undefined && (
                  <Slots aria-hidden="true">
                    {Array.from({ length: limit }, (_, index) => (
                      <span key={index} data-used={index < inUse} />
                    ))}
                  </Slots>
                )}
                <Muted>
                  {limit === undefined
                    ? `${inUse} slots in use`
                    : `${inUse} of ${limit} slots in use`}
                  {queued > 0 && ` · ${queued} queued`}
                </Muted>
              </Block>
              <Block>
                <Label>Default for new sessions</Label>
                {renderDefaultProvider(settings, settingsStanding)}
              </Block>
              <Block>
                <BlockHead>
                  <Label>Needs attention</Label>
                  <HelpButton
                    label="About waiting sessions"
                    explanation="A session waiting for your answer does not use a slot, so another session can run meanwhile."
                  />
                </BlockHead>
                <span>
                  {plural(list.counts.needs_attention, 'session')} · {list.totals.waiting} waiting
                  for you
                </span>
              </Block>
              <Push>
                <PauseAllAgents
                  pauseAll={client.pauseAll}
                  list={list}
                  unavailableReason={pauseReason}
                  readyNow={fresh.settledAfterHintNow}
                />
              </Push>
            </Summary>
            <FilterChips
              label="Session filters"
              options={AGENT_SESSION_FILTERS.map((id) => ({
                id,
                label: FILTER_LABELS[id],
                count: list.counts[id] ?? null,
              }))}
              value={filter}
              onChange={(value) => setFilter(value as AgentSessionFilter)}
            />
            {selected && listCurrent && groups.length === 0 && (
              <FieldNote>No sessions match this filter.</FieldNote>
            )}
            {selected?.batches_truncated && (
              <FieldNote>
                More batches have sessions than the summary lists; those count only the sessions
                loaded.
              </FieldNote>
            )}
            {groups.map((batch) => {
              const batchNames = names.get(batch.batch_id)
              const title = batchNames?.title ?? 'Batch'
              const processing = (
                <a href={batchHref(batch.batch_id, { tab: 'processing', step: 'overview' })}>
                  Open Processing
                </a>
              )
              if (batch.matching === 0) {
                return (
                  <Collapsed key={batch.batch_id} aria-label={title}>
                    <h2>{title}</h2>
                    <Muted>
                      {plural(batch.sessions, 'session')}
                      {listCurrent && ` · ${NOTHING_MATCHES[filter]}`}
                    </Muted>
                    {batch.archived && <Pill tone="neutral">Archived</Pill>}
                    {processing}
                  </Collapsed>
                )
              }
              const batchRows = rows.filter((row) => row.batch_id === batch.batch_id)
              return (
                <Group key={batch.batch_id} aria-label={title}>
                  <GroupHead>
                    <h2>{title}</h2>
                    <Muted>
                      {plural(batch.matching, 'session')}
                      {batch.matching !== batch.sessions && ` of ${batch.sessions}`}
                    </Muted>
                    {batch.archived && <Pill tone="neutral">Archived</Pill>}
                    {client.pause && !batch.archived && (
                      <PauseButton
                        paused={batch.paused === true}
                        // Past the summary's cap, no read says whether the batch is paused.
                        unavailableReason={
                          batch.paused === undefined
                            ? 'Pause or resume this batch on its Processing page.'
                            : pauseReason
                        }
                        readyNow={fresh.settledAfterHintNow}
                        change={async (paused) => {
                          await client.pause!(batch.batch_id, paused)
                          await reread()
                        }}
                      />
                    )}
                    {processing}
                  </GroupHead>
                  {batchRows.length > 0 && (
                    <AgentSessionTable
                      caption={`${title} sessions`}
                      rows={batchRows}
                      names={batchNames}
                      loadFailure={client.failure}
                      statusStale={statusStale}
                      rowBehind={(jobId) => rowStale.has(jobId) || rowFailed.has(jobId)}
                      freshReason={freshReason}
                      rawOutput={rawOutputReader(client)}
                    />
                  )}
                  {batchRows.length < batch.matching && (
                    <More>
                      {plural(batch.matching - batchRows.length, 'more session')} on later pages.
                    </More>
                  )}
                </Group>
              )
            })}
            <LoadMore more={sessionList} />
          </>
        )}
      </ReadState>
    </Page>
  )
}

const Page = styled(PageStack)``

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]} ${space[8]};
`

const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
`

const Title = styled.h1`
  margin: 0;
  ${type.h1}
  ${onField}
`

const Muted = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

/** Muted text placed directly on the page, which takes a ground patch behind the whole window. */
const FieldNote = styled(Muted)`
  display: block;
  ${onField}
`

/** One card: what runs now, the model, what needs the operator, and Pause. */
const Summary = styled.section`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[6]} ${space[9]};
  padding: ${space[6]} ${space[8]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
`

const Block = styled.div`
  display: grid;
  gap: ${space[1]};
`

const BlockHead = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[2]};
`

const Label = styled.span`
  ${type.label}
  color: ${color.muted};
`

const Slots = styled.span`
  display: flex;
  gap: ${space[1]};
  span {
    width: 28px;
    height: 8px;
    border-radius: ${radius.sm};
    background: ${color.surface2};
  }
  span[data-used='true'] {
    background: ${color.accent};
  }
`

const Push = styled.div`
  margin-left: auto;
`

const Group = styled.section`
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
`

const groupLine = `
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  h2 {
    margin: 0;
    ${type.h3}
  }
  a {
    margin-left: auto;
    color: ${color.accent};
  }
`

const GroupHead = styled.div`
  ${groupLine}
  padding: ${space[5]} ${space[7]};
  border-bottom: 1px solid ${color.line};
  a {
    ${linkTouchArea}
  }
`

/** A batch with nothing matching the filter, as one line. */
const Collapsed = styled.section`
  ${groupLine}
  padding: ${space[4]} ${space[7]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
  a {
    ${linkTouchArea}
  }
`

const More = styled.p`
  margin: 0;
  padding: ${space[4]} ${space[7]};
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
