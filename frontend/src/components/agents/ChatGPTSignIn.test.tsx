import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { focusManager, type QueryClient } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { HISTORY_HEADER } from '@invimport/contracts'
import { executedTuples, fullCorpus, seedsFrom } from '@invimport/test-kit'
import { createServerQueryClient } from '#/queries/client'
import { render } from '#/test/render'
import { deferred } from '#/test/deferred'
import {
  apiError,
  codexEnded,
  codexPending,
  codexStarted,
  codexState,
  credentialClient,
  loginId,
  sentCalls,
} from '#/test/credential-api'
import { BoundaryHandoffContext, WriteGateContext } from '#/context'
import { clearUnsavedDrafts, hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'
import { ChatGPTSignIn } from './ChatGPTSignIn'
import { POLL_MS, resetCodexQueue } from './useChatGPTSignIn'

const CODEX = '/api/v1/agents/credentials/codex'
const STATUS = '/api/v1/agents/credentials/codex/status'
const LOGIN = loginId(1)
const HISTORY_A = '70000000-0000-4000-8000-00000000000a'
const HISTORY_B = '70000000-0000-4000-8000-00000000000b'

const FAILED = /Couldn’t confirm the sign-in status/
const UNCONFIRMED_BEFORE_RESTORE = /An earlier sign-in change didn’t confirm before the restore/

let send: Mock<typeof fetch>
let globalFetch: Mock<typeof fetch>
let onConfirmed: Mock<() => void | Promise<boolean | void>>
let onChanged: Mock<() => void | Promise<boolean | void>>

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  send = vi.fn<typeof fetch>()
  globalFetch = vi.fn<typeof fetch>(() => Promise.reject(new Error('global_fetch_called')))
  onConfirmed = vi.fn()
  onChanged = vi.fn()
  vi.stubGlobal('fetch', globalFetch)
  clearUnsavedDrafts()
})

afterEach(() => {
  resetCodexQueue()
  clearUnsavedDrafts()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const sent = () => sentCalls(send)

/** What each request asked for, without its idempotency key. */
function asked() {
  return sent().map((call) => {
    const rest = { ...call.body }
    delete rest.idempotency_key
    return { path: call.path, ...rest }
  })
}

const keys = () => sent().map((call) => call.body?.idempotency_key)

const statusRead = (login?: string) =>
  login === undefined ? { path: STATUS } : { path: STATUS, login_id: login }

const command = (action: 'start' | 'cancel' | 'disconnect', login?: string) =>
  login === undefined ? { path: CODEX, action } : { path: CODEX, action, login_id: login }

const authorizations = () =>
  send.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))

async function wait(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

/** Names the test history on a reply, as the intake API does on every response. */
function named(response: Response) {
  const headers = new Headers(response.headers)
  headers.set(HISTORY_HEADER, HISTORY_A)
  return new Response(response.body, { status: response.status, headers })
}

/** A write gate over `send` that has observed the test history; its replies name that history. */
function historyGate() {
  const gate = createWriteGate(async (input, init) => named(await send(input, init)))
  gate.observeHistory(HISTORY_A)
  return gate
}

type Setup = {
  cache?: QueryClient
  gate?: WriteGate
  /** A restore handoff is showing, as App renders it during a boundary. */
  handoff?: boolean
  confirmed?: Mock<() => void | Promise<boolean | void>>
}

/** Renders the card's button with the page's agents client, and opens the dialog. */
function openDialog({
  cache = createServerQueryClient(),
  gate,
  handoff = false,
  confirmed = onConfirmed,
}: Setup = {}) {
  const client = credentialClient(gate ? gate.bound() : send)
  let ui: ReactElement = (
    <ChatGPTSignIn client={client} onConfirmed={confirmed} onChanged={onChanged} />
  )
  if (handoff) {
    ui = (
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }}>
        {ui}
      </BoundaryHandoffContext.Provider>
    )
  }
  if (gate) {
    ui = <WriteGateContext.Provider value={gate}>{ui}</WriteGateContext.Provider>
  }
  const view = render(ui, { cache })
  reopen()
  return { cache, view }
}

const reopen = () => fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))

const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))

/** Opens the dialog signed out, starts a sign-in, and waits for the code its status read names. */
async function startSignIn(setup: Setup = {}) {
  send
    .mockResolvedValueOnce(codexState('disconnected'))
    .mockResolvedValueOnce(codexStarted())
    .mockResolvedValueOnce(codexPending())
  const opened = openDialog(setup)
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
  return opened
}

/** Every cached query's key and data, as text. */
function cachedText(cache: QueryClient) {
  return JSON.stringify(
    cache
      .getQueryCache()
      .getAll()
      .map((query) => ({ key: query.queryKey, data: query.state.data })),
  )
}

function expectNoCodeCached(cache: QueryClient) {
  const text = cachedText(cache)
  expect(text).toContain('codex-login')
  expect(text).not.toContain('TEST-CODE')
  expect(text).not.toContain('userCode')
  expect(text).not.toContain('user_code')
}

function expectCloseLocked() {
  const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
  expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
  expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()
}

