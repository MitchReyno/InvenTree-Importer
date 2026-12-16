import { act, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type {
  AgentProviderId,
  ProviderCheckDto,
  ProviderCheckResultDto,
  ProviderSignInFailuresDto,
  ProviderStatusDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import { POLL_MS, useProviderStatus, type ProviderStatusState } from './useProviderStatus'
import { READ_FAILED } from './provider-status'

const CHECKED_AT = '2026-11-24T05:00:00.000Z'

function status(
  claude: 'saved' | 'not_saved',
  codex: ProviderStatusDto['codex'] = {
    state: 'signed_out',
    checked_at: CHECKED_AT,
    refreshing: false,
    last_sign_in_failure: null,
  },
): ProviderStatusDto {
  return {
    claude:
      claude === 'saved'
        ? { state: 'saved', saved_at: null, checked_at: CHECKED_AT, last_sign_in_failure: null }
        : { state: 'not_saved', checked_at: CHECKED_AT, last_sign_in_failure: null },
    codex,
    read_at: CHECKED_AT,
  }
}

const codexRefreshing: ProviderStatusDto['codex'] = {
  state: 'signed_in',
  checked_at: CHECKED_AT,
  refreshing: true,
  last_sign_in_failure: null,
}

const codexChecking: ProviderStatusDto['codex'] = {
  state: 'unknown',
  reason: 'checking',
  last_sign_in_failure: null,
}

type CheckProvider = (
  provider: AgentProviderId,
  check: ProviderCheckDto,
) => Promise<ProviderCheckResultDto>

/** The check route's answer for a version the provider takes: it names what was asked. */
const accepted: CheckProvider = async (provider, check) => ({
  provider,
  ...check,
  result: 'accepted',
})

/** Renders the hook, handing its latest state to the test. */
function renderStatus(
  providerStatus: (options?: { refresh?: boolean }) => Promise<ProviderStatusDto>,
  signInFailures?: () => Promise<ProviderSignInFailuresDto>,
  checkProvider?: CheckProvider,
) {
  const cache = createServerQueryClient()
  const latest: { current?: ProviderStatusState; shown?: (value: boolean) => void } = {}

  function Probe() {
    latest.current = useProviderStatus({ providerStatus, signInFailures, checkProvider })
    return null
  }

  function Host() {
    const [shown, setShown] = useState(true)
    latest.shown = setShown
    return shown ? <Probe /> : null
  }

  render(<Host />, { cache })
  return { cache, latest: latest as Required<typeof latest> }
}

afterEach(() => {
  vi.useRealTimers()
})

test('a sign-in change in the same moment as Check again still gets a fresh read of its own', async () => {
  const first = deferred<ProviderStatusDto>()
  const calls: boolean[] = []
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    if (calls.length === 2) {
      return first.promise
    }
    // The change's own fresh read finds a token saved again elsewhere since.
    return status('saved')
  })
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => {
    void latest.current.checkAgain()
    latest.current.signInChanged('claude', 'not_saved')
  })
  expect(latest.current.claude.pill.word).toBe('No token')
  // Both joined the first fresh read, which answers with the VM before the change; the change
  // then asks again with a fresh read of its own, which settles it.
  await act(async () => first.resolve(status('saved')))
  await waitFor(() => expect(calls.filter(Boolean).length).toBeGreaterThanOrEqual(2))
  // Settled by its own read, the card follows the VM again.
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))
  expect(calls.at(-1)).toBe(true)
  expect(providerStatus).toHaveBeenCalledTimes(3)
})

const FAILURE = {
  attempt_id: '30000000-0000-4000-8000-000000000001',
  failure_id: '30000000-0000-4000-8000-000000000002',
  failed_at: '2026-11-24T05:01:00.000Z',
}

test('the last-session line from its own read stands when the status read fails', async () => {
  const providerStatus = vi.fn(async () => {
    throw new Error('status unavailable')
  })
  const signInFailures = vi.fn(async () => ({ claude: null, codex: FAILURE }))
  const { latest } = renderStatus(providerStatus, signInFailures)
  await waitFor(() => expect(latest.current.codex.pill.word).toBe(READ_FAILED.word))
  expect(latest.current.codex.failedAt).toBe(FAILURE.failed_at)
})

