// Fixtures and mounts shared by the ProcessingWorkspace component tests.

import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { validate, type CaptureSnapshotDto, type ProcessingSnapshotDto } from '@invimport/contracts'
import { ProcessingWorkspace } from '#/components/processing/ProcessingWorkspace'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import type { ProcessingClient } from '#/processing/types'
import { useState, useSyncExternalStore } from 'react'
import { createDrawerRestore, type DrawerRestoreStore } from '#/processing/drawer-restore'
import { attemptHeader, history as sessionHistory } from './session-history'

/** A session waiting on the operator, with nothing in its history yet. */
export function waitingHistory() {
  return sessionHistory([], {
    attempts: [attemptHeader({ state: 'waiting_for_user', session_state: 'waiting_input' })],
  })
}

export const batchId = '10000000-0000-4000-8000-000000000001'
export const subjectId = '20000000-0000-4000-8000-000000000002'
export const jobId = '30000000-0000-4000-8000-000000000003'
export const attemptId = '40000000-0000-4000-8000-000000000004'
export const questionId = '50000000-0000-4000-8000-000000000005'
export const scope: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: '60000000-0000-4000-8000-000000000006',
  targetId: '70000000-0000-4000-8000-000000000007',
  targetContextId: '80000000-0000-4000-8000-000000000008',
}
export const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: batchId,
  source_id: '90000000-0000-4000-8000-000000000009',
  title: 'Packet questions',
  revision: '8',
  archived: false,
  updated_at: '2026-11-02T00:00:00Z',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  defaults: { location: { mode: 'clear' } },
  parts: [],
  notes: [],
  observations: [],
  lots: [
    {
      ...OPERATOR_LOT,
      id: subjectId,
      label: 'Packet A',
      revision: '3',
      contribution_key: 'a0000000-0000-4000-8000-000000000001',
      part_subject_id: null,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    },
  ],
  cursor: { stream_id: 'b0000000-0000-4000-8000-000000000002', sequence: '8' },
}
export const snapshot: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  archived: false,
  cursor: batch.cursor,
  jobs: [
    {
      id: jobId,
      subject_id: subjectId,
      stage: 'examine',
      revision: '2',
      state: 'waiting_for_user',
      attempt_id: attemptId,
      input_sha256: 'a'.repeat(64),
      attempt_number: '1',
      qualification: 'fixture_only',
      can_cancel: true,
      proposals: [],
      questions: [
        {
          id: questionId,
          job_id: jobId,
          attempt_id: attemptId,
          input_sha256: 'a'.repeat(64),
          revision: '1',
          state: 'open',
          subject_id: subjectId,
          schema_version: 'bench-intake-question/2',
          fields: ['quantity'],
          reason: 'The label is unclear.',
          steps: [
            {
              id: 'count',
              prompt: 'How many are in Packet A?',
              assumption: 'Ten, as the label says.',
              answer: { kind: 'number' },
            },
          ],
        },
      ],
    },
  ],
}
validate('CaptureSnapshot', batch)
validate('ProcessingSnapshot', snapshot)

export function clientFixture() {
  return {
    read: vi.fn().mockResolvedValue(snapshot),
    start: vi
      .fn()
      .mockResolvedValue({ batch_id: batchId, job_ids: [jobId], attempt_ids: [attemptId] }),
    cancel: vi
      .fn()
      .mockResolvedValue({ batch_id: batchId, job_ids: [jobId], attempt_ids: [attemptId] }),
    answer: vi.fn().mockResolvedValue({
      answer_id: 'c0000000-0000-4000-8000-000000000003',
      question_id: questionId,
      attempt_id: attemptId,
      capture_revision: '9',
      command_id: 'd0000000-0000-4000-8000-000000000004',
    }),
  } satisfies ProcessingClient
}

export function deferredRead() {
  let resolve: (value: ProcessingSnapshotDto) => void = () => {
    throw new Error('deferred_read_not_ready')
  }

  const promise = new Promise<ProcessingSnapshotDto>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}