describe('opening and starting', () => {
  it('reads the status at once through the intake API, with no management key or Authorization header', async () => {
    send.mockResolvedValueOnce(codexState('disconnected'))
    openDialog()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByLabelText(/management key/i)).toBeNull()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
    expect(sent()).toEqual([
      { method: 'POST', path: STATUS, body: { idempotency_key: expect.any(String) } },
    ])
    expect(authorizations()).toEqual([null])
    expect(globalFetch).not.toHaveBeenCalled()
  })

  it('shows the device code from the status read that follows a start, never from the start', async () => {
    const firstStatus = deferred<Response>()
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted())
      .mockReturnValueOnce(firstStatus.promise)
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    expect(sent()[1].body).toEqual({ idempotency_key: expect.any(String), action: 'start' })
    expect(asked()).toEqual([statusRead(), command('start'), statusRead(LOGIN)])
    // The start has answered with its login and no code; the code waits for the status read.
    expect(await screen.findByText(/the code shown here once it is read/)).toBeVisible()
    expect(screen.queryByText('TEST-CODE')).toBeNull()
    expect(
      screen.getByRole('link', { name: 'OpenAI device verification' }).getAttribute('href'),
    ).toBe('https://auth.openai.com/codex/device')

    await act(async () => firstStatus.resolve(codexPending()))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
  })

  it('keeps the device code out of the query cache, seed and poll result alike', async () => {
    const cache = createServerQueryClient()
    const firstStatus = deferred<Response>()
    const nextPoll = deferred<Response>()
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted())
      .mockReturnValueOnce(firstStatus.promise)
      .mockReturnValueOnce(nextPoll.promise)
    openDialog({ cache })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    // Only the seed is cached while the first status read is out.
    expectNoCodeCached(cache)

    await act(async () => firstStatus.resolve(codexPending()))
    expect(await screen.findByText('TEST-CODE')).toBeVisible()
    expectNoCodeCached(cache)

    await wait(POLL_MS)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4))
    expect(screen.getByText('TEST-CODE')).toBeVisible()
    expectNoCodeCached(cache)
    await act(async () => nextPoll.resolve(codexPending()))
    expect(screen.getByText('TEST-CODE')).toBeVisible()
    expectNoCodeCached(cache)
  })

  it('shows the device challenge and cancels only its login', async () => {
    await startSignIn()
    send.mockResolvedValueOnce(codexEnded(1))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }))
    await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
    expect(asked().at(-1)).toEqual(command('cancel', LOGIN))
  })

  it('an account already signed in is shown, not closed', async () => {
    send.mockResolvedValueOnce(codexState('connected'))
    openDialog()
    expect(await screen.findByText('Signed in to ChatGPT')).toBeVisible()
    expect(onConfirmed).not.toHaveBeenCalled()
  })
})

