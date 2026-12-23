import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
  HISTORY_HEADER,
  validate,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import App from './App'
import { fixtureHistory, fixtureScope, render } from './test/render'

const batch: CaptureSnapshotDto = {
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: fixtureScope.actorId,
  target_context_id: fixtureScope.targetContextId,
  title: 'Retained Processing route',
  revision: '1',
  updated_at: '2026-11-02T00:00:00Z',
  archived: false,
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
  cursor: { stream_id: '30000000-0000-4000-8000-000000000003', sequence: '4' },
}
/** The Examine lead, cancelled while its session still runs in its slot. */
const held = {
  job_id: '40000000-0000-4000-8000-000000000004',
  attempt_id: '50000000-0000-4000-8000-000000000005',
}
const snapshot: ProcessingSnapshotDto = {
  batch_id: batch.id,
  capture_revision: batch.revision,
  runner_status: 'fixture_only',
  cursor: batch.cursor,
  jobs: [
    {
      id: held.job_id,
      subject_id: null,
      stage: 'examine',
      revision: '3',
      state: 'cancelled',
      attempt_id: held.attempt_id,
      input_sha256: 'a'.repeat(64),
      attempt_number: '1',
      qualification: 'fixture_only',
      can_cancel: false,
      session_state: 'running',
      earlier_sessions: 0,
      proposals: [],
      questions: [],
    },
  ],
}
// A cancelled job is not active work, whatever its session still holds.
const activity = { jobs: [], truncated: false }
const noJobs = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}
validate('CaptureSnapshot', batch)
validate('ProcessingSnapshot', snapshot)
validate('ProcessingActivity', activity)

function json(value: unknown) {
  return new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json', [HISTORY_HEADER]: fixtureHistory },
  })
}

function retainedApi(activityAvailable: boolean) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/bootstrap')) {
      return json({
        mode: 'development-key',
        banner: 'Single-operator development mode — not a verified human session',
        status: 'configured',
        actor_id: fixtureScope.actorId,
        target_id: fixtureScope.targetId,
        target_context_id: fixtureScope.targetContextId,
        mutation_enabled: false,
        permission_gate: 'deferred_T11',
        csrf_token: 'a'.repeat(64),
        history_id: fixtureHistory,
      })
    }
    if (path.endsWith('/connection-status')) {
      return json({
        actor_id: fixtureScope.actorId,
        target_id: fixtureScope.targetId,
        target_context_id: fixtureScope.targetContextId,
        target: {
          state: 'unconfigured',
          freshness: 'unobserved',
          observed_at: null,
          failure_code: null,
          navigation_url: null,
          label: null,
        },
      })
    }
    if (path.endsWith('/header-work')) {
      if (!activityAvailable) {
        throw new Error('owned_header_work_unavailable')
      }
      return json({
        actor_id: fixtureScope.actorId,
        target_id: fixtureScope.targetId,
        target_context_id: fixtureScope.targetContextId,
        observed_at: new Date().toISOString(),
        // The open batch lists its current jobs whatever their state, and counts them
        // (`processingHeaderWork` in `header/processing.service.ts`).
        work: [
          {
            kind: 'processing',
            id: held.job_id,
            batch_id: batch.id,
            attempt_id: held.attempt_id,
            stage: 'examine',
            state: 'cancelled',
            input_current: null,
            blocked_code: null,
            steps: [{ stage: 'examine', state: 'cancelled' }],
            steps_complete: false,
          },
        ],
        batch_steps: [
          {
            batch_id: batch.id,
            paused: false,
            lots: 0,
            steps: {
              examine: { ...noJobs, jobs: 1 },
              research: noJobs,
              images: noJobs,
              inventory: noJobs,
            },
          },
        ],
        active_sessions: [
          {
            attempt_id: held.attempt_id,
            batch_id: batch.id,
            job_id: held.job_id,
            stage: 'examine',
            state: 'cancelled',
            selection: null,
            actual_model: null,
            progress: 'responding',
            occupies_lane: true,
            session_state: 'running',
            latest_status: null,
            current: true,
          },
        ],
        paused_batches: [],
        paused_truncated: false,
        work_truncated: false,
        sessions_truncated: false,
      })
    }
    if (path.endsWith('/processing-activity')) {
      if (!activityAvailable) {
        throw new Error('owned_processing_activity_unavailable')
      }
      return json(activity)
    }
    if (path.endsWith('/activity')) {
      return json({ runs: [], truncated: false })
    }
    if (path.endsWith('/processing')) {
      return json(snapshot)
    }
    return json(batch)
  })
}

// The file's first App mount compiles contract validators and injects component styles; paying
// that here keeps it out of the first test's time.
beforeAll(async () => {
  location.hash = `${batch.id}/processing/examine`
  const transport = retainedApi(true)
  try {
    render(<App />)
    await screen.findByText('Agent lane in use', undefined, { timeout: 15_000 })
  } finally {
    cleanup()
    transport.mockRestore()
    sessionStorage.clear()
    history.replaceState(null, '', location.pathname)
  }
}, 30_000)

afterEach(() => {
  vi.restoreAllMocks()
  history.replaceState(null, '', location.pathname)
})

// Renders the whole app through several navigations: about 3 s alone, so 5 s is too tight under load.
// TODO(#774): this test sits at the feature per-test budget, so the file is exempt in allow.json.
test(
  'Processing deep link uses its own workspace and a cancelled job’s held slot still shows',
  { timeout: 15000 },
  async () => {
    location.hash = `${batch.id}/processing/examine`
    const transport = retainedApi(true)
    const user = userEvent.setup()
    render(<App />)
    const tabs = await screen.findByRole(
      'navigation',
      { name: 'Processing steps' },
      { timeout: 5000 },
    )
    const headerTrigger = screen.getByRole('button', { name: 'Workflow activity' })
    expect(tabs).toBeVisible()
    expect(within(tabs).getByRole('link', { name: /^Examine/ })).toHaveAttribute(
      'aria-current',
      'page',
    )
    const batchTabs = screen.getByRole('navigation', { name: 'Batch' })
    expect(within(batchTabs).getByRole('link', { name: /^Processing/ })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(await screen.findByText('Agent lane in use')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
    // Lanes are diagnostics: each job keeps them in its Details.
    await user.click(within(screen.getByRole('dialog')).getAllByText('Details')[0])
    expect(screen.getByText(/Physical lane occupied/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Open processing' })).toHaveAttribute(
      'href',
      `#${batch.id}/processing/overview`,
    )
    expect(screen.queryByRole('heading', { name: 'Exact manual review' })).not.toBeInTheDocument()

    await user.click(within(batchTabs).getByRole('link', { name: 'Capture' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('navigation', { name: 'Processing steps' }),
      ).not.toBeInTheDocument(),
    )
    expect(location.hash).toBe(`#${batch.id}/capture`)
    expect(screen.getByRole('button', { name: 'Workflow activity' })).toBe(headerTrigger)
    await user.click(
      within(screen.getByRole('navigation', { name: 'Batch' })).getByRole('link', {
        name: /^Processing/,
      }),
    )
    await screen.findByRole('navigation', { name: 'Processing steps' })
    expect(location.hash).toBe(`#${batch.id}/processing/overview`)
    expect(transport.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(
      true,
    )
  },
)

test('an unavailable workflow read cannot claim idle or released capacity', async () => {
  location.hash = `${batch.id}/processing/overview`
  retainedApi(false)
  render(<App />)
  await screen.findByText('Status unavailable')
  expect(screen.queryByText(/no agents working/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Processing lane available/)).not.toBeInTheDocument()
})