// The job reads its marking, so its attempt detail is on the Examine step page.
export function mount(client: ProcessingClient, cache = createServerQueryClient(), shown = batch) {
  const dirty = vi.fn()
  const navigate = vi.fn()
  const view = render(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace
        batch={shown}
        client={client}
        view="examine"
        questionId={questionId}
        navigate={navigate}
        onDirtyChange={dirty}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  return { cache, dirty, navigate, rerender: view.rerender }
}

export function mountView(
  client: ProcessingClient,
  view: 'overview' | 'examine' | 'research',
  sessionId?: string,
) {
  const queryClient = createServerQueryClient()

  const element = (session?: string) => (
    <ServerStateProvider scope={scope} client={queryClient}>
      <ProcessingWorkspace
        batch={batch}
        client={client}
        view={view}
        sessionId={session}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>
  )

  const mounted = render(element(sessionId))
  return {
    queryClient,
    rerenderWith: (session?: string) => mounted.rerender(element(session)),
  }
}

function subscribeHash(listener: () => void) {
  addEventListener('hashchange', listener)
  return () => removeEventListener('hashchange', listener)
}

/**
 * Stands in for Batch: Processing remounts on every save, keyed as Batch keys it, and reads its
 * session link from the URL; the drawer restore store lives above that key.
 */
/** How the harness's reload behaves; a failed reload in Batch leaves Processing mounted. */
type ReloadControl = { remount: boolean }

function RemountingWorkspace({
  client,
  dirty,
  pinnedQuestionId,
  reload,
  drawerRestore,
}: {
  client: ProcessingClient
  dirty: (value: boolean) => void
  pinnedQuestionId?: string
  reload: ReloadControl
  drawerRestore: DrawerRestoreStore
}) {
  const [reset, setReset] = useState(0)
  const [shown, setShown] = useState(true)
  const hash = useSyncExternalStore(subscribeHash, () => location.hash)
  const sessionId = new URLSearchParams(hash.split('?')[1] ?? '').get('session')

  // As Batch's reload: only a reload that re-keys Processing carries the drawer across.
  async function onSaved() {
    if (reload.remount) {
      drawerRestore.carry()
      setReset((count) => count + 1)
    }
  }

  return (
    <>
      {/* Leaving Processing and coming back, as another batch tab would. */}
      <button type="button" onClick={() => setShown((value) => !value)}>
        Toggle Processing
      </button>
      {shown && (
        <ProcessingWorkspace
          key={`${batch.id}:${batch.revision}:${reset}`}
          batch={batch}
          client={client}
          view="research"
          sessionId={sessionId}
          questionId={pinnedQuestionId}
          navigate={vi.fn()}
          onDirtyChange={dirty}
          onSaved={onSaved}
          drawerRestore={drawerRestore}
        />
      )}
    </>
  )
}

/** Opens the Research drawer from a session link unless `fromRow` leaves it to the session row. */
export function mountSessionDrawer(
  read: ProcessingSnapshotDto,
  pinnedQuestionId?: string,
  { fromRow = false } = {},
) {
  history.replaceState(
    null,
    '',
    `#${batchId}/processing/research${fromRow ? '' : `?session=${jobId}`}`,
  )
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(read),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } satisfies ProcessingClient
  const cache = createServerQueryClient()
  cache.setDefaultOptions({
    queries: { ...cache.getDefaultOptions().queries, networkMode: 'online' },
  })
  const dirty = vi.fn()
  const reload: ReloadControl = { remount: true }
  // Batch's store, above Processing's key; a test can reload from another tab through it.
  const drawerRestore = createDrawerRestore()
  render(
    <ServerStateProvider scope={scope} client={cache}>
      <RemountingWorkspace
        client={client}
        dirty={dirty}
        pinnedQuestionId={pinnedQuestionId}
        reload={reload}
        drawerRestore={drawerRestore}
      />
    </ServerStateProvider>,
  )
  return {
    client,
    cache,
    dirty,
    reload,
    drawerRestore,
    key: serverQueryKey(scope, 'processing', batchId),
  }
}
