import { act, renderHook } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { BUILT_IN_MODEL_CATALOG, type AgentModelCatalogDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { fixtureScope } from '#/test/render'
import { builtinCatalog, CLAUDE_MODELS, modelCatalog, providerCatalog } from '#/test/model-catalog'
import {
  CATALOG_IDLE_POLL_MS,
  CATALOG_OVERDUE_MS,
  CATALOG_SETTLING_POLL_MS,
  useModelCatalog,
  type ModelCatalogSource,
} from './useModelCatalog'

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false })
})

afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

// A list marked as from an earlier sign-in has a read asked for with the mark.
const stale = modelCatalog({
  claude: providerCatalog(CLAUDE_MODELS, { state: 'stale_sign_in', read_underway: true }),
})
const reading = modelCatalog({ claude: providerCatalog(CLAUDE_MODELS, { state: 'reading' }) })

function source(first: AgentModelCatalogDto) {
  return {
    modelCatalog: vi.fn(async () => first),
    refreshModelCatalog: vi.fn(async () => ({
      provider: 'claude' as const,
      authentication: 'subscription' as const,
      stale_sign_in: true,
    })),
  } satisfies ModelCatalogSource
}

function mount(client: ModelCatalogSource, cache = createServerQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ServerStateProvider scope={fixtureScope} client={cache}>
      {children}
    </ServerStateProvider>
  )

  return { cache, ...renderHook(() => useModelCatalog(client), { wrapper }) }
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
  for (let turn = 0; turn < 3; turn++) {
    await act(() => vi.advanceTimersByTimeAsync(0))
  }
}

test('reads each second for 30 s while a read runs, then every 30 s while it lasts', async () => {
  const client = source(reading)
  mount(client)
  await advance(0)
  expect(client.modelCatalog).toHaveBeenCalledTimes(1)
  await advance(29_000)
  expect(client.modelCatalog).toHaveBeenCalledTimes(30)
  await advance(5_000)
  expect(client.modelCatalog).toHaveBeenCalledTimes(31)
  await advance(30_000)
  expect(client.modelCatalog).toHaveBeenCalledTimes(32)
})

test('a view that opened on a current list learns of a stale one, and its recovery, within a minute', async () => {
  const client = source(modelCatalog())
  const { result } = mount(client)
  await advance(0)
  expect(result.current.viewsFor().claude.warns).toBe(true)
  client.modelCatalog.mockResolvedValue(stale)
  await advance(59_000)
  expect(client.modelCatalog).toHaveBeenCalledTimes(1)
  await advance(1_100)
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
  expect(result.current.viewsFor().claude.state).toBe('stale_sign_in')
  expect(result.current.viewsFor().claude.warns).toBe(false)
  client.modelCatalog.mockResolvedValue(modelCatalog())
  await advance(1_000)
  expect(result.current.viewsFor().claude.state).toBe('current')
  expect(result.current.viewsFor().claude.warns).toBe(true)
})

test('focus reads the list before the minute is up, and a hidden tab reads it once shown again', async () => {
  const client = source(modelCatalog())
  mount(client)
  await advance(0)
  act(() => focusManager.setFocused(false))
  act(() => focusManager.setFocused(true))
  await advance(0)
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
  // Hidden, the minute passes with no read; shown again, it reads.
  act(() => focusManager.setFocused(false))
  await advance(120_000)
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
  act(() => focusManager.setFocused(true))
  await advance(0)
  expect(client.modelCatalog).toHaveBeenCalledTimes(3)
})

test('a save that changed a sign-in marks that list stale before its read lands, and asks the server for nothing', async () => {
  const client = source(modelCatalog())
  const { result } = mount(client)
  await advance(0)
  const held = deferred<AgentModelCatalogDto>()
  client.modelCatalog.mockReturnValue(held.promise)
  await act(() => result.current.signInsSaved(['claude']))
  await advance(0)

  // The read it started is still held, and the view already shows the list as stale.
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
  expect(result.current.viewsFor().claude.state).toBe('stale_sign_in')
  expect(result.current.viewsFor().claude.warns).toBe(false)
  // The save asked for its read, so no other is offered meanwhile.
  expect(result.current.viewsFor().claude.reading).toBe(true)
  expect(result.current.viewsFor().codex.state).toBe('current')
  // The server marked the list with the save.
  expect(client.refreshModelCatalog).not.toHaveBeenCalled()
  held.resolve(modelCatalog())
  await advance(0)
  expect(result.current.viewsFor().claude.state).toBe('current')
})