test('a failed refresh of the last-session line hides the line it retained', async () => {
  let fail = false
  const signInFailures = vi.fn(async () => {
    if (fail) {
      throw new Error('summary unavailable')
    }
    return { claude: null, codex: FAILURE }
  })
  const { cache, latest } = renderStatus(async () => status('saved'), signInFailures)
  await waitFor(() => expect(latest.current.codex.failedAt).toBe(FAILURE.failed_at))
  fail = true
  await act(() =>
    cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'provider-sign-in-failures') }),
  )
  await waitFor(() => expect(latest.current.codex.failedAt).toBeNull())
})

test('after Check again, a refetch of the status read sends a plain read, never the forced one', async () => {
  const calls: boolean[] = []
  const forced = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    return options?.refresh ? forced.promise : status('saved')
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  let checked!: Promise<void>
  act(() => {
    checked = latest.current.checkAgain()
  })
  await waitFor(() => expect(calls).toEqual([false, true]))
  // The provider UI closes while the check is out, so no observer supplies the plain fetcher.
  act(() => latest.shown(false))
  await act(async () => {
    forced.resolve(status('saved'))
    await checked
  })
  await act(() =>
    cache.refetchQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
      type: 'all',
    }),
  )
  expect(calls).toEqual([false, true, false])
})

test('a plain read that started while a fresh read was out never replaces its answer', async () => {
  const calls: boolean[] = []
  const fresh = deferred<ProviderStatusDto>()
  const plain = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    if (calls.length === 1) {
      return status('saved')
    }
    return options?.refresh ? fresh.promise : plain.promise
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.signInChanged('claude', 'not_saved'))
  await waitFor(() => expect(calls).toEqual([false, true]))
  let refetched!: Promise<void>
  act(() => {
    refetched = cache.refetchQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
  })
  await waitFor(() => expect(calls).toEqual([false, true, false]))
  await act(async () => {
    fresh.resolve(status('not_saved'))
  })
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('No token'))
  // The plain read lands last, carrying the state from before the fresh read.
  await act(async () => {
    plain.resolve(status('saved'))
    await refetched
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const held = cache.getQueryData<{ status: ProviderStatusDto }>(
    serverQueryKey(fixtureScope, 'provider-status'),
  )
  expect(held?.status.claude.state).toBe('not_saved')
  expect(latest.current.claude.pill.word).toBe('No token')
})

test('a plain read that started while a fresh read was out and then fails leaves its answer standing', async () => {
  const calls: boolean[] = []
  const fresh = deferred<ProviderStatusDto>()
  const plain = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    if (calls.length === 1) {
      return status('saved')
    }
    return options?.refresh ? fresh.promise : plain.promise
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.signInChanged('claude', 'not_saved'))
  await waitFor(() => expect(calls).toEqual([false, true]))
  let refetched!: Promise<void>
  act(() => {
    refetched = cache.refetchQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
  })
  await waitFor(() => expect(calls).toEqual([false, true, false]))
  await act(async () => {
    fresh.resolve(status('not_saved'))
  })
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('No token'))
  await act(async () => {
    plain.reject(new Error('status unavailable'))
    await refetched.catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  expect(cache.getQueryState(serverQueryKey(fixtureScope, 'provider-status'))?.status).toBe(
    'success',
  )
  expect(latest.current.claude.pill.word).toBe('No token')
})

test('a section reopened while a fresh read is out never lets its first plain read replace it', async () => {
  const calls: boolean[] = []
  const fresh = deferred<ProviderStatusDto>()
  const plain = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    if (calls.length === 1) {
      return status('saved')
    }
    return options?.refresh ? fresh.promise : plain.promise
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.signInChanged('claude', 'not_saved'))
  await waitFor(() => expect(calls).toEqual([false, true]))
  act(() => latest.shown(false))
  // Reopening reads the stale status again while the fresh read is still out.
  await cache.invalidateQueries({
    queryKey: serverQueryKey(fixtureScope, 'provider-status'),
    exact: true,
  })
  act(() => latest.shown(true))
  await waitFor(() => expect(calls).toEqual([false, true, false]))
  await act(async () => {
    fresh.resolve(status('not_saved'))
  })
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('No token'))
  await act(async () => {
    plain.resolve(status('saved'))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const held = cache.getQueryData<{ status: ProviderStatusDto }>(
    serverQueryKey(fixtureScope, 'provider-status'),
  )
  expect(held?.status.claude.state).toBe('not_saved')
  expect(latest.current.claude.pill.word).toBe('No token')
})

