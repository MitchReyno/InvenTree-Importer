import { act, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { ProviderSignInFailuresDto, ProviderStatusDto } from '@invimport/contracts'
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

/** Renders the hook, handing its latest state to the test. */
function renderStatus(
  providerStatus: (options?: { refresh?: boolean }) => Promise<ProviderStatusDto>,
  signInFailures?: () => Promise<ProviderSignInFailuresDto>,
  settingsRevision?: string,
) {
  const cache = createServerQueryClient()
  const latest: {
    current?: ProviderStatusState
    shown?: (value: boolean) => void
    /** The agent-settings read the section shows moves to this revision. */
    settings?: (revision: string) => void
  } = {}

  function Probe({ settings }: { settings?: string }) {
    latest.current = useProviderStatus({ providerStatus, signInFailures }, settings)
    return null
  }

  function Host() {
    const [shown, setShown] = useState(true)
    const [settings, setSettings] = useState(settingsRevision)
    latest.shown = setShown
    latest.settings = setSettings
    return shown ? <Probe settings={settings} /> : null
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

/**
 * A status naming the Claude versions in use: a token, and a key the VM has in `key` state. Codex
 * has no row for either method, which the server answers as `unknown` with no version
 * (`intake-server/src/agents/credentials/credential-status.service.ts`, `project`).
 */
function statusWithVersions(
  key: 'saved' | 'refused' | 'unknown' = 'saved',
  settingsRevision = '7',
): ProviderStatusDto {
  const none = { state: 'unknown', version_id: null, saved_at: null, checked_at: null } as const
  return {
    ...status('saved'),
    credentials: {
      settings_revision: settingsRevision,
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

test('every read asks for the credentials in use, so a card can show its key’s status', async () => {
  const providerStatus = vi.fn(async () => statusWithVersions())
  const { latest } = renderStatus(providerStatus)

  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key saved'))
  expect(providerStatus).toHaveBeenCalledWith({ credentials: true })
  expect(latest.current.keys.claude.savedAt).toBe(CHECKED_AT)
  expect(latest.current.keys.codex.pill.word).toBe('No key chosen')
})

test('a refused key says when the VM found it refused', async () => {
  const { latest } = renderStatus(async () => statusWithVersions('refused'))

  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
  expect(latest.current.keys.claude.refusedAt).toBe(CHECKED_AT)
})

test('a status read under older settings than those shown is not handed out, and is read again once', async () => {
  const next = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('saved', '7'))
    .mockReturnValue(next.promise)
  const { latest } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  expect(latest.current.claude.pill.word).toBe('Token saved')

  act(() => latest.settings('8'))

  // Every reader follows the one decision: presence, the key's pill and the subscription's.
  expect(latest.current.inPlace.claude).toMatchObject({
    api_key: undefined,
    subscription: undefined,
  })
  expect(latest.current.keys.claude.pill.word).toBe('Checking…')
  expect(latest.current.claude.pill.word).toBe('Checking…')
  expect(latest.current.readFailed).toBe(false)
  // One plain read is asked for, with no new provider check.
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  expect(providerStatus).toHaveBeenLastCalledWith({ credentials: true })

  next.resolve(statusWithVersions('refused', '8'))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
  expect(latest.current.inPlace.claude.api_key).toBe(true)
  expect(providerStatus).toHaveBeenCalledTimes(2)
})

test('a revision a save told of is needed too, and is kept while the section is closed', async () => {
  const next = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValue(statusWithVersions('saved', '7'))
  const { latest } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  const { settingsAt } = latest.current

  // The section closes with a save still out; the save answers, and names revision 8.
  act(() => latest.shown(false))
  act(() => settingsAt('8'))
  // A lower revision told later changes nothing.
  act(() => settingsAt('6'))
  providerStatus.mockReturnValue(next.promise)
  act(() => latest.shown(true))

  // Opened again over the settings and status from before that save: nothing is offered on them.
  expect(latest.current.inPlace.claude.api_key).toBeUndefined()
  expect(latest.current.claude.pill.word).toBe('Checking…')
  // The read that opening starts is asked under revision 8: no second one is sent for it.
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  next.resolve(statusWithVersions('saved', '8'))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  await act(async () => {})
  // The status is new enough now, but the settings on screen are not: the pair still waits.
  expect(latest.current.inPlace.claude.api_key).toBeUndefined()
  expect(latest.current.claude.pill.word).toBe('Checking…')
  act(() => latest.settings('8'))
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  expect(providerStatus).toHaveBeenCalledTimes(2)
})

test('a read asked under the revision needed is not asked again, whatever its answer', async () => {
  // The bound on the Effect: one plain read for each revision, even if an answer came back older.
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValue(statusWithVersions('saved', '7'))
  const { latest } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  const { settingsAt } = latest.current
  act(() => latest.shown(false))
  act(() => settingsAt('8'))
  act(() => latest.shown(true))

  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  await act(async () => {})
  await act(async () => {})
  expect(providerStatus).toHaveBeenCalledTimes(2)
  expect(latest.current.inPlace.claude.api_key).toBeUndefined()
})

test('a read out when the revision rises is waited for, then read again once if it is older', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const out = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('saved', '7'))
    .mockReturnValueOnce(out.promise)
    .mockResolvedValue(statusWithVersions('saved', '8'))
  const { latest, cache } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  // A poll is out, sent under revision 7, when a save names revision 8.
  act(
    () =>
      void cache.refetchQueries({
        queryKey: serverQueryKey(fixtureScope, 'provider-status'),
        exact: true,
      }),
  )
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  await act(async () => latest.current.settingsAt('8'))
  // A replacing read would be sent within a few turns of the loop; none is.
  await act(() => vi.advanceTimersByTimeAsync(25))
  expect(providerStatus).toHaveBeenCalledTimes(2)

  out.resolve(statusWithVersions('saved', '7'))
  act(() => latest.settings('8'))
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  expect(providerStatus).toHaveBeenCalledTimes(3)
})

test('a plain read discarded for a fresh read’s older answer does not count: the status is read again', async () => {
  const fresh = deferred<ProviderStatusDto>()
  const discarded = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('saved', '8'))
    .mockReturnValueOnce(fresh.promise)
    .mockReturnValueOnce(discarded.promise)
    .mockResolvedValue(statusWithVersions('saved', '9'))
  const { latest } = renderStatus(providerStatus, undefined, '8')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  // This tab's save of a credential starts a fresh read under revision 8, which stays out.
  act(() => latest.current.credentialsSaved(['claude']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  // Another tab saves revision 9; the section is left and opened again over it.
  act(() => latest.settings('9'))
  act(() => latest.shown(false))
  act(() => latest.shown(true))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))

  // The fresh read answers under revision 8 and replaces the read that opening started.
  await act(async () => fresh.resolve(statusWithVersions('saved', '8')))
  discarded.resolve(statusWithVersions('saved', '9'))

  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  expect(providerStatus).toHaveBeenCalledTimes(4)
})

test('a failed read hands out nothing and says it failed', async () => {
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('saved', '7'))
    .mockRejectedValue(new Error('offline'))
  const { latest } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))

  act(() => latest.settings('8'))
  await waitFor(() => expect(latest.current.readFailed).toBe(true))
  expect(latest.current.inPlace.claude.api_key).toBeUndefined()
})

