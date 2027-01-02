import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { bootstrapReply, healthReply, signInBootstrapReply } from '@invimport/contracts/testing'
import { IntakeRequestError } from '@invimport/contracts/client'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { keyFor, sendRequest } from '#/processing/agent-requests'
import { deferred } from '#/test/deferred'
import { fail, fakeIntake, raw } from '#/test/fake-intake'
import { fixtureHistory } from '#/test/render'
import { useBootstrapLifecycle } from './useBootstrapLifecycle'
import { clearUnsavedDrafts, markUnsavedDraft } from './unsaved-drafts'
import { HistoryChanged, NO_DATABASE_HEADER } from './write-gate'

const HISTORY_B = '70000000-0000-4000-8000-0000000000bb'
const HISTORY_C = '70000000-0000-4000-8000-0000000000cc'

afterEach(() => {
  clearUnsavedDrafts()
})

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(ServerStateProvider, { scope: undefined, children })

/** The page once it holds the server's first bootstrap. */
async function openPage({ unsaved = false } = {}) {
  const intake = fakeIntake({ history: fixtureHistory })
  vi.stubGlobal('fetch', intake.fetch)
  const onDirtyChange = vi.fn()

  const hasUnsavedInput = () => unsaved

  const { result } = renderHook(() => useBootstrapLifecycle({ hasUnsavedInput, onDirtyChange }), {
    wrapper,
  })
  await waitFor(() => expect(result.current.bootstrap?.history_id).toBe(fixtureHistory))

  const now = () => result.current

  const bootstraps = () =>
    intake.requests.filter((request) => request.path === '/api/v1/bootstrap').length

  /** The server restarts on a restored database, and the page hears of it. */
  const restore = (history: string) => {
    intake.setPhase('online', { history })
    act(() => now().writeGate.observeHistory(history))
  }

  return { intake, now, bootstraps, restore, onDirtyChange }
}

/** Holds each bootstrap read from now on until the test releases it. */
function holdBootstrap(intake: ReturnType<typeof fakeIntake>) {
  const held = deferred<void>()
  intake.on('GET /api/v1/bootstrap', async (request) => {
    await held.promise
    return bootstrapReply({ history_id: request.history! })
  })
  return held
}

test('with nothing unsaved, a restored history is adopted once its bootstrap is read', async () => {
  const { now, restore } = await openPage()
  const epoch = now().historyEpoch

  restore(HISTORY_B)
  expect(now().writesBlocked).toBe('history_changed')
  expect(now().bootstrap?.history_id).toBe(fixtureHistory)

  await waitFor(() => expect(now().bootstrap?.history_id).toBe(HISTORY_B))
  expect(now().history).toBe(HISTORY_B)
  expect(now().historyEpoch).toBe(epoch + 1)
  expect(now().boundaryHandoff).toBeNull()
  expect(now().writesBlocked).toBeNull()
})

test('unsaved input holds the earlier bootstrap until the operator loads the restored one', async () => {
  const { now, restore, onDirtyChange } = await openPage({ unsaved: true })

  restore(HISTORY_B)
  expect(now().boundaryHandoff?.state).toBe('reading')
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
  expect(now().bootstrap?.history_id).toBe(fixtureHistory)
  expect(onDirtyChange).not.toHaveBeenCalled()

  act(() => now().boundaryHandoff!.onLoad())
  expect(onDirtyChange).toHaveBeenCalledWith(false)
  expect(now().bootstrap?.history_id).toBe(HISTORY_B)
  expect(now().boundaryHandoff).toBeNull()
})

test('loading a restored history forgets the keys of messages the earlier one never found', async () => {
  const { now, restore } = await openPage({ unsaved: true })
  const message = { jobId: 'job', attemptId: 'attempt', text: 'Before the restore' }
  const miss = new IntakeRequestError(409, 'message_not_committed')
  const lookup = sendRequest(() => Promise.reject(miss), 'batch', { ...message, key: 'old' }, true)
  await expect(lookup).rejects.toBe(miss)

  restore(HISTORY_B)
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
  expect(keyFor(message)).toBe('old')
  act(() => now().boundaryHandoff!.onLoad())
  expect(keyFor(message)).not.toBe('old')
})

test('a second restore drops the bootstrap prepared for the first, even for a load already offered', async () => {
  const { intake, now, restore } = await openPage({ unsaved: true })
  restore(HISTORY_B)
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
  const loadFirst = now().boundaryHandoff!.onLoad

  const held = holdBootstrap(intake)
  restore(HISTORY_C)
  expect(now().boundaryHandoff?.state).toBe('reading')
  act(() => loadFirst())
  expect(now().bootstrap?.history_id).toBe(fixtureHistory)
  expect(now().writesBlocked).toBe('history_changed')

  held.resolve()
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
  act(() => now().boundaryHandoff!.onLoad())
  expect(now().bootstrap?.history_id).toBe(HISTORY_C)
})