test.each([
  [
    'answers',
    (plain: ReturnType<typeof deferred<ProviderStatusDto>>) => plain.resolve(status('saved')),
  ],
  [
    'fails',
    (plain: ReturnType<typeof deferred<ProviderStatusDto>>) =>
      plain.reject(new Error('status unavailable')),
  ],
])(
  'a plain read that %s after a newer fresh read failed leaves that failure showing',
  async (_outcome, land) => {
    const calls: boolean[] = []
    const fresh = deferred<ProviderStatusDto>()
    const plain = deferred<ProviderStatusDto>()
    const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
      calls.push(options?.refresh === true)
      if (calls.length === 1) {
        return status('saved')
      }
      return options?.refresh ? fresh.promise : plain.promise
    })
    const { cache, latest } = renderStatus(providerStatus)
    await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

    let checked!: Promise<void>
    act(() => {
      checked = latest.current.checkAgain()
    })
    await waitFor(() => expect(calls).toEqual([false, true]))
    act(() => latest.shown(false))
    await cache.invalidateQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
    act(() => latest.shown(true))
    await waitFor(() => expect(calls).toEqual([false, true, false]))
    await act(async () => {
      fresh.reject(new Error('status unavailable'))
      await checked
    })
    // The reopened section's plain read is still out, so the card says Checking… meanwhile.
    await waitFor(() =>
      expect(cache.getQueryState(serverQueryKey(fixtureScope, 'provider-status'))?.status).toBe(
        'error',
      ),
    )
    await act(async () => {
      land(plain)
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(cache.getQueryState(serverQueryKey(fixtureScope, 'provider-status'))?.status).toBe(
      'error',
    )
    expect(latest.current.claude.pill.word).toBe(READ_FAILED.word)
  },
)

test.each([
  [
    'answers',
    (plain: ReturnType<typeof deferred<ProviderStatusDto>>) => plain.resolve(status('saved')),
  ],
  [
    'fails',
    (plain: ReturnType<typeof deferred<ProviderStatusDto>>) =>
      plain.reject(new Error('status unavailable')),
  ],
])(
  'a newer fresh read’s failure cancels a plain read still out, which then %s without covering it',
  async (_outcome, land) => {
    const calls: boolean[] = []
    const fresh = deferred<ProviderStatusDto>()
    const plain = deferred<ProviderStatusDto>()
    const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
      calls.push(options?.refresh === true)
      if (calls.length === 1) {
        return status('saved')
      }
      return options?.refresh ? fresh.promise : plain.promise
    })
    const { cache, latest } = renderStatus(providerStatus)
    await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

    let checked!: Promise<void>
    act(() => {
      checked = latest.current.checkAgain()
    })
    await waitFor(() => expect(calls).toEqual([false, true]))
    act(() => latest.shown(false))
    await cache.invalidateQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
    act(() => latest.shown(true))
    await waitFor(() => expect(calls).toEqual([false, true, false]))
    await act(async () => {
      fresh.reject(new Error('status unavailable'))
      await checked
    })
    // Published with the plain read cancelled, so nothing it returns can follow the failure.
    const standing = cache.getQueryState(serverQueryKey(fixtureScope, 'provider-status'))
    expect(standing?.status).toBe('error')
    expect(standing?.fetchStatus).toBe('idle')
    await act(async () => {
      land(plain)
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(cache.getQueryState(serverQueryKey(fixtureScope, 'provider-status'))?.status).toBe(
      'error',
    )
    expect(latest.current.claude.pill.word).toBe(READ_FAILED.word)
  },
)

test('the newest of two sign-in changes in one millisecond is settled by its own failed read', async () => {
  let reads = 0
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    reads++
    if (options?.refresh) {
      throw new Error('status unavailable')
    }
    return status('saved')
  })
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  // The clock stands still, so the second change's number is one past the millisecond.
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  try {
    act(() => {
      latest.current.signInChanged('claude', 'not_saved')
      latest.current.signInChanged('claude', 'saved')
    })
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3))
    await waitFor(() => expect(latest.current.claude.pill.word).toBe(READ_FAILED.word))
  } finally {
    now.mockRestore()
  }
})