test('no plain read is asked for while a fresh read that will answer is out', async () => {
  const fresh = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<(options?: { refresh?: boolean }) => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('saved', '7'))
    .mockReturnValue(fresh.promise)
  const { latest } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))

  act(() => {
    latest.current.settingsAt('8')
    latest.current.credentialsSaved(['claude'])
    latest.settings('8')
  })
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  expect(providerStatus).toHaveBeenLastCalledWith({ refresh: true, credentials: true })
  fresh.resolve(statusWithVersions('saved', '8'))
  await waitFor(() => expect(latest.current.inPlace.claude.api_key).toBe(true))
  expect(providerStatus).toHaveBeenCalledTimes(2)
})

test('a removal on record outranks a worker answer that still says signed in', async () => {
  // The worker's answer can come from a read that began before the save
  // (`intake-server/src/agents/providers/provider-status-channel.ts` joins a read in flight);
  // the removal's explicit row is read under the stamp (`credential-status.service.ts`).
  const removed: ProviderStatusDto = {
    ...statusWithVersions('saved', '8'),
    codex: {
      state: 'signed_in',
      checked_at: CHECKED_AT,
      refreshing: false,
      last_sign_in_failure: null,
    },
  }
  removed.credentials!.codex.subscription = null
  removed.credentials!.claude.subscription = null
  const { latest } = renderStatus(async () => removed, undefined, '8')

  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Not signed in'))
  expect(latest.current.inPlace.codex.subscription).toBe(false)
  expect(latest.current.claude.pill.word).not.toBe('Token saved')
  expect(latest.current.inPlace.claude.subscription).toBe(false)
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