describe('polling', () => {
  it('gives each poll, and the final poll on close, its own idempotency key and the login', async () => {
    await startSignIn()
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexPending())
    await wait(POLL_MS)
    await wait(POLL_MS)
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexEnded(1))
    close()
    await wait()
    expect(asked()).toEqual([
      statusRead(),
      command('start'),
      statusRead(LOGIN),
      statusRead(LOGIN),
      statusRead(LOGIN),
      statusRead(LOGIN),
      command('cancel', LOGIN),
    ])
    const sentKeys = keys()
    expect(sentKeys.every((key) => typeof key === 'string' && key !== '')).toBe(true)
    expect(new Set(sentKeys).size).toBe(sentKeys.length)
  })

  it('closes by itself once a poll confirms the account, and stops polling', async () => {
    await startSignIn()
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexState('connected'))
    await wait(POLL_MS)
    expect(asked().at(-1)).toEqual(statusRead(LOGIN))
    expect(screen.getByRole('dialog')).toBeVisible()
    await wait(POLL_MS)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    await wait(3 * POLL_MS)
    expect(send).toHaveBeenCalledTimes(5)
  })

  it('has no key to edit while signing in, and keeps polling until the dialog is closed', async () => {
    await startSignIn()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByLabelText(/management key/i)).toBeNull()
    send.mockImplementation(async (input) =>
      String(input).endsWith('/status') ? codexPending() : codexEnded(1),
    )
    await wait(POLL_MS)
    await wait(POLL_MS)
    await wait(POLL_MS)
    expect(asked().slice(3)).toEqual([statusRead(LOGIN), statusRead(LOGIN), statusRead(LOGIN)])
    expect(screen.getByText('TEST-CODE')).toBeVisible()

    close()
    await wait()
    expect(asked().slice(6)).toEqual([statusRead(LOGIN), command('cancel', LOGIN)])
    await wait(3 * POLL_MS)
    expect(send).toHaveBeenCalledTimes(8)
  })

  it('stays open with Disconnect held until the confirmed account is recorded', async () => {
    const recording = deferred<void>()
    const confirmed = vi.fn(() => recording.promise)
    await startSignIn({ confirmed })
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexState('connected'))
    await wait(2 * POLL_MS)
    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Signed in to ChatGPT. Updating the model list…')).toBeVisible()
    // Nothing can change the account until it is recorded.
    expect(screen.getByRole('button', { name: 'Disconnect ChatGPT' })).toBeDisabled()
    await act(async () => recording.resolve())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('stays open to say the model list may be out of date when it couldn’t be marked', async () => {
    const confirmed = vi.fn(async () => false)
    await startSignIn({ confirmed })
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexState('connected'))
    await wait(2 * POLL_MS)
    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText('Codex’s model list may be out of date for up to a minute.'),
    ).toBeVisible()
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Disconnect ChatGPT' })).toBeEnabled()
  })

  it('a sign-in that is declined or expires has the card read the VM again', async () => {
    await startSignIn()
    onChanged.mockClear()
    send.mockResolvedValueOnce(codexState('denied'))
    await wait(POLL_MS)
    expect(await screen.findByText('Sign-in was declined or expired.')).toBeVisible()
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onConfirmed).not.toHaveBeenCalled()
  })

  it('a failed poll stops polling and says the status is unconfirmed', async () => {
    await startSignIn()
    send.mockRejectedValueOnce(new TypeError('network_failed'))
    await wait(POLL_MS)
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
    await wait(3 * POLL_MS)
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('keeps polling while the tab is hidden, since sign-in completes on the OpenAI tab', async () => {
    focusManager.setFocused(false)
    try {
      await startSignIn()
      send.mockImplementation(async () => codexPending())
      await wait(2 * POLL_MS)
      expect(send.mock.calls.length).toBeGreaterThanOrEqual(5)
    } finally {
      focusManager.setFocused(undefined)
    }
  })

  it('commands wait for this login’s poll, which can end the login', async () => {
    const poll = deferred<Response>()
    await startSignIn()
    send.mockReturnValueOnce(poll.promise)
    await wait(POLL_MS)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Cancel sign-in' })).toBeDisabled(),
    )
    await act(async () => poll.resolve(codexState('denied')))
    expect(await screen.findByText('Sign-in was declined or expired.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
    expect(send).toHaveBeenCalledTimes(4)
  })
})

describe('app-wide live reconciliation', () => {
  it('leaves the sign-in poll to the dialog', async () => {
    const { cache } = await startSignIn({ cache: createServerQueryClient() })
    const polls = cache
      .getQueryCache()
      .getAll()
      .filter((query) => JSON.stringify(query.queryKey).includes('codex-login'))
    expect(polls.length).toBeGreaterThan(0)
    expect(polls.every((query) => query.meta?.liveReconcile === false)).toBe(true)
  })

  it('does not re-poll a failed sign-in', async () => {
    const { cache } = await startSignIn({ cache: createServerQueryClient() })
    send
      .mockRejectedValueOnce(new TypeError('network_failed'))
      .mockResolvedValue(codexState('connected'))
    await wait(POLL_MS)
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
    await act(async () => {
      await cache.invalidateQueries()
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('a poll it cancels and replays adopts the call still running', async () => {
    const poll = deferred<Response>()
    const { cache } = await startSignIn({ cache: createServerQueryClient() })
    send
      .mockReturnValueOnce(poll.promise)
      .mockImplementation(async () => apiError('credential_busy', 409))
    await wait(POLL_MS)
    expect(send).toHaveBeenCalledTimes(4)
    await act(async () => {
      await cache.cancelQueries()
      void cache.invalidateQueries()
      await vi.advanceTimersByTimeAsync(10)
    })
    await act(async () => poll.resolve(codexState('denied')))
    expect(await screen.findByText('Sign-in was declined or expired.')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(send).toHaveBeenCalledTimes(4)
  })
})

describe('closing and reopening', () => {
  it('makes one final poll, cancels the pending login and has the card read again', async () => {
    await startSignIn()
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexEnded(1))
    onChanged.mockClear()
    close()
    expect(onChanged).toHaveBeenCalledTimes(1)
    await wait()
    expect(asked().slice(3)).toEqual([statusRead(LOGIN), command('cancel', LOGIN)])
    expect(onChanged).toHaveBeenCalledTimes(2)
    await wait(3 * POLL_MS)
    expect(send).toHaveBeenCalledTimes(5)
  })

  it('the final poll completes a login already approved, with nothing to cancel', async () => {
    await startSignIn()
    send.mockResolvedValueOnce(codexState('connected'))
    close()
    await wait()
    expect(asked().slice(3)).toEqual([statusRead(LOGIN)])
  })

  it('ignores the closed dialog’s late answer; the reopened dialog reads after the old login is finished', async () => {
    const poll = deferred<Response>()
    await startSignIn()
    // A poll is out, so every later call waits behind it in the queue.
    send.mockReturnValueOnce(poll.promise)
    await wait(POLL_MS)
    expect(send).toHaveBeenCalledTimes(4)
    close()
    send
      .mockResolvedValueOnce(codexPending())
      .mockResolvedValueOnce(codexEnded(1))
      .mockResolvedValueOnce(codexState('disconnected'))
    reopen()
    // The old poll answers late; it changes nothing in the new dialog.
    await act(async () => poll.resolve(codexState('connected')))
    await wait()
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(asked().slice(4)).toEqual([statusRead(LOGIN), command('cancel', LOGIN), statusRead()])
    expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible()
    expect(screen.queryByText('Signed in to ChatGPT')).toBeNull()
    expect(screen.queryByText('TEST-CODE')).toBeNull()
  })

  it('a reopened dialog shows only its own sign-in, never the closed one’s code', async () => {
    const poll = deferred<Response>()
    await startSignIn()
    send.mockReturnValueOnce(poll.promise)
    await wait(POLL_MS)
    close()
    send
      .mockResolvedValueOnce(codexPending())
      .mockResolvedValueOnce(codexEnded(1))
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(codexStarted(2))
      .mockResolvedValueOnce(codexPending(2, 'NEXT-CODE'))
    reopen()
    await act(async () => poll.resolve(codexPending()))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByText('NEXT-CODE')).toBeVisible()
    expect(screen.queryByText('TEST-CODE')).toBeNull()
    expect(asked().slice(4)).toEqual([
      statusRead(LOGIN),
      command('cancel', LOGIN),
      statusRead(),
      command('start'),
      statusRead(loginId(2)),
    ])
  })

  it('closing a reopened dialog while its first read waits in the queue never sends that read', async () => {
    const poll = deferred<Response>()
    await startSignIn()
    send.mockReturnValueOnce(poll.promise)
    await wait(POLL_MS)
    close()
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexEnded(1))
    reopen()
    close()
    await act(async () => poll.resolve(codexPending()))
    await wait()
    expect(asked().slice(4)).toEqual([statusRead(LOGIN), command('cancel', LOGIN)])
  })

  it('closing while a start is still unanswered finishes the login it creates', async () => {
    const start = deferred<Response>()
    send.mockResolvedValueOnce(codexState('disconnected'))
    openDialog()
    send.mockReturnValueOnce(start.promise)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    await wait()
    close()
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexEnded(1))
    await act(async () => start.resolve(codexStarted()))
    await wait()
    expect(asked()).toEqual([
      statusRead(),
      command('start'),
      statusRead(LOGIN),
      command('cancel', LOGIN),
    ])
  })

  it('the challenge leaves the query cache once the dialog closes', async () => {
    const { cache } = await startSignIn({ cache: createServerQueryClient() })
    send.mockResolvedValueOnce(codexPending()).mockResolvedValueOnce(codexEnded(1))
    close()
    await wait()
    const held = cache
      .getQueryCache()
      .getAll()
      .filter((query) => JSON.stringify(query.queryKey).includes('codex-login'))
    expect(held).toEqual([])
    expect(cachedText(cache)).not.toContain('TEST-CODE')
  })
})

describe('refusals and failures', () => {
  it('a start refused as expired says so and keeps Start available', async () => {
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(apiError('codex_sign_in_expired', 409))
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That sign-in had expired, so it was ended. Start again for a new code.',
    )
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
    expect(onChanged).not.toHaveBeenCalled()
    expect(hasUnsavedDrafts()).toBe(false)
  })

  it.each([
    ['credential_vm_unreachable', 503, /Couldn’t reach the agent VM/],
    ['credential_busy', 409, /The agent VM is busy with another sign-in change/],
    ['credential_guest_outdated', 503, /image is too old to change sign-ins from here/],
    ['credential_not_configured', 503, /isn’t set up to run agents in the VM/],
    ['access_denied', 403, /Intake refused the request/],
  ])(
    'a start refused with %s shows the reason and changes nothing',
    async (code, status, reason) => {
      send
        .mockResolvedValueOnce(codexState('disconnected'))
        .mockResolvedValueOnce(apiError(code, status))
      openDialog()
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(reason)
      expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
      expect(onChanged).not.toHaveBeenCalled()
      expect(hasUnsavedDrafts()).toBe(false)

      // Closing has no login to finish, so nothing else is sent.
      close()
      await wait(3 * POLL_MS)
      expect(asked()).toEqual([statusRead(), command('start')])
    },
  )

  it('a start answered credential_unavailable may have made a login, so closing looks for one', async () => {
    // The guest answers it for any failure, including one after the login was made.
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(apiError('credential_unavailable', 503))
      .mockResolvedValueOnce(codexState('disconnected'))
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(hasUnsavedDrafts()).toBe(true)

    close()
    await wait(3 * POLL_MS)
    expect(asked()).toEqual([statusRead(), command('start'), statusRead()])
  })

  it.each([
    ['an unknown outcome', () => Promise.resolve(apiError('credential_outcome_unknown', 503))],
    ['credential_unavailable', () => Promise.resolve(apiError('credential_unavailable', 503))],
    ['a network failure', () => Promise.reject(new TypeError('network_failed'))],
  ])(
    'a disconnect with %s has the card read again and stays unconfirmed until a status read',
    async (_name, reply) => {
      send.mockResolvedValueOnce(codexState('connected'))
      openDialog()
      const disconnect = await screen.findByRole('button', { name: 'Disconnect ChatGPT' })
      onChanged.mockClear()
      send.mockImplementationOnce(reply)
      fireEvent.click(disconnect)
      expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
      expect(onChanged).toHaveBeenCalledTimes(1)
      expect(hasUnsavedDrafts()).toBe(true)
      expect(asked()).toEqual([statusRead(), command('disconnect')])

      send.mockResolvedValueOnce(codexState('disconnected'))
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      expect(await screen.findByText('Not signed in.')).toBeVisible()
      expect(hasUnsavedDrafts()).toBe(false)
      expect(new Set(keys()).size).toBe(3)
    },
  )

  it('closing after a start whose answer was lost finds the pending login and cancels it', async () => {
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(apiError('credential_outcome_unknown', 503))
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(hasUnsavedDrafts()).toBe(true)
    send
      .mockResolvedValueOnce(codexPending())
      .mockResolvedValueOnce(codexPending())
      .mockResolvedValueOnce(codexEnded(1))
    close()
    await wait()
    expect(asked()).toEqual([
      statusRead(),
      command('start'),
      statusRead(),
      statusRead(LOGIN),
      command('cancel', LOGIN),
    ])
  })

  it('closing after a start the intake API refused leaves other logins alone', async () => {
    send
      .mockResolvedValueOnce(codexState('disconnected'))
      .mockResolvedValueOnce(apiError('credential_busy', 409))
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/busy/)
    close()
    await wait()
    expect(asked()).toEqual([statusRead(), command('start')])
  })

  it.each([
    ['a refusal', () => Promise.resolve(apiError('credential_vm_unreachable', 503))],
    ['a network failure', () => Promise.reject(new TypeError('network_failed'))],
  ])(
    'a failed opening read after %s offers Check again, which reads again',
    async (_name, reply) => {
      send.mockImplementationOnce(reply)
      openDialog()
      expect(await screen.findByText('The sign-in status couldn’t be read.')).toBeVisible()
      expect(screen.getByRole('alert')).toBeVisible()
      send.mockResolvedValueOnce(codexState('disconnected'))
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
      expect(asked()).toEqual([statusRead(), statusRead()])
      expect(new Set(keys()).size).toBe(2)
    },
  )

  it('a disconnect whose model list couldn’t be marked says the list may be out of date', async () => {
    send.mockResolvedValueOnce(codexState('connected')).mockResolvedValueOnce(codexEnded())
    onChanged.mockResolvedValue(false)
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    expect(
      await screen.findByText('Codex’s model list may be out of date for up to a minute.'),
    ).toBeVisible()
    expect(asked().at(-1)).toEqual(command('disconnect'))
  })

  it('holds its controls while a disconnect is recorded, then says the list may be out of date', async () => {
    const recording = deferred<boolean>()
    onChanged.mockReturnValue(recording.promise)
    send.mockResolvedValueOnce(codexState('connected')).mockResolvedValueOnce(codexEnded())
    openDialog()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    await wait()
    expect(asked().at(-1)).toEqual(command('disconnect'))
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeDisabled()
    await act(async () => recording.resolve(false))
    expect(
      screen.getByText('Codex’s model list may be out of date for up to a minute.'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
  })
})

describe('the page’s write gate', () => {
  it('once the page needs an update, an open sign-in sends no further call and stores nothing', async () => {
    const gate = historyGate()
    await startSignIn({ gate })
    const calls = send.mock.calls.length

    act(() => gate.latch('update_required'))
    await wait(10_000)
    expect(send).toHaveBeenCalledTimes(calls)
    expect(sessionStorage.length).toBe(0)
  })

  it('a call already out when the page needs an update is the last one sent', async () => {
    const gate = historyGate()
    const poll = deferred<Response>()
    await startSignIn({ gate })
    send.mockReturnValueOnce(poll.promise)
    await wait(POLL_MS)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4))

    act(() => gate.latch('update_required'))
    // The held poll answers that the login still waits, so another poll would come due.
    await act(async () => poll.resolve(codexPending()))
    await wait(10_000)
    expect(send).toHaveBeenCalledTimes(4)
    expect(sessionStorage.length).toBe(0)
  })

  it('a start the page refuses after it needs an update says nothing was sent and reports no change', async () => {
    const gate = historyGate()
    send.mockResolvedValueOnce(codexState('disconnected'))
    openDialog({ gate })
    const start = await screen.findByRole('button', { name: 'Sign in with ChatGPT' })

    act(() => gate.latch('update_required'))
    fireEvent.click(start)
    expect(
      await screen.findByText(
        'This app needs an update before it can change the Codex sign-in. Nothing was sent.',
      ),
    ).toBeVisible()
    await wait(10_000)
    expect(asked()).toEqual([statusRead()])
    expect(onChanged).not.toHaveBeenCalled()

    // Closing doesn't treat it as a start whose outcome is unknown.
    close()
    await wait(10_000)
    expect(asked()).toEqual([statusRead()])
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('unmounting on a restore adoption sends no status or cancel call to the restored page', async () => {
    const gate = historyGate()
    const { view } = await startSignIn({ gate })
    onChanged.mockClear()
    const sentBeforeAdoption = send.mock.calls.length

    act(() => gate.adoptHistory(HISTORY_B))
    view.unmount()
    await wait(10_000)
    expect(send).toHaveBeenCalledTimes(sentBeforeAdoption)
    expect(onChanged).not.toHaveBeenCalled()
  })

  it.each([
    ['answered', (reply: ReturnType<typeof deferred<Response>>) => reply.resolve(codexEnded())],
    [
      'lost',
      (reply: ReturnType<typeof deferred<Response>>) =>
        reply.reject(new TypeError('network_failed')),
    ],
  ])(
    'a disconnect sent before a restore and %s after it stays unconfirmed and locks Close',
    async (_name, settle) => {
      const gate = historyGate()
      const disconnected = deferred<Response>()
      send.mockResolvedValueOnce(codexState('connected')).mockReturnValueOnce(disconnected.promise)
      const { view } = openDialog({ gate, handoff: true })
      try {
        const disconnect = await screen.findByRole('button', { name: 'Disconnect ChatGPT' })
        onChanged.mockClear()
        fireEvent.click(disconnect)
        expect(hasUnsavedDrafts()).toBe(true)
        await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

        act(() => {
          gate.observeHistory(HISTORY_B)
          settle(disconnected)
        })
        await wait()

        expect(await screen.findByText(FAILED)).toBeVisible()
        expect(screen.getByText(UNCONFIRMED_BEFORE_RESTORE)).toBeVisible()
        expect(screen.queryByText(/Nothing was sent/)).toBeNull()
        expect(onChanged).not.toHaveBeenCalled()
        expect(hasUnsavedDrafts()).toBe(true)
        expectCloseLocked()
      } finally {
        view.unmount()
      }
    },
  )

  it('guards dismissal across update_required with an action in flight until Discard and close', async () => {
    const gate = historyGate()
    const disconnected = deferred<Response>()
    send.mockResolvedValueOnce(codexState('connected')).mockReturnValueOnce(disconnected.promise)
    const { view } = openDialog({ gate })
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

      act(() => gate.latch('update_required'))
      expectCloseLocked()

      fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
      expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
      expect(hasUnsavedDrafts()).toBe(false)
    } finally {
      disconnected.resolve(codexState('connected'))
      view.unmount()
    }
  })

  it('discard releases a reopened dialog whose previous cleanup crossed the update boundary', async () => {
    const gate = historyGate()
    const finalPoll = deferred<Response>()
    const { view } = await startSignIn({ gate })
    try {
      send.mockReturnValueOnce(finalPoll.promise)
      close()
      await waitFor(() => expect(send).toHaveBeenCalledTimes(4))
      reopen()
      act(() => gate.latch('update_required'))
      await act(async () => finalPoll.resolve(codexState('connected')))
      expectCloseLocked()
      fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
      reopen()
      await wait()
      expect(hasUnsavedDrafts()).toBe(false)
      expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled()
    } finally {
      finalPoll.resolve(codexState('disconnected'))
      view.unmount()
    }
  })

  it('keeps the dismissal lock across update_required after a late disconnect reply', async () => {
    const gate = historyGate()
    const disconnected = deferred<Response>()
    send.mockResolvedValueOnce(codexState('connected')).mockReturnValueOnce(disconnected.promise)
    const { view } = openDialog({ gate })
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

      act(() => gate.latch('update_required'))
      await act(async () => disconnected.resolve(codexEnded()))
      expect(hasUnsavedDrafts()).toBe(true)
      expectCloseLocked()

      fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
      expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
      expect(hasUnsavedDrafts()).toBe(false)
    } finally {
      view.unmount()
    }
  })

  it.each([
    ['credential_outcome_unknown', () => apiError('credential_outcome_unknown', 503)],
    ['a 502 with no contract body', () => new Response('', { status: 502 })],
  ])('a disconnect answered with %s stays unconfirmed across a boundary', async (_name, reply) => {
    const gate = historyGate()
    send.mockResolvedValueOnce(codexState('connected')).mockResolvedValueOnce(reply())
    const { view } = openDialog({ gate })
    try {
      const disconnect = await screen.findByRole('button', { name: 'Disconnect ChatGPT' })
      onChanged.mockClear()
      fireEvent.click(disconnect)
      expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
      expect(onChanged).toHaveBeenCalledTimes(1)
      expect(hasUnsavedDrafts()).toBe(true)

      act(() => gate.latch('update_required'))
      expect(hasUnsavedDrafts()).toBe(true)
      expectCloseLocked()
      fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
      expect(hasUnsavedDrafts()).toBe(false)
    } finally {
      view.unmount()
    }
  })

  it('a disconnect the intake API refused holds nothing across a boundary', async () => {
    const gate = historyGate()
    send
      .mockResolvedValueOnce(codexState('connected'))
      .mockResolvedValueOnce(apiError('credential_busy', 409))
    const { view } = openDialog({ gate })
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/busy/)
      expect(hasUnsavedDrafts()).toBe(false)

      act(() => gate.latch('update_required'))
      expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled()
    } finally {
      view.unmount()
    }
  })

  describe.each(['history_changed', 'update_required'] as const)('across %s', (boundaryKind) => {
    const crossBoundary = (gate: WriteGate) => {
      if (boundaryKind === 'history_changed') {
        gate.observeHistory(HISTORY_B)
      } else {
        gate.latch('update_required')
      }
    }

    const discardIfOffered = () => {
      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
        expect(hasUnsavedDrafts()).toBe(false)
      }
    }

    it('holds a start whose reply was lost', async () => {
      const gate = historyGate()
      send
        .mockResolvedValueOnce(codexState('disconnected'))
        .mockRejectedValueOnce(new TypeError('network_failed'))
      const { view } = openDialog({ gate, handoff: boundaryKind === 'history_changed' })
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
        await screen.findByText(FAILED)
        expect(hasUnsavedDrafts()).toBe(true)

        act(() => crossBoundary(gate))
        expect(hasUnsavedDrafts()).toBe(true)
        expectCloseLocked()
        discardIfOffered()
      } finally {
        view.unmount()
      }
    })

    it('holds a sign-in poll that confirms the account after the boundary, without confirming it', async () => {
      const gate = historyGate()
      const poll = deferred<Response>()
      const { view } = await startSignIn({ gate, handoff: boundaryKind === 'history_changed' })
      try {
        send.mockReturnValueOnce(poll.promise)
        await wait(POLL_MS)
        expect(send).toHaveBeenCalledTimes(4)

        act(() => crossBoundary(gate))
        await act(async () => poll.resolve(codexState('connected')))

        expect(onConfirmed).not.toHaveBeenCalled()
        expect(hasUnsavedDrafts()).toBe(true)
        expectCloseLocked()
        discardIfOffered()
      } finally {
        poll.resolve(codexState('disconnected'))
        view.unmount()
      }
    })

    it('holds a disconnect whose reply was lost until discard', async () => {
      const gate = historyGate()
      send
        .mockResolvedValueOnce(codexState('connected'))
        .mockRejectedValueOnce(new TypeError('network_failed'))
      const { view } = openDialog({ gate, handoff: boundaryKind === 'history_changed' })
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
        await screen.findByText(FAILED)
        expect(hasUnsavedDrafts()).toBe(true)

        act(() => crossBoundary(gate))
        expect(hasUnsavedDrafts()).toBe(true)
        expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
        discardIfOffered()
      } finally {
        view.unmount()
      }
    })

    it('a closed dialog whose final poll is out at the boundary sends no cancel', async () => {
      const gate = historyGate()
      const finalPoll = deferred<Response>()
      const { view } = await startSignIn({ gate, handoff: boundaryKind === 'history_changed' })
      try {
        send.mockReturnValueOnce(finalPoll.promise)
        close()
        await waitFor(() => expect(send).toHaveBeenCalledTimes(4))

        act(() => crossBoundary(gate))
        await act(async () => finalPoll.resolve(codexPending()))
        await wait(3 * POLL_MS)
        expect(asked().slice(3)).toEqual([statusRead(LOGIN)])
      } finally {
        view.unmount()
      }
    })
  })
})