test('an older fresh read that fails after a newer one answered leaves the newer run waiting', async () => {
  const older = deferred<ProviderStatusDto>()
  const calls: boolean[] = []
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    if (calls.length === 1) {
      return status('saved')
    }
    return calls.length === 2 ? older.promise : status('saved', codexRefreshing)
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Not signed in'))

  act(() => latest.current.signInChanged('codex', 'signed_in'))
  await waitFor(() => expect(calls).toEqual([false, true]))
  act(() => latest.current.signInChanged('codex', 'signed_in'))
  await waitFor(() => expect(calls.filter(Boolean).length).toBe(2))
  await waitFor(() => expect(latest.current.codex.refreshing).toBe(true))
  await act(async () => {
    older.reject(new Error('status unavailable'))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  expect(latest.current.codex.pill.word).toBe('Signed in')
  expect(latest.current.codex.refreshing).toBe(true)
  const held = cache.getQueryData<{ run?: { ended: boolean } }>(
    serverQueryKey(fixtureScope, 'provider-status'),
  )
  expect(held?.run?.ended).toBe(false)
})

test('a fresh read cancelled by a live hint asks again instead of settling on a plain read', async () => {
  const held = deferred<ProviderStatusDto>()
  const calls: boolean[] = []
  const providerStatus = vi.fn(async (options?: { refresh?: boolean }) => {
    calls.push(options?.refresh === true)
    if (calls.length === 2) {
      return held.promise
    }
    return status(calls.length === 1 ? 'saved' : 'not_saved')
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.signInChanged('claude', 'not_saved'))
  await waitFor(() => expect(calls).toEqual([false, true]))
  // Another fresh read cancels the one running, this one included.
  await act(() =>
    cache.cancelQueries({ queryKey: serverQueryKey(fixtureScope, 'provider-status') }),
  )
  await waitFor(() => expect(calls.filter(Boolean).length).toBe(2))
  expect(latest.current.claude.pill.word).toBe('No token')
})

test('a failed read ends a run, so coming back starts a new one rather than reviving a change', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })

  let answer: () => Promise<ProviderStatusDto> = async () => status('saved')

  const providerStatus = vi.fn(() => answer())
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Not signed in'))

  // Signed in; the VM's check of the new account runs, so the card shows the confirmation.
  answer = async () => status('saved', codexRefreshing)
  act(() => latest.current.signInChanged('codex', 'signed_in'))
  await waitFor(() => expect(latest.current.codex.refreshing).toBe(true))
  expect(latest.current.codex.pill.word).toBe('Signed in')

  // The next read fails: the wait ends, and the card says so, aloud too.
  answer = async () => {
    throw new Error('status_read_failed')
  }
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Status unavailable'))
  expect(latest.current.codex.announcement).toBe('Codex: Status unavailable')

  // Leaving and coming back while the VM still checks: its own checking, not the old change.
  act(() => latest.shown(false))
  answer = async () => status('saved', codexChecking)
  act(() => latest.shown(true))
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Checking…'))
  expect(latest.current.codex.refreshing).toBe(false)
})

const TOKEN_VERSION = '81000000000040008000000000000001'
const KEY_VERSION = '82000000000040008000000000000002'

/** A status naming the Claude versions in use: a token, and a key the VM has in `key` state. */
function statusWithVersions(key: 'saved' | 'refused' | 'unknown' = 'saved'): ProviderStatusDto {
  const none = { state: 'not_saved', version_id: null, saved_at: null, checked_at: null } as const
  return {
    ...status('saved'),
    credentials: {
      claude: {
        subscription: TOKEN_VERSION,
        api_key: {
          state: key,
          version_id: KEY_VERSION,
          saved_at: CHECKED_AT,
          checked_at: CHECKED_AT,
        },
      },
      codex: { api_key: none },
    },
  }
}