test('after one restore is loaded, the next offers nothing until its own bootstrap is read', async () => {
  const { intake, now, restore } = await openPage({ unsaved: true })
  restore(HISTORY_B)
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
  act(() => now().boundaryHandoff!.onLoad())

  const held = holdBootstrap(intake)
  restore(HISTORY_C)
  expect(now().boundaryHandoff?.state).toBe('reading')
  held.resolve()
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
})

test('a refresh joins a bootstrap read already out, while a retry replaces it', async () => {
  const { intake, now, bootstraps, restore } = await openPage({ unsaved: true })
  restore(HISTORY_B)
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
  const held = holdBootstrap(intake)
  const before = bootstraps()

  act(() => now().refreshBootstrap())
  await waitFor(() => expect(bootstraps()).toBe(before + 1))
  act(() => now().refreshBootstrap())
  await act(async () => undefined)
  expect(bootstraps()).toBe(before + 1)

  act(() => now().boundaryHandoff!.onRetry())
  await waitFor(() => expect(bootstraps()).toBe(before + 2))
  held.resolve()
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
})

test('a health probe overtaken by a restore says the history changed, and reports no health', async () => {
  const { intake, now, restore } = await openPage({ unsaved: true })
  const held = deferred<void>()
  intake.on('GET /api/v1/health', async () => {
    await held.promise
    return healthReply()
  })
  const probe = now().readHealth()
  const refused = expect(probe).rejects.toBeInstanceOf(HistoryChanged)
  restore(HISTORY_B)
  held.resolve()
  await refused
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))
})

test('once an update is needed nothing is offered, adopted or read again', async () => {
  const { intake, now, bootstraps, restore } = await openPage()
  act(() => markUnsavedDraft('composer', true))
  restore(HISTORY_B)
  await waitFor(() => expect(now().boundaryHandoff?.state).toBe('read'))

  // Only a reply from another build names a history that isn't a UUID.
  intake.on('GET /api/v1/health', () =>
    raw(
      new Response(JSON.stringify(healthReply()), {
        status: 200,
        headers: { 'content-type': 'application/json', [NO_DATABASE_HEADER]: 'not-a-uuid' },
      }),
    ),
  )
  await act(() =>
    now()
      .readHealth()
      .catch(() => undefined),
  )
  expect(now().writesBlocked).toBe('update_required')
  expect(now().boundaryHandoff).toBeNull()

  const before = bootstraps()
  act(() => markUnsavedDraft('composer', false))
  act(() => now().refreshBootstrap())
  await act(async () => undefined)
  expect(now().bootstrap?.history_id).toBe(fixtureHistory)
  expect(bootstraps()).toBe(before)
})

test('a health reply naming no history asks bootstrap which build answered', async () => {
  const { intake, now, bootstraps } = await openPage()
  const before = bootstraps()
  intake.on('GET /api/v1/health', () =>
    raw(
      new Response(JSON.stringify(healthReply()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  )
  await act(() => now().readHealth())
  await waitFor(() => expect(bootstraps()).toBe(before + 1))
  expect(now().writesBlocked).toBeNull()
})

test('in sign-in mode, a refused read and a check for access each ask bootstrap what access there is', async () => {
  const { intake, now, bootstraps } = await openPage()

  let status: 'configured' | 'access_denied' = 'configured'
  intake.on('GET /api/v1/bootstrap', () =>
    signInBootstrapReply({ history_id: fixtureHistory, status }),
  )
  act(() => now().refreshBootstrap())
  await waitFor(() => expect(now().accessControl).not.toBeNull())

  intake.on('GET /api/v1/batches', () =>
    status === 'configured'
      ? { batches: [], truncated: false }
      : fail(
          403,
          'access_denied',
          'none',
          'Your InvenTree account does not have the permissions required to use Bench Intake.',
        ),
  )
  status = 'access_denied'
  const before = bootstraps()
  const read = now().writeGate.fetch('/api/v1/batches')
  await waitFor(() => expect(now().accessControl?.page.view).not.toBe('working'))
  expect(bootstraps()).toBe(before + 1)

  const checked = deferred<void>()
  intake.on('POST /api/v1/session/check', async () => {
    await checked.promise
    status = 'configured'
    return { status: 'checked' }
  })
  act(() => now().accessControl!.checkAgain())
  await waitFor(() => expect(intake.requests.at(-1)?.path).toBe('/api/v1/session/check'))
  expect(bootstraps()).toBe(before + 1)
  checked.resolve()
  await waitFor(() => expect(bootstraps()).toBe(before + 2))
  await waitFor(() => expect(now().accessControl?.checking).toBe(false))
  expect((await read).status).toBe(200)
  expect(bootstraps()).toBe(before + 2)
})