test('a save that changed no sign-in leaves every list as it is', async () => {
  const client = source(modelCatalog())
  const { result } = mount(client)
  await advance(0)
  client.modelCatalog.mockReturnValue(new Promise(() => {}))
  await act(() => result.current.signInsSaved([]))

  expect(result.current.viewsFor().claude.state).toBe('current')
  expect(result.current.viewsFor().codex.state).toBe('current')
})

test('Check again asks for a read and reads the list again', async () => {
  const client = source(modelCatalog())
  const { result } = mount(client)
  await advance(0)
  client.modelCatalog.mockResolvedValue(reading)
  await act(() => result.current.refresh('claude'))
  expect(client.refreshModelCatalog).toHaveBeenCalledExactlyOnceWith({ provider: 'claude' })
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
  await advance(0)
  expect(result.current.viewsFor().claude.state).toBe('reading')
})

test('a list that couldn’t be read raises no warning, from the last read or the built-in list', async () => {
  const client = source(modelCatalog())
  client.modelCatalog.mockRejectedValue(new Error('offline'))
  const { result } = mount(client)
  await advance(0)
  expect(result.current.viewsFor().claude).toMatchObject({
    state: 'unavailable',
    builtin: true,
    warns: false,
  })
})

test('a list read for another sign-in method offers nothing until the saved one’s is read', async () => {
  const client = source(modelCatalog())
  const { result } = mount(client)
  await advance(0)
  expect(
    result.current.viewsFor({ claude: 'subscription', codex: 'subscription' }).claude.warns,
  ).toBe(true)
  expect(
    result.current.viewsFor({ claude: 'api_key', codex: 'subscription' }).claude,
  ).toMatchObject({ waiting: true, warns: false })
})

test('a read asked for by hand is marked on that provider until the list is read again, and a second press sends nothing', async () => {
  const client = source(modelCatalog())
  const asked = deferred<{
    provider: 'claude'
    authentication: 'subscription'
    stale_sign_in: boolean
  }>()
  client.refreshModelCatalog.mockReturnValue(asked.promise)
  const { result } = mount(client)
  await advance(0)
  expect(result.current.viewsFor().claude.asked).toBe(false)

  let first!: Promise<void>
  let second!: Promise<void>
  act(() => {
    first = result.current.refresh('claude')
    // Before the next render: the same handler pressed twice.
    second = result.current.refresh('claude')
  })
  await advance(0)
  expect(client.refreshModelCatalog).toHaveBeenCalledExactlyOnceWith({ provider: 'claude' })
  expect(result.current.viewsFor().claude.asked).toBe(true)
  expect(result.current.viewsFor().codex.asked).toBe(false)

  client.modelCatalog.mockResolvedValue(reading)
  asked.resolve({ provider: 'claude', authentication: 'subscription', stale_sign_in: false })
  await act(async () => {
    await first
    await second
  })
  await advance(0)
  expect(result.current.viewsFor().claude.asked).toBe(false)
  expect(result.current.viewsFor().claude.state).toBe('reading')

  await act(() => result.current.refresh('claude'))
  expect(client.refreshModelCatalog).toHaveBeenCalledTimes(2)
})

test('a read the server refuses to start frees the action again', async () => {
  const client = source(modelCatalog())
  client.refreshModelCatalog.mockRejectedValue(new Error('offline'))
  const { result } = mount(client)
  await advance(0)
  await act(() => result.current.refresh('codex'))
  await advance(0)
  expect(result.current.viewsFor().codex.asked).toBe(false)
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
})

test('a read that didn’t start says so on its own provider until the next attempt', async () => {
  const client = source(modelCatalog())
  client.refreshModelCatalog.mockRejectedValueOnce(new IntakeRequestError(403, 'access_denied'))
  const { result } = mount(client)
  await advance(0)
  await act(() => result.current.refresh('codex'))
  await advance(0)
  expect(result.current.viewsFor().codex.refused).toBe(
    'Couldn’t start the read. Intake refused the request. Reload the page, then try again.',
  )
  expect(result.current.viewsFor().claude.refused).toBeNull()
  // The page's own schedule reads the same list again, which starts and lands nothing.
  await advance(CATALOG_IDLE_POLL_MS + 50)
  expect(client.modelCatalog).toHaveBeenCalledTimes(3)
  expect(result.current.viewsFor().codex.refused).not.toBeNull()

  const taken = deferred<Awaited<ReturnType<typeof client.refreshModelCatalog>>>()
  client.refreshModelCatalog.mockReturnValueOnce(taken.promise)
  let again!: Promise<void>
  act(() => {
    again = result.current.refresh('codex')
  })
  expect(result.current.viewsFor().codex.refused).toBeNull()
  await act(async () => {
    taken.resolve({ provider: 'claude', authentication: 'subscription', stale_sign_in: false })
    await again
  })
  expect(result.current.viewsFor().codex.refused).toBeNull()
})

