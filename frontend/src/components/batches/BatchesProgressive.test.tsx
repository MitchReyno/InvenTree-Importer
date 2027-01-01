import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type {
  AgentSettingsDto,
  BatchActivityDto,
  CaptureListDto,
  CaptureSnapshotDto,
  InboxListDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import { agentSettings } from '#/test/agent-settings'
import { S, sessionList, sessionRow } from '#/test/agent-sessions'
import { Batches } from './Batches'
import { AgentSessions } from '#/components/agents/AgentSessions'
import { ProcessingWorkspace } from '#/components/processing/ProcessingWorkspace'
import type { ProcessingClient } from '#/processing/types'

const batchOneId = '10000000-0000-4000-8000-000000000001'
const batchTwoId = '10000000-0000-4000-8000-000000000002'

const identityPage: CaptureListDto = {
  batches: [
    {
      id: batchOneId,
      source_id: '20000000-0000-4000-8000-000000000001',
      title: 'Resistor shipment',
      revision: '3',
      archived: false,
      updated_at: '2026-11-06T08:00:00Z',
    },
    {
      id: batchTwoId,
      source_id: '20000000-0000-4000-8000-000000000002',
      title: 'Capacitor shipment',
      revision: '2',
      archived: false,
      updated_at: '2026-11-06T07:00:00Z',
    },
  ],
  truncated: false,
}

const enrichedPage: InboxListDto = {
  batches: [
    {
      ...identityPage.batches[0],
      workflow: {
        lots: 4,
        ready: 1,
        needs_review: 2,
        blocked: 0,
        approved: 0,
        open_questions: 3,
        active_jobs: 1,
        latest_round: null,
        thumbnail: null,
        possible_duplicates: 0,
      },
    },
    {
      ...identityPage.batches[1],
      workflow: {
        lots: 2,
        ready: 0,
        needs_review: 2,
        blocked: 0,
        approved: 0,
        open_questions: 0,
        active_jobs: 0,
        latest_round: null,
        thumbnail: null,
        possible_duplicates: 0,
      },
    },
  ],
  truncated: false,
}

test('inbox renders titles and stable Open batch link while enrichment is pending, keeps focus, and recovers from failed enrichment', async () => {
  const identities = deferred<CaptureListDto>()
  const enriched = deferred<InboxListDto>()
  const listIdentities = vi.fn(() => identities.promise)
  const list = vi
    .fn<() => Promise<InboxListDto>>()
    .mockReturnValueOnce(enriched.promise)
    .mockResolvedValueOnce(enrichedPage)

  render(
    <Batches
      client={{
        list,
        listIdentities,
        create: vi.fn(),
        read: vi.fn(),
        edit: vi.fn(),
        answerField: vi.fn(),
        observe: vi.fn(),
      }}
      onDirtyChange={vi.fn()}
    />,
  )

  await act(async () => {
    identities.resolve(identityPage)
    await identities.promise
  })

  // Titles and stable links appear immediately before enrichment lands.
  expect(await screen.findByText('Resistor shipment')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Capacitor shipment' })).toBeVisible()
  const openBatchLink = screen.getByRole('link', { name: 'Open batch' })
  act(() => openBatchLink.focus())
  expect(openBatchLink).toHaveFocus()
  expect(screen.queryByRole('link', { name: /Open 3 questions/ })).not.toBeInTheDocument()

  // Enrichment failure preserves titles/links and offers regional retry.
  await act(async () => {
    enriched.reject(new Error('enrichment_failed'))
    await enriched.promise.catch(() => undefined)
  })
  expect(await screen.findByText(/Workflow summaries could not be loaded/)).toBeVisible()
  expect(screen.getByText('Resistor shipment')).toBeVisible()
  expect(openBatchLink).toHaveFocus()

  // Retrying enrichment populates the contextual Continue action without losing the stable link.
  fireEvent.click(screen.getByRole('button', { name: 'Retry batch summaries' }))
  expect(await screen.findByRole('link', { name: 'Open 3 questions' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open batch' })).toHaveAttribute(
    'href',
    openBatchLink.getAttribute('href'),
  )
  expect(list).toHaveBeenCalledTimes(2)
  expect(listIdentities).toHaveBeenCalledTimes(1)
})

test('Agents renders session rows immediately while settings are pending and retries settings locally on failure', async () => {
  const settingsDeferred = deferred<AgentSettingsDto>()
  const settings = vi
    .fn<() => Promise<AgentSettingsDto>>()
    .mockReturnValueOnce(settingsDeferred.promise)
    .mockResolvedValueOnce(agentSettings('7', null))
  const sessions = vi.fn(async () =>
    sessionList({
      batches: [
        {
          batch_id: S.batch(1),
          archived: false,
          sessions: 1,
          matching: 1,
          first_started_at: null,
          title: 'Active batch',
        },
      ],
      sessions: [
        sessionRow({
          batch_id: S.batch(1),
          subject_id: S.lot(1),
          stage: 'research',
          state: 'failed',
          session_state: 'failed',
          batch_title: 'Active batch',
          subject_label: 'Lot 1',
          subject_live_lot: true,
        }),
      ],
      totals: { slots_in_use: 1, queued: 0, waiting: 0 },
    }),
  )

  render(<AgentSessions client={{ sessions, settings }} />)

  // Rows and links are usable while settings is pending; capacity limit stays unknown.
  expect(await screen.findByRole('heading', { name: 'Active batch' })).toBeVisible()
  expect(screen.getByText('1 slots in use')).toBeVisible()
  expect(screen.queryByText(/of .* slots in use/)).not.toBeInTheDocument()

  // Failing settings shows local Unavailable + Retry while keeping rows usable.
  await act(async () => {
    settingsDeferred.reject(new Error('settings_unavailable'))
    await settingsDeferred.promise.catch(() => undefined)
  })
  expect(await screen.findByText(/Unavailable/)).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Active batch' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.getByText('1 of 3 slots in use')).toBeVisible())
  expect(settings).toHaveBeenCalledTimes(2)
})

test('Processing Overview shows Recent activity while the jobs snapshot is still pending', async () => {
  const snapshotDeferred = deferred<ProcessingSnapshotDto>()
  const activityDeferred = deferred<BatchActivityDto>()
  const batch: CaptureSnapshotDto = {
    ...EMPTY_CAPTURE,
    id: batchOneId,
    source_id: '20000000-0000-4000-8000-000000000001',
    actor_id: '30000000-0000-4000-8000-000000000003',
    target_context_id: fixtureScope.targetContextId,
    title: 'Resistor shipment',
    revision: '1',
    updated_at: '2026-11-06T08:00:00Z',
    archived: false,
    defaults: { location: { mode: 'unset' } },
    lots: [],
    parts: [],
    notes: [],
    observations: [],
    cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: '0' },
  }
  const client = {
    read: vi.fn(() => snapshotDeferred.promise),
    batchActivity: vi.fn(() => activityDeferred.promise),
    start: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(),
    session: vi.fn(),
  } as unknown as ProcessingClient

  render(
    <ProcessingWorkspace
      batch={batch}
      client={client}
      view="overview"
      navigate={vi.fn()}
      onDirtyChange={vi.fn()}
      onSaved={vi.fn(async () => undefined)}
    />,
  )

  await act(async () => {
    activityDeferred.resolve({
      entries: [],
      stream_cursor: { stream_id: '90000000-0000-4000-8000-000000000009', sequence: '1' },
    })
    await activityDeferred.promise
  })

  expect(await screen.findByText('No agent activity yet.')).toBeVisible()
})
