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

type CheckProvider = (
  provider: AgentProviderId,
  check: ProviderCheckDto,
) => Promise<ProviderCheckResultDto>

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
  providerStatus: () => Promise<ProviderStatusDto>,
  signInFailures?: () => Promise<ProviderSignInFailuresDto>,
  settingsRevision?: string,
  checkProvider?: CheckProvider,
) {
  const cache = createServerQueryClient()
  const latest: {
    current?: ProviderStatusState
    shown?: (value: boolean) => void
    /** The agent-settings read the section shows moves to this revision. */
    settings?: (revision: string) => void
  } = {}

  function Probe({ settings }: { settings?: string }) {
    latest.current = useProviderStatus({ providerStatus, signInFailures, checkProvider }, settings)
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

test('a saved change in the same moment as Check again still gets a fresh read of its own', async () => {
  const first = deferred<ProviderStatusDto>()
  let reads = 0
  const providerStatus = vi.fn(async () => {
    reads++
    if (reads === 2) {
      return first.promise
    }
    // The change's own fresh read finds the token the save put in use.
    return status('saved')
  })
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => {
    void latest.current.checkAgain('claude', 'subscription')
    latest.current.credentialsSaved(['claude'])
  })
  expect(latest.current.claude.pill.word).toBe('Checking…')
  // Both joined the first fresh read, which answers with the VM before the change; the change
  // then asks again with a fresh read of its own, which settles it.
  await act(async () => first.resolve(status('not_saved')))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
  // Settled by its own read, the card follows the VM again.
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))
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

type Deferred = ReturnType<typeof deferred<ProviderStatusDto>>

/** The first read answers a saved token; the second is the fresh read; every later one is plain. */
function secondReadIsFresh(fresh: Deferred, plain: Deferred) {
  let reads = 0

  return async () => {
    reads++
    if (reads === 1) {
      return status('saved')
    }
    return reads === 2 ? fresh.promise : plain.promise
  }
}

test('a plain read that started while a fresh read was out never replaces its answer', async () => {
  const fresh = deferred<ProviderStatusDto>()
  const plain = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(secondReadIsFresh(fresh, plain))
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.credentialsSaved(['claude']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  let refetched!: Promise<void>
  act(() => {
    refetched = cache.refetchQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
  })
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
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
  const fresh = deferred<ProviderStatusDto>()
  const plain = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(secondReadIsFresh(fresh, plain))
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.credentialsSaved(['claude']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  let refetched!: Promise<void>
  act(() => {
    refetched = cache.refetchQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
  })
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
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
  const fresh = deferred<ProviderStatusDto>()
  const plain = deferred<ProviderStatusDto>()
  const providerStatus = vi.fn(secondReadIsFresh(fresh, plain))
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.credentialsSaved(['claude']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  act(() => latest.shown(false))
  // Reopening reads the stale status again while the fresh read is still out.
  await cache.invalidateQueries({
    queryKey: serverQueryKey(fixtureScope, 'provider-status'),
    exact: true,
  })
  act(() => latest.shown(true))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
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
    const fresh = deferred<ProviderStatusDto>()
    const plain = deferred<ProviderStatusDto>()
    const providerStatus = vi.fn(secondReadIsFresh(fresh, plain))
    const { cache, latest } = renderStatus(providerStatus)
    await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

    let checked!: Promise<void>
    act(() => {
      checked = latest.current.checkAgain('claude', 'subscription')
    })
    await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
    act(() => latest.shown(false))
    await cache.invalidateQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
    act(() => latest.shown(true))
    await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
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
    const fresh = deferred<ProviderStatusDto>()
    const plain = deferred<ProviderStatusDto>()
    const providerStatus = vi.fn(secondReadIsFresh(fresh, plain))
    const { cache, latest } = renderStatus(providerStatus)
    await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

    let checked!: Promise<void>
    act(() => {
      checked = latest.current.checkAgain('claude', 'subscription')
    })
    await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
    act(() => latest.shown(false))
    await cache.invalidateQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
    act(() => latest.shown(true))
    await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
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

test('the newest of two saved changes in one millisecond is settled by its own failed read', async () => {
  let reads = 0
  const providerStatus = vi.fn(async () => {
    reads++
    if (reads > 1) {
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
      latest.current.credentialsSaved(['claude'])
      latest.current.credentialsSaved(['claude'])
    })
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3))
    await waitFor(() => expect(latest.current.claude.pill.word).toBe(READ_FAILED.word))
  } finally {
    now.mockRestore()
  }
})

test('an older fresh read that fails after a newer one answered leaves the newer run waiting', async () => {
  const older = deferred<ProviderStatusDto>()
  let reads = 0
  const providerStatus = vi.fn(async () => {
    reads++
    if (reads === 1) {
      return status('saved')
    }
    return reads === 2 ? older.promise : status('saved', codexRefreshing)
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Not signed in'))

  const runEnded = () =>
    cache.getQueryData<{ run?: { ended: boolean } }>(
      serverQueryKey(fixtureScope, 'provider-status'),
    )?.run?.ended

  act(() => latest.current.credentialsSaved(['codex']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  act(() => latest.current.credentialsSaved(['codex']))
  await waitFor(() => expect(runEnded()).toBe(false))
  await act(async () => {
    older.reject(new Error('status unavailable'))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  // Still waiting on the VM's check of the newer change, not failed by the older read.
  expect(latest.current.codex.pill.word).toBe('Checking…')
  const held = cache.getQueryData<{ run?: { ended: boolean } }>(
    serverQueryKey(fixtureScope, 'provider-status'),
  )
  expect(held?.run?.ended).toBe(false)
})

test('a fresh read cancelled by a live hint asks again instead of settling on a plain read', async () => {
  const held = deferred<ProviderStatusDto>()
  let reads = 0
  const providerStatus = vi.fn(async () => {
    reads++
    if (reads === 2) {
      return held.promise
    }
    return status(reads === 1 ? 'saved' : 'not_saved')
  })
  const { cache, latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Token saved'))

  act(() => latest.current.credentialsSaved(['claude']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  // Another fresh read cancels the one running, this one included.
  await act(() =>
    cache.cancelQueries({ queryKey: serverQueryKey(fixtureScope, 'provider-status') }),
  )
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(latest.current.claude.pill.word).toBe('No token'))
})

test('a failed read ends a run, so coming back starts a new one rather than reviving a change', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })

  let answer: () => Promise<ProviderStatusDto> = async () => status('saved')

  const providerStatus = vi.fn(() => answer())
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Not signed in'))

  // A sign-in was saved; the VM's check of the new account runs, so the card waits for it.
  answer = async () => status('saved', codexRefreshing)
  act(() => latest.current.credentialsSaved(['codex']))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  expect(latest.current.codex.pill.word).toBe('Checking…')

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
    .fn<() => Promise<ProviderStatusDto>>()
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
    .fn<() => Promise<ProviderStatusDto>>()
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
    .fn<() => Promise<ProviderStatusDto>>()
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
    .fn<() => Promise<ProviderStatusDto>>()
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
    .fn<() => Promise<ProviderStatusDto>>()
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
    .fn<() => Promise<ProviderStatusDto>>()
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
    .fn<() => Promise<ProviderStatusDto>>()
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
  expect(providerStatus).toHaveBeenLastCalledWith({ credentials: true })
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

test('a saved change after a failed read waits for the next read, the key too', async () => {
  const next = deferred<ProviderStatusDto>()
  const providerStatus = vi
    .fn<() => Promise<ProviderStatusDto>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValue(next.promise)
  const { latest } = renderStatus(providerStatus)
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Status unavailable'))

  act(() => latest.current.credentialsSaved(['claude']))

  await waitFor(() => expect(latest.current.claude.pill.word).toBe('Checking…'))
  expect(latest.current.keys.claude.pill.word).toBe('Checking…')
  next.resolve(statusWithVersions('refused'))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
})

const KEY_CHECK = { authentication: 'api_key', version_id: KEY_VERSION } as const
const CATALOG_KEY = serverQueryKey(fixtureScope, 'model-catalog')
const STATUS_KEY = serverQueryKey(fixtureScope, 'provider-status')

/** A key the VM couldn't check, which is where the card offers Check again. */
async function uncheckedKey(
  providerStatus: () => Promise<ProviderStatusDto>,
  check: CheckProvider,
) {
  const rendered = renderStatus(providerStatus, undefined, '7', check)
  rendered.cache.setQueryData(CATALOG_KEY, 'listed')
  await waitFor(() => expect(rendered.latest.current.keys.claude.pill.word).toBe('Key not checked'))
  return rendered
}

test('Check again checks the version the card shows, then reads the status and the model list', async () => {
  const checked = deferred<ProviderCheckResultDto>()
  const check = vi.fn<CheckProvider>(() => checked.promise)
  let answer = statusWithVersions('unknown')
  const providerStatus = vi.fn(async () => answer)
  const { cache, latest } = await uncheckedKey(providerStatus, check)

  act(() => void latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(latest.current.checking.claude).toBe(true))
  expect(check).toHaveBeenCalledExactlyOnceWith('claude', KEY_CHECK)
  expect(latest.current.checking.codex).toBe(false)
  // The status is read at once, since a check may be slow to answer. The read that shows the
  // check's result is not asked for until the check has answered, and the list is left alone.
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(providerStatus).toHaveBeenCalledTimes(2)
  expect(latest.current.checking.claude).toBe(true)
  expect(cache.getQueryState(CATALOG_KEY)?.isInvalidated).toBe(false)

  answer = statusWithVersions('refused')
  await act(async () => checked.resolve({ ...KEY_CHECK, provider: 'claude', result: 'refused' }))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
  expect(providerStatus).toHaveBeenCalledTimes(3)
  expect(providerStatus).toHaveBeenLastCalledWith({ credentials: true })
  expect(cache.getQueryState(CATALOG_KEY)?.isInvalidated).toBe(true)
  await waitFor(() => expect(latest.current.checking.claude).toBe(false))
})

test('the read after a check is not dropped for a read already out when the check answers', async () => {
  const checked = deferred<ProviderCheckResultDto>()
  const before = deferred<ProviderStatusDto>()
  const check = vi.fn<CheckProvider>(() => checked.promise)
  const providerStatus = vi
    .fn<() => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('unknown'))
    .mockResolvedValueOnce(statusWithVersions('unknown'))
    .mockReturnValueOnce(before.promise)
    .mockResolvedValue(statusWithVersions('refused'))
  const { cache, latest } = await uncheckedKey(providerStatus, check)

  act(() => void latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1))
  // A read sent while the check is out can only describe the key before it.
  act(() => {
    void cache.refetchQueries({
      queryKey: serverQueryKey(fixtureScope, 'provider-status'),
      exact: true,
    })
  })
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
  await act(async () => checked.resolve({ ...KEY_CHECK, provider: 'claude', result: 'refused' }))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key rejected'))
  expect(providerStatus).toHaveBeenCalledTimes(4)
  expect(check).toHaveBeenCalledExactlyOnceWith('claude', KEY_CHECK)

  await act(async () => {
    before.resolve(statusWithVersions('unknown'))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  expect(latest.current.keys.claude.pill.word).toBe('Key rejected')
})

test('the check is not sent until the status read before it has ended, and stays busy to its last read', async () => {
  const first = deferred<ProviderStatusDto>()
  const last = deferred<ProviderStatusDto>()
  const check = vi.fn<CheckProvider>(async (provider, sent) => ({
    provider,
    ...sent,
    result: 'accepted',
  }))
  const providerStatus = vi
    .fn<() => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('unknown'))
    .mockReturnValueOnce(first.promise)
    .mockReturnValue(last.promise)
  const { latest } = await uncheckedKey(providerStatus, check)

  act(() => void latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  // The read's look at the key and the check take the same worker slot
  // (`credential-command-channel.ts`, `perform`), so the check waits for the read.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(check).not.toHaveBeenCalled()

  await act(async () => first.resolve(statusWithVersions('unknown')))
  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(3))
  expect(check).toHaveBeenCalledExactlyOnceWith('claude', KEY_CHECK)
  // Left and opened again with the check answered and its last read still out: still busy.
  act(() => latest.shown(false))
  act(() => latest.shown(true))
  await waitFor(() => expect(latest.current.checking.claude).toBe(true))
  act(() => void latest.current.checkAgain('claude', 'api_key'))
  await act(async () => last.resolve(statusWithVersions('saved')))
  await waitFor(() => expect(latest.current.checking.claude).toBe(false))
  expect(check).toHaveBeenCalledTimes(1)
})

test('a client with no check route reads the status again for a known version', async () => {
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const rendered = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(rendered.latest.current.keys.claude.pill.word).toBe('Key not checked'))
  const reads = providerStatus.mock.calls.length

  await act(() => rendered.latest.current.checkAgain('claude', 'api_key'))
  expect(providerStatus.mock.calls.length).toBeGreaterThan(reads)
})

test('a check that is out is not sent again after leaving and coming back', async () => {
  const checked = deferred<ProviderCheckResultDto>()
  const check = vi.fn<CheckProvider>(() => checked.promise)
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const { latest } = await uncheckedKey(providerStatus, check)

  act(() => void latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1))
  act(() => latest.shown(false))
  act(() => latest.shown(true))
  // The section that came back still says the check runs, and a second press joins it.
  await waitFor(() => expect(latest.current.checking.claude).toBe(true))
  act(() => void latest.current.checkAgain('claude', 'api_key'))
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(check).toHaveBeenCalledTimes(1)

  await act(async () =>
    checked.resolve({ ...KEY_CHECK, provider: 'claude', result: 'unavailable' }),
  )
  await waitFor(() => expect(latest.current.checking.claude).toBe(false))
  expect(check).toHaveBeenCalledTimes(1)
})

test('a check the server refuses re-reads the status, asks for no list, and marks no other card', async () => {
  const refused = Object.assign(new Error('credential_changed'), { status: 409 })
  const check = vi.fn<CheckProvider>(async () => {
    throw refused
  })
  const replaced = statusWithVersions('saved')
  replaced.credentials!.claude.api_key.version_id = '83000000000040008000000000000003'
  const providerStatus = vi
    .fn<() => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(statusWithVersions('unknown'))
    .mockResolvedValue(replaced)
  const { cache, latest } = await uncheckedKey(providerStatus, check)
  const codexBefore = latest.current.codex.pill.word

  await act(() => latest.current.checkAgain('claude', 'api_key'))

  expect(check).toHaveBeenCalledExactlyOnceWith('claude', KEY_CHECK)
  // The key another tab's save put in use is what the card shows; the refusal marks nothing.
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key saved'))
  expect(latest.current.inPlace.claude.version.api_key).toBe('83000000000040008000000000000003')
  expect(providerStatus).toHaveBeenCalledTimes(3)
  expect(cache.getQueryState(CATALOG_KEY)?.isInvalidated).toBe(false)
  expect(latest.current.codex.pill.word).toBe(codexBefore)
  expect(latest.current.keys.codex.pill.word).toBe('No key chosen')
  expect(latest.current.readFailed).toBe(false)
})

test('a check that is refused is said for its version until the next check', async () => {
  const check = vi
    .fn<CheckProvider>()
    .mockRejectedValueOnce(new IntakeRequestError(409, 'credential_busy'))
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const { cache, latest } = await uncheckedKey(providerStatus, check)

  await act(() => latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() =>
    expect(latest.current.checkProblem('claude', 'api_key')).toBe(
      'Couldn’t check. The agent VM is busy with another sign-in check. Try again in a moment.',
    ),
  )
  expect(latest.current.checkProblem('claude', 'subscription')).toBeNull()
  expect(latest.current.checkProblem('codex', 'api_key')).toBeNull()

  // A plain read that says the same of the same version answers nothing.
  await act(() => cache.refetchQueries({ queryKey: STATUS_KEY, exact: true }))
  expect(latest.current.checkProblem('claude', 'api_key')).not.toBeNull()

  // It is kept while the section is closed.
  act(() => latest.shown(false))
  act(() => latest.shown(true))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key not checked'))
  expect(latest.current.checkProblem('claude', 'api_key')).not.toBeNull()

  const answer = deferred<ProviderCheckResultDto>()
  check.mockReturnValueOnce(answer.promise)
  let again!: Promise<void>
  act(() => {
    again = latest.current.checkAgain('claude', 'api_key')
  })
  await waitFor(() => expect(latest.current.checkProblem('claude', 'api_key')).toBeNull())
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2))
  await act(async () => {
    answer.resolve({ provider: 'claude', ...KEY_CHECK, result: 'accepted' })
    await again
  })
  expect(latest.current.checkProblem('claude', 'api_key')).toBeNull()
})

test('a refused check of a ChatGPT sign-in is said through a check already running, until it answers', async () => {
  const codexVersion = '84000000000040008000000000000004'

  const withCodex = (codex: ProviderStatusDto['codex']): ProviderStatusDto => {
    const read = statusWithVersions()
    read.credentials!.codex.subscription = codexVersion
    return { ...read, codex }
  }

  const unanswered = (reason: 'timeout' | 'checking') =>
    withCodex({ state: 'unknown', reason, last_sign_in_failure: null })

  // A status read after a failed check starts another (`checkDue` in the server's `codex-login.ts`).
  const providerStatus = vi
    .fn<() => Promise<ProviderStatusDto>>()
    .mockResolvedValueOnce(unanswered('timeout'))
    .mockResolvedValue(unanswered('checking'))
  const check = vi
    .fn<CheckProvider>()
    .mockRejectedValue(new IntakeRequestError(409, 'credential_busy'))
  const { cache, latest } = renderStatus(providerStatus, undefined, '7', check)
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Status timed out'))

  await act(() => latest.current.checkAgain('codex', 'subscription'))
  await waitFor(() =>
    expect(latest.current.checkProblem('codex', 'subscription')).toMatch(/^Couldn’t check\./),
  )
  providerStatus.mockResolvedValue(unanswered('timeout'))
  await act(() => cache.refetchQueries({ queryKey: STATUS_KEY, exact: true }))
  await waitFor(() => expect(latest.current.codex.pill.word).toBe('Status timed out'))
  expect(latest.current.checkProblem('codex', 'subscription')).not.toBeNull()

  providerStatus.mockResolvedValue(
    withCodex({
      state: 'signed_in',
      checked_at: CHECKED_AT,
      refreshing: false,
      last_sign_in_failure: null,
    }),
  )
  await act(() => cache.refetchQueries({ queryKey: STATUS_KEY, exact: true }))
  await waitFor(() => expect(latest.current.checkProblem('codex', 'subscription')).toBeNull())
})

test('Check again after an outage drops the refusal although only the status is read', async () => {
  const check = vi.fn<CheckProvider>().mockRejectedValue(new Error('offline'))
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const { latest } = await uncheckedKey(providerStatus, check)
  providerStatus.mockRejectedValue(new Error('offline'))
  await act(() => latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Status unavailable'))
  expect(latest.current.checkProblem('claude', 'api_key')).toBe('Couldn’t check. Try again.')

  providerStatus.mockResolvedValue(statusWithVersions('unknown'))
  await act(() => latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key not checked'))
  expect(check).toHaveBeenCalledTimes(1)
  expect(latest.current.checkProblem('claude', 'api_key')).toBeNull()
})

/** The same key state for another version, as after a save from another tab. */
function replacedKey() {
  const next = statusWithVersions('unknown')
  next.credentials!.claude.api_key.version_id = '83000000000040008000000000000003'
  return next
}

test.each<[string, () => ProviderStatusDto]>([
  ['names another version', replacedKey],
  ['says how the key stands', () => statusWithVersions('saved')],
])('a refused check is dropped once a status read %s', async (_case, next) => {
  const check = vi.fn<CheckProvider>().mockRejectedValue(new Error('no answer'))
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const { cache, latest } = await uncheckedKey(providerStatus, check)
  await act(() => latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() =>
    expect(latest.current.checkProblem('claude', 'api_key')).toBe('Couldn’t check. Try again.'),
  )

  providerStatus.mockImplementation(async () => next())
  await act(() => cache.refetchQueries({ queryKey: STATUS_KEY, exact: true }))
  await waitFor(() => expect(latest.current.checkProblem('claude', 'api_key')).toBeNull())
})

test('a save that changes a provider’s credential drops what was said of the one before', async () => {
  const check = vi.fn<CheckProvider>().mockRejectedValue(new Error('no answer'))
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const { latest } = await uncheckedKey(providerStatus, check)
  await act(() => latest.current.checkAgain('claude', 'api_key'))
  await waitFor(() => expect(latest.current.checkProblem('claude', 'api_key')).not.toBeNull())
  act(() => latest.current.credentialsSaved(['codex']))
  expect(latest.current.checkProblem('claude', 'api_key')).not.toBeNull()
  act(() => latest.current.credentialsSaved(['claude']))
  await waitFor(() => expect(latest.current.checkProblem('claude', 'api_key')).toBeNull())
})

test('Check again with no version in use only reads the status', async () => {
  const check = vi.fn<CheckProvider>()
  const providerStatus = vi.fn(async () => statusWithVersions('unknown'))
  const { latest } = await uncheckedKey(providerStatus, check)

  await act(() => latest.current.checkAgain('codex', 'api_key'))

  expect(check).not.toHaveBeenCalled()
  expect(providerStatus).toHaveBeenCalledTimes(2)
})

test('a save that changed both providers’ credentials is answered by one read', async () => {
  const providerStatus = vi.fn(async () => statusWithVersions())
  const { latest } = renderStatus(providerStatus, undefined, '7')
  await waitFor(() => expect(latest.current.keys.claude.pill.word).toBe('Key saved'))

  act(() => latest.current.credentialsSaved(['claude', 'codex']))

  await waitFor(() => expect(providerStatus).toHaveBeenCalledTimes(2))
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(providerStatus).toHaveBeenCalledTimes(2)
})