test('a read refused while the page is closed is said when it opens again', async () => {
  const client = source(modelCatalog())
  const out = deferred<never>()
  client.refreshModelCatalog.mockReturnValueOnce(out.promise)
  const first = mount(client)
  await advance(0)
  act(() => void first.result.current.refresh('codex'))
  first.unmount()
  await act(async () => out.reject(new Error('offline')))
  await advance(0)

  const { result } = mount(client, first.cache)
  await advance(0)
  expect(result.current.viewsFor().codex.refused).toBe('Couldn’t start the read. Try again.')
})

test('a list that lands after a refusal, however its read started, clears it', async () => {
  const client = source(modelCatalog())
  client.refreshModelCatalog.mockRejectedValueOnce(new Error('offline'))
  const { result } = mount(client)
  await advance(0)
  await act(() => result.current.refresh('claude'))
  await advance(0)
  expect(result.current.viewsFor().claude.refused).toBe('Couldn’t start the read. Try again.')
  client.modelCatalog.mockResolvedValue(
    modelCatalog({
      claude: providerCatalog(CLAUDE_MODELS, { read_at: '2030-01-01T00:00:00.000Z' }),
    }),
  )
  await advance(CATALOG_IDLE_POLL_MS + 50)
  expect(result.current.viewsFor().claude.refused).toBeNull()
})

test('a read that ran and failed between two looks clears a refusal', async () => {
  const failed = (attempted_at: string) =>
    modelCatalog({ claude: providerCatalog(CLAUDE_MODELS, { state: 'failed', attempted_at }) })

  const client = source(failed('2026-11-26T09:12:00.000Z'))
  client.refreshModelCatalog.mockRejectedValueOnce(new Error('offline'))
  const { result } = mount(client)
  await advance(0)
  await act(() => result.current.refresh('claude'))
  await advance(0)
  expect(result.current.viewsFor().claude.refused).not.toBeNull()
  client.modelCatalog.mockResolvedValue(failed('2026-11-26T09:20:00.000Z'))
  await advance(CATALOG_IDLE_POLL_MS + 50)
  expect(result.current.viewsFor().claude.refused).toBeNull()
})

test('looking at a signed-out provider again is no read, so its refusal stands', async () => {
  // `projectVersion` in the server's `vm-catalog.service.ts` dates it by the last look at the sign-in.
  const signedOut = (attempted_at: string) =>
    modelCatalog({
      claude: builtinCatalog([...BUILT_IN_MODEL_CATALOG.claude], {
        failure: 'signed_out',
        attempted_at,
      }),
    })

  const client = source(signedOut('2026-11-26T09:12:00.000Z'))
  client.refreshModelCatalog.mockRejectedValueOnce(new Error('offline'))
  const { result } = mount(client)
  await advance(0)
  await act(() => result.current.refresh('claude'))
  await advance(0)
  client.modelCatalog.mockResolvedValue(signedOut('2026-11-26T09:13:00.000Z'))
  await advance(CATALOG_IDLE_POLL_MS + 50)
  expect(client.modelCatalog).toHaveBeenCalledTimes(3)
  expect(result.current.viewsFor().claude.refused).toBe('Couldn’t start the read. Try again.')
})

test('a refusal before any list was read stands for the first list, and clears with the next', async () => {
  const client = source(modelCatalog())
  client.modelCatalog.mockRejectedValue(new Error('offline'))
  client.refreshModelCatalog.mockRejectedValueOnce(new Error('offline'))
  const { cache, result } = mount(client)

  const readList = () =>
    act(() => cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'model-catalog') }))

  await advance(0)
  await act(() => result.current.refresh('claude'))
  await advance(0)
  client.modelCatalog.mockResolvedValue(modelCatalog())
  await readList()
  await advance(0)
  expect(result.current.viewsFor().claude.refused).not.toBeNull()
  client.modelCatalog.mockResolvedValue(
    modelCatalog({
      claude: providerCatalog(CLAUDE_MODELS, { read_at: '2030-01-01T00:00:00.000Z' }),
    }),
  )
  await readList()
  await advance(0)
  expect(result.current.viewsFor().claude.refused).toBeNull()
})

test('a read that runs although its acknowledgement was lost is not said to have failed', async () => {
  const client = source(modelCatalog())
  client.refreshModelCatalog.mockImplementationOnce(async () => {
    client.modelCatalog.mockResolvedValue(reading)
    throw new Error('lost acknowledgement')
  })
  const { result } = mount(client)
  await advance(0)
  await act(() => result.current.refresh('claude'))
  await advance(0)
  expect(result.current.viewsFor().claude.reading).toBe(true)
  expect(result.current.viewsFor().claude.refused).toBeNull()
})