test('every read asks for the credentials in use, so a card can name the version it shows', async () => {
  const providerStatus = vi.fn(async () => statusWithVersions())
  const { latest } = renderStatus(providerStatus)

  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key saved'))
  expect(providerStatus).toHaveBeenCalledWith({ credentials: true })
  expect(latest.current.keys.claude.savedAt).toBe(CHECKED_AT)
  expect(latest.current.keys.codex.pill.word).toBe('No key')
})

test('a refused key says when the VM found it refused', async () => {
  const { latest } = renderStatus(async () => statusWithVersions('refused'))

  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
  expect(latest.current.keys.claude.refusedAt).toBe(CHECKED_AT)
})

test('Check again sends the method and version the card shows, then reads without a refresh', async () => {
  const providerStatus = vi.fn<
    (options?: { refresh?: boolean; credentials?: boolean }) => Promise<ProviderStatusDto>
  >(async () => statusWithVersions('unknown'))
  const checkProvider = vi.fn(accepted)
  const { latest } = renderStatus(providerStatus, undefined, checkProvider)
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key not checked'))

  providerStatus.mockImplementation(async () => statusWithVersions('saved'))
  await act(() => latest.current.checkAgain({ provider: 'claude', authentication: 'api_key' }))

  expect(checkProvider).toHaveBeenCalledExactlyOnceWith('claude', {
    authentication: 'api_key',
    version_id: KEY_VERSION,
  })
  expect(latest.current.keys.claude.pill.word).toBe('Key saved')
  expect(latest.current.checkRefused).toBeUndefined()
  // The check itself asked the VM, so no read asks for the status read's own refresh.
  expect(providerStatus.mock.calls.map(([options]) => options)).toEqual([
    { credentials: true },
    { credentials: true },
  ])

  await act(() => latest.current.checkAgain({ provider: 'claude', authentication: 'subscription' }))
  expect(checkProvider).toHaveBeenLastCalledWith('claude', {
    authentication: 'subscription',
    version_id: TOKEN_VERSION,
  })
})

test('a version another tab’s save replaced is not checked: the status is read again and nothing is reported', async () => {
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const checkProvider = vi.fn(async () => {
    throw new IntakeRequestError(409, 'credential_changed')
  })
  const { latest } = renderStatus(providerStatus, undefined, checkProvider)
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key not checked'))

  providerStatus.mockImplementation(async () => statusWithVersions('saved'))
  await act(() => latest.current.checkAgain({ provider: 'claude', authentication: 'api_key' }))

  expect(providerStatus).toHaveBeenCalledTimes(2)
  expect(latest.current.keys.claude.pill.word).toBe('Key saved')
  expect(latest.current.checkRefused).toBeUndefined()
})

test('a check the server couldn’t carry out is reported for its provider until the next one', async () => {
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const checkProvider = vi
    .fn<CheckProvider>(accepted)
    .mockRejectedValueOnce(new IntakeRequestError(503, 'credential_unavailable'))
  const { latest } = renderStatus(providerStatus, undefined, checkProvider)
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key not checked'))

  await act(() => latest.current.checkAgain({ provider: 'claude', authentication: 'api_key' }))
  expect(latest.current.checkRefused).toBe('claude')
  // The status is still read, so the card shows what the VM says now.
  expect(providerStatus).toHaveBeenCalledTimes(2)

  await act(() => latest.current.checkAgain({ provider: 'claude', authentication: 'api_key' }))
  expect(latest.current.checkRefused).toBeUndefined()
})

test('a sign-in with no version in use is checked by the status read’s own refresh', async () => {
  const providerStatus = vi.fn(async () => status('saved'))
  const checkProvider = vi.fn(accepted)
  const { latest } = renderStatus(providerStatus, undefined, checkProvider)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  await act(() => latest.current.checkAgain({ provider: 'codex', authentication: 'subscription' }))

  expect(checkProvider).not.toHaveBeenCalled()
  expect(providerStatus).toHaveBeenLastCalledWith({ refresh: true, credentials: true })
})

test('a token a dialog just saved says nothing of the key: after a failed read the key waits for the next', async () => {
  const next = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValue(next.promise)
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Status unavailable'))

  act(() => latest.current.signInChanged('claude', 'saved'))

  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))
  expect(latest.current.keys.claude.pill.word).toBe('Checking…')
  next.resolve(statusWithVersions('refused'))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
})