type ModelAction = 'disconnect' | 'start' | 'cancel' | 'status'

/** The button each dialog command is sent from. */
const COMMAND_BUTTONS = {
  disconnect: 'Disconnect ChatGPT',
  start: 'Sign in with ChatGPT',
  cancel: 'Cancel sign-in',
} as const

type InFlight = {
  action: ModelAction
  loginId?: string
  reply: ReturnType<typeof deferred<Response>>
}

it('preserves the unconfirmed lock across seeded sequences of reopening, boundaries and late answers', async () => {
  const seeds = seedsFrom(
    'frontend/chatgpt-sign-in',
    [
      0x13579bdf, 0x31415926, 0x27182818, 0x9e3779b9, 0x7f4a7c15, 0xfeedface, 0x12345678,
      0x87654321, 0xdeadbeef, 0xcafebabe, 2349019073,
    ],
  )
  const executed = executedTuples('frontend/chatgpt-sign-in', 'default')
  let sawPending = false
  let sawCancel = false
  let sawConnected = false
  let sawNoIdCleanup = false
  let sawPendingRefusal = false
  let sawReopen = false
  try {
    for (const seed of seeds) {
      executed.add(seed, 32)
      let rng = seed

      const nextInt = (max: number) => {
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
        return (rng >>> 16) % max
      }

      const sequence: string[] = []
      clearUnsavedDrafts()
      resetCodexQueue()
      send.mockReset()
      onConfirmed.mockReset()
      onChanged.mockReset()

      const gate = historyGate()
      // The guest's account, as intake-server/src/agents/shared-vm/credentials/codex-login.ts `perform` keeps it.
      let vmState: 'disconnected' | 'pending' | 'connected' =
        seed % 2 === 0 ? 'connected' : 'disconnected'
      let pendingLoginId: string | undefined
      let lastStatusLogin: string | undefined
      const inflight: InFlight[] = []
      let boundaryReached = false
      let clientHasUnresolved = false

      send.mockImplementation(async (input, init) => {
        const path = new URL(String(input), location.origin).pathname
        const body = JSON.parse(String(init?.body)) as { action?: ModelAction; login_id?: string }
        const action: ModelAction = path === STATUS ? 'status' : (body.action ?? 'status')
        // A plain status read with no pending login changes nothing (codex-login.ts `action`).
        if (action === 'status' && body.login_id === undefined && vmState !== 'pending') {
          return codexState(vmState)
        }
        const reply = deferred<Response>()
        inflight.push({ action, loginId: body.login_id, reply })
        return reply.promise
      })

      /**
       * Answers one call as the intake API would. The guest's `perform` (codex-login.ts) throws for
       * a call that doesn't match its state; `codexCommandRunner` (credential-command.ts) reports
       * that as `unavailable`, which `refusedAnswer` (credential-commands.ts) sends as
       * `credential_unavailable`. A start on a signed-in account is `codex_already_signed_in`
       * (`codexAcknowledgement`). The dialog can't tell that answer from a failure after a change
       * applied, so for a start, cancel or disconnect it holds the change as unconfirmed.
       */
      const answer = async (item: InFlight, blocked: boolean) => {
        const refuse = () => {
          sawPendingRefusal = true
          if (item.action !== 'status' && !blocked) {
            clientHasUnresolved = true
          }
          item.reply.resolve(apiError('credential_unavailable', 503))
        }

        await act(async () => {
          if (item.action === 'start') {
            if (vmState === 'disconnected') {
              vmState = 'pending'
              pendingLoginId = loginId(1)
              sawPending = true
              clientHasUnresolved = true
              item.reply.resolve(codexStarted(1))
            } else if (vmState === 'connected') {
              item.reply.resolve(apiError('codex_already_signed_in', 409))
            } else {
              refuse()
            }
          } else if (item.action === 'cancel') {
            if (vmState === 'pending' && item.loginId === pendingLoginId) {
              vmState = 'disconnected'
              pendingLoginId = undefined
              sawCancel = true
              if (!blocked) {
                clientHasUnresolved = false
              }
              item.reply.resolve(apiEnded(item.loginId))
            } else {
              refuse()
            }
          } else if (item.action === 'disconnect') {
            if (vmState === 'pending') {
              refuse()
            } else {
              vmState = 'disconnected'
              pendingLoginId = undefined
              if (!blocked) {
                clientHasUnresolved = false
              }
              item.reply.resolve(codexEnded())
            }
          } else if (vmState === 'pending') {
            if (item.loginId !== undefined && item.loginId !== pendingLoginId) {
              refuse()
            } else {
              if (item.loginId === undefined) {
                sawNoIdCleanup = true
              }
              // Either status form can stay pending or promote the approved login (`perform`).
              if (nextInt(2) === 0) {
                vmState = 'connected'
                lastStatusLogin = pendingLoginId
                pendingLoginId = undefined
                sawConnected = true
                if (!blocked) {
                  clientHasUnresolved = false
                }
                item.reply.resolve(codexState('connected'))
              } else {
                item.reply.resolve(codexPending(pendingLoginIndex(pendingLoginId)))
              }
            }
          } else if (item.loginId !== undefined && item.loginId !== lastStatusLogin) {
            refuse()
          } else {
            if (!blocked) {
              clientHasUnresolved = false
            }
            item.reply.resolve(codexState(vmState))
          }
        })
      }

      const opened = openDialog({ gate })
      try {
        await screen.findByRole('button', {
          name: vmState === 'connected' ? 'Disconnect ChatGPT' : 'Sign in with ChatGPT',
        })

        for (let step = 0; step < 32; step++) {
          const blockNow = gate.blocked()
          const isBlocked = blockNow === 'history_changed' || blockNow === 'update_required'

          const enabled = (name: string) => {
            const button = screen.queryByRole('button', { name })
            return button !== null && !button.hasAttribute('disabled')
          }

          const choices: string[] = []
          if (enabled('Close')) {
            choices.push('reopen')
          }
          if (enabled('Disconnect ChatGPT')) {
            choices.push('disconnect')
          }
          if (enabled('Sign in with ChatGPT')) {
            choices.push('start')
          }
          if (enabled('Cancel sign-in')) {
            choices.push('cancel')
          }
          if (screen.queryByText('TEST-CODE')) {
            choices.push('poll')
          }
          if (blockNow === null && step >= 12) {
            choices.push('latch_update', 'mark_boundary')
          } else if (blockNow === 'update_required') {
            choices.push('mark_boundary')
          }
          if (inflight.length > 0) {
            choices.push('resolve_late', 'reject_late')
            const head = inflight[0]
            if (
              (head.action === 'disconnect' && vmState === 'connected') ||
              (head.action === 'status' && head.loginId !== undefined && vmState === 'pending')
            ) {
              choices.push('vm_state_shift')
            }
          }
          if (choices.length === 0) {
            choices.push('wait')
          }
          const action = choices[nextInt(choices.length)]
          sequence.push(`${action}@${blockNow ?? 'clear'}`)

          if (action === 'reopen') {
            // The closed dialog's final poll and cancel run first; the new dialog holds none of it.
            sawReopen = true
            close()
            for (let drained = 0; drained < 8 && inflight.length > 0; drained++) {
              await answer(inflight.shift()!, isBlocked)
              await wait(0)
            }
            reopen()
            await wait(0)
            boundaryReached = false
            clientHasUnresolved = false
          } else if (action === 'disconnect' || action === 'start' || action === 'cancel') {
            const name = COMMAND_BUTTONS[action]
            const before = inflight.length
            fireEvent.click(screen.getByRole('button', { name }))
            await wait(0)
            if (inflight.length > before && isBlocked) {
              boundaryReached = true
            }
          } else if (action === 'poll') {
            const before = inflight.length
            await wait(POLL_MS)
            if (inflight.length > before && isBlocked) {
              boundaryReached = true
            }
          } else if (action === 'latch_update') {
            act(() => gate.latch('update_required'))
            if (inflight.length > 0 || screen.queryByText('TEST-CODE') || clientHasUnresolved) {
              boundaryReached = true
            }
          } else if (action === 'mark_boundary') {
            act(() => gate.markBoundary())
            if (inflight.length > 0 || screen.queryByText('TEST-CODE') || clientHasUnresolved) {
              boundaryReached = true
            }
          } else if (action === 'resolve_late') {
            await answer(inflight.shift()!, isBlocked)
          } else if (action === 'vm_state_shift') {
            if (vmState === 'connected') {
              vmState = 'pending'
              pendingLoginId = loginId(2)
            } else if (vmState === 'pending') {
              vmState = 'disconnected'
              pendingLoginId = undefined
            }
          } else if (action === 'reject_late') {
            const item = inflight.shift()!
            if (!isBlocked) {
              clientHasUnresolved = true
              if (item.action === 'start' && pendingLoginId === undefined) {
                // The guest made the login just before the answer was lost.
                vmState = 'pending'
                pendingLoginId = loginId(1)
                sawPending = true
              }
            }
            await act(async () => {
              item.reply.reject(new TypeError('network_failed'))
            })
          } else {
            await wait(0)
          }

          const afterBlock = gate.blocked()
          const blockedAfter = afterBlock === 'history_changed' || afterBlock === 'update_required'
          if (blockedAfter && boundaryReached) {
            try {
              expect(hasUnsavedDrafts()).toBe(true)
              expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
            } catch (error) {
              throw new Error(
                `Seed ${seed} failed at step ${step} [${sequence.join(', ')}]: ${String(error)}`,
                { cause: error },
              )
            }
          }
          if (!screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })) {
            reopen()
          }
        }
      } finally {
        for (const pending of inflight) {
          pending.reply.resolve(codexState('disconnected'))
        }
        opened.view.unmount()
        clearUnsavedDrafts()
      }
    }
  } finally {
    executed.report()
  }
  // The quick profile runs too few seeds to reach every case.
  if (!fullCorpus()) {
    return
  }
  expect({
    sawPending,
    sawCancel,
    sawConnected,
    sawNoIdCleanup,
    sawPendingRefusal,
    sawReopen,
  }).toEqual({
    sawPending: true,
    sawCancel: true,
    sawConnected: true,
    sawNoIdCleanup: true,
    sawPendingRefusal: true,
    sawReopen: true,
  })
}, 120_000)

/** The index `loginId(n)` was made from, so a pending reply names the same login. */
function pendingLoginIndex(id: string | undefined) {
  return id === loginId(2) ? 2 : 1
}

/** A cancel's acknowledgement, naming the login it ended. */
function apiEnded(id: string | undefined) {
  return codexEnded(pendingLoginIndex(id))
}