test('a first read is overdue once it has run 10 s, and no longer when its list lands', async () => {
  const first = modelCatalog({
    codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex], { state: 'reading' }),
  })
  const client = source(first)
  const { result } = mount(client)
  await advance(0)
  expect(result.current.viewsFor().codex.waiting).toBe(true)
  expect(result.current.viewsFor().codex.overdue).toBe(false)
  await advance(CATALOG_OVERDUE_MS - 1)
  expect(result.current.viewsFor().codex.overdue).toBe(false)
  await advance(1)
  expect(result.current.viewsFor().codex.overdue).toBe(true)
  // Claude's list is shown, so it is never overdue.
  expect(result.current.viewsFor().claude.overdue).toBe(false)

  client.modelCatalog.mockResolvedValue(modelCatalog())
  await advance(CATALOG_SETTLING_POLL_MS)
  // The next read may already be out; the one after it holds the list.
  await advance(CATALOG_SETTLING_POLL_MS)
  expect(result.current.viewsFor().codex.waiting).toBe(false)
  expect(result.current.viewsFor().codex.overdue).toBe(false)
})

test('a first read started over gets its own 10 s before it may be started over again', async () => {
  const first = modelCatalog({
    codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex], { state: 'reading' }),
  })
  const client = source(first)
  const { result } = mount(client)
  await advance(CATALOG_OVERDUE_MS)
  expect(result.current.viewsFor().codex.overdue).toBe(true)

  await act(() => result.current.refresh('codex'))
  await advance(0)
  // The server still says it reads; the press is not offered again at once.
  expect(result.current.viewsFor().codex).toMatchObject({ asked: false, overdue: false })
  await advance(CATALOG_OVERDUE_MS)
  expect(result.current.viewsFor().codex.overdue).toBe(true)
})

test('a first read that starts while the other provider’s list settles is not overdue early', async () => {
  const client = source(stale)
  const { result } = mount(client)
  await advance(CATALOG_OVERDUE_MS)

  // Claude has settled for 10 s when Codex's first read starts.
  client.modelCatalog.mockResolvedValue({
    ...stale,
    codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex], { state: 'reading' }),
  })
  await advance(CATALOG_SETTLING_POLL_MS)
  await advance(CATALOG_SETTLING_POLL_MS)
  expect(result.current.viewsFor().codex).toMatchObject({ waiting: true, overdue: false })
  await advance(CATALOG_OVERDUE_MS)
  expect(result.current.viewsFor().codex.overdue).toBe(true)
})

test('a list from an earlier sign-in is busy for as long as the server says its read runs', async () => {
  const client = source(stale)
  const { result } = mount(client)
  await advance(0)
  expect(result.current.viewsFor().claude).toMatchObject({ state: 'stale_sign_in', reading: true })

  // The reread failed: the list keeps its state, and nothing runs.
  client.modelCatalog.mockResolvedValue(
    modelCatalog({
      claude: providerCatalog(CLAUDE_MODELS, { state: 'stale_sign_in', failure: 'timeout' }),
    }),
  )
  await advance(CATALOG_SETTLING_POLL_MS)
  await advance(CATALOG_SETTLING_POLL_MS)
  expect(result.current.viewsFor().claude).toMatchObject({
    state: 'stale_sign_in',
    reading: false,
    readFailed: true,
  })
})

test('a start-over the server refused leaves the first read overdue', async () => {
  const first = modelCatalog({
    codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex], { state: 'reading' }),
  })
  const client = source(first)
  client.refreshModelCatalog.mockRejectedValue(new Error('offline'))
  const { result } = mount(client)
  await advance(CATALOG_OVERDUE_MS)
  expect(result.current.viewsFor().codex.overdue).toBe(true)

  await act(() => result.current.refresh('codex'))
  await advance(0)
  expect(result.current.viewsFor().codex).toMatchObject({ asked: false, overdue: true })
  // The read it would have replaced still runs, so only this says the start-over didn't happen.
  expect(result.current.viewsFor().codex.refused).toBe('Couldn’t start the read. Try again.')
})

test('a list read sent before Try again was taken is read again', async () => {
  const idle = modelCatalog({ codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex]) })
  const first = deferred<AgentModelCatalogDto>()
  const client = source(idle)
  client.modelCatalog.mockReturnValueOnce(first.promise)
  const { result } = mount(client)
  await advance(0)
  expect(client.modelCatalog).toHaveBeenCalledTimes(1)

  const asked = act(() => result.current.refresh('codex'))
  await advance(0)
  // The first read answers late, from before the request.
  first.resolve(idle)
  await asked
  await advance(0)
  expect(client.modelCatalog).toHaveBeenCalledTimes(2)
})
