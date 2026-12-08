import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import { createServerQueryClient } from '#/queries/client'
import { render } from '#/test/render'
import { ChatGPTSignIn } from './ChatGPTSignIn'
import { KEY_PAUSE_MS } from './usePersonalClaudeCredential'
import { POLL_MS, resetRunnerQueue } from './useChatGPTSignIn'
import { deferred } from '#/test/deferred'
import { BoundaryHandoffContext, WriteGateContext } from '#/context'
import { clearUnsavedDrafts, hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { createWriteGate } from '#/lifecycle/write-gate'

let send: Mock<typeof fetch>
let onConfirmed: Mock<() => void | Promise<boolean | void>>
let onChanged: Mock<() => void | Promise<boolean | void>>

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  send = vi.fn<typeof fetch>()
  onConfirmed = vi.fn()
  onChanged = vi.fn()
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('fetch', send)
})

afterEach(() => {
  resetRunnerQueue()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function challenge(loginId = 'device-1') {
  return Response.json({
    state: 'pending',
    loginId,
    userCode: 'TEST-CODE',
    verificationUrl: 'https://auth.openai.com/codex/device',
  })
}

const signedOut = () => Response.json({ state: 'disconnected' })

const sent = () => send.mock.calls.map(([, request]) => JSON.parse(String(request?.body)))

const authorizations = () =>
  send.mock.calls.map(([, request]) => new Headers(request?.headers).get('authorization'))

async function wait(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

function openDialog(cache = createServerQueryClient()) {
  render(<ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />, { cache })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  return cache
}

const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))

async function enterKey(value = 'key') {
  fireEvent.change(screen.getByLabelText('Codex runner management key'), { target: { value } })
  await wait(KEY_PAUSE_MS)
}

/** Opens the dialog, reads the status with the key, and starts a sign-in. */
async function startSignIn(cache?: ReturnType<typeof createServerQueryClient>) {
  send.mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(challenge())
  openDialog(cache)
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
}

it('commands wait for the protected status read with the key', async () => {
  send.mockResolvedValueOnce(signedOut())
  openDialog()
  expect(screen.queryByRole('button', { name: 'Sign in with ChatGPT' })).not.toBeInTheDocument()
  await enterKey()
  expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
  expect(sent()).toEqual([{ action: 'status' }])
})

it('shows the device challenge and cancels only its login', async () => {
  await startSignIn()
  expect(
    screen.getByRole('link', { name: 'OpenAI device verification' }).getAttribute('href'),
  ).toBe('https://auth.openai.com/codex/device')
  send.mockResolvedValueOnce(signedOut())
  fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }))
  await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
  expect(sent().at(-1)).toEqual({ action: 'cancel', loginId: 'device-1' })
})

it('closes by itself once a poll confirms the account', async () => {
  await startSignIn()
  send
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
  await wait(3000)
  expect(sent().at(-1)).toEqual({ action: 'status', loginId: 'device-1' })
  expect(screen.getByRole('dialog')).toBeVisible()
  await wait(3000)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(onConfirmed).toHaveBeenCalledTimes(1)
  await wait(9000)
  expect(send).toHaveBeenCalledTimes(4)
})

it('stays open with its key and Disconnect held until the confirmed account is recorded', async () => {
  const recording = deferred<void>()
  const confirmed = vi.fn(() => recording.promise)
  send.mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(challenge())
  render(<ChatGPTSignIn onConfirmed={confirmed} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
  send
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
  await wait(6000)
  expect(confirmed).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Signed in to ChatGPT. Updating the model list…')).toBeVisible()
  // Nothing can change the account, or end its sign-in, until it is recorded.
  expect(screen.getByRole('button', { name: 'Disconnect ChatGPT' })).toBeDisabled()
  expect(screen.getByLabelText('Codex runner management key')).toBeDisabled()
  await act(async () => recording.resolve())
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('stays open to say the model list may be out of date when it couldn’t be marked', async () => {
  const confirmed = vi.fn(async () => false)
  send.mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(challenge())
  render(<ChatGPTSignIn onConfirmed={confirmed} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
  send
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
  await wait(6000)
  expect(confirmed).toHaveBeenCalledTimes(1)
  expect(
    screen.getByText('Codex’s model list may be out of date for up to a minute.'),
  ).toBeVisible()
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Disconnect ChatGPT' })).toBeEnabled()
})

it('an account already signed in is shown, not closed', async () => {
  send.mockResolvedValueOnce(Response.json({ state: 'connected' }))
  openDialog()
  await enterKey()
  expect(await screen.findByText('Signed in to ChatGPT')).toBeVisible()
  expect(onConfirmed).not.toHaveBeenCalled()
})

it('a disconnect whose model list couldn’t be marked says the list may be out of date', async () => {
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockResolvedValueOnce(signedOut())
  onChanged.mockResolvedValue(false)
  openDialog()
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
  expect(
    await screen.findByText('Codex’s model list may be out of date for up to a minute.'),
  ).toBeVisible()
  expect(sent().at(-1)).toEqual({ action: 'disconnect' })
})

it('holds its key and controls while a disconnect is recorded, then says the list may be out of date', async () => {
  const recording = deferred<boolean>()
  onChanged.mockReturnValue(recording.promise)
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockResolvedValueOnce(signedOut())
  openDialog()
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
  await wait(0)
  expect(sent().at(-1)).toEqual({ action: 'disconnect' })
  expect(screen.getByLabelText('Codex runner management key')).toBeDisabled()
  await act(async () => recording.resolve(false))
  expect(
    screen.getByText('Codex’s model list may be out of date for up to a minute.'),
  ).toBeVisible()
  expect(screen.getByLabelText('Codex runner management key')).toBeEnabled()
})

it('closing mid-sign-in makes one final poll, cancels the pending login and has the card read again', async () => {
  await startSignIn()
  send.mockResolvedValueOnce(challenge()).mockResolvedValueOnce(signedOut())
  onChanged.mockClear()
  close()
  expect(onChanged).toHaveBeenCalledTimes(1)
  await wait()
  expect(sent().slice(2)).toEqual([
    { action: 'status', loginId: 'device-1' },
    { action: 'cancel', loginId: 'device-1' },
  ])
  expect(onChanged).toHaveBeenCalledTimes(2)
  await wait(9000)
  expect(send).toHaveBeenCalledTimes(4)
})

it('the final poll completes a login already approved, with nothing to cancel', async () => {
  await startSignIn()
  send.mockResolvedValueOnce(Response.json({ state: 'connected' }))
  close()
  await wait()
  expect(sent().slice(2)).toEqual([{ action: 'status', loginId: 'device-1' }])
})

it('closing with a call queued drops it unsent; reopening with a new key holds only that key', async () => {
  let answer: (value: Response) => void = () => undefined

  await startSignIn()
  // A poll is running, so every later call waits behind it in the queue.
  send.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  await wait(3000)
  expect(send).toHaveBeenCalledTimes(3)
  close()
  send
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(signedOut())
    .mockResolvedValueOnce(signedOut())
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  expect(screen.getByLabelText('Codex runner management key')).toHaveValue('')
  // Its status read queues behind the old poll; a second key ends it before it is sent.
  await enterKey('first try')
  await enterKey('new key')
  // The old poll answers late; it changes nothing in the new dialog.
  await act(async () => answer(Response.json({ state: 'connected' })))
  await wait()
  expect(onConfirmed).not.toHaveBeenCalled()
  expect(sent().slice(3)).toEqual([
    { action: 'status', loginId: 'device-1' },
    { action: 'cancel', loginId: 'device-1' },
    { action: 'status' },
  ])
  expect(authorizations()).toEqual([...Array(5).fill('Bearer key'), 'Bearer new key'])
  expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible()
})

it('editing the key while signing in stops the poll, ignores its late answer and finishes the old login', async () => {
  let answer: (value: Response) => void = () => undefined

  await startSignIn()
  send.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  await wait(3000)
  expect(send).toHaveBeenCalledTimes(3)
  send
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(signedOut())
    .mockResolvedValueOnce(signedOut())
  await enterKey('other key')
  await act(async () => answer(Response.json({ state: 'connected' })))
  await wait(9000)
  expect(onConfirmed).not.toHaveBeenCalled()
  expect(screen.queryByText('Signed in to ChatGPT')).not.toBeInTheDocument()
  expect(sent().slice(3)).toEqual([
    { action: 'status', loginId: 'device-1' },
    { action: 'cancel', loginId: 'device-1' },
    { action: 'status' },
  ])
  expect(authorizations().slice(3)).toEqual(['Bearer key', 'Bearer key', 'Bearer other key'])
  expect(send).toHaveBeenCalledTimes(6)
})

it('closing after a start whose answer was lost finds the pending login and cancels it', async () => {
  send.mockResolvedValueOnce(signedOut())
  openDialog()
  await enterKey()
  send.mockRejectedValueOnce(new TypeError('network_failed'))
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
  send
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(signedOut())
  close()
  await wait()
  expect(sent()).toEqual([
    { action: 'status' },
    { action: 'start' },
    { action: 'status' },
    { action: 'status', loginId: 'device-1' },
    { action: 'cancel', loginId: 'device-1' },
  ])
})

it('a failed poll stops polling and says the status is unconfirmed', async () => {
  await startSignIn()
  send.mockResolvedValueOnce(new Response('nope', { status: 500 }))
  await wait(3000)
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
  await wait(9000)
  expect(send).toHaveBeenCalledTimes(3)
})

it('app-wide reconciliation does not re-poll a failed sign-in', async () => {
  const cache = createServerQueryClient()
  await startSignIn(cache)
  send
    .mockResolvedValueOnce(new Response('nope', { status: 500 }))
    .mockResolvedValue(Response.json({ state: 'connected' }))
  await wait(3000)
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
  await act(async () => {
    await cache.invalidateQueries()
    await vi.advanceTimersByTimeAsync(10)
  })
  expect(send).toHaveBeenCalledTimes(3)
})

it('a poll that reconciliation cancels and replays adopts the call still running', async () => {
  let answer: (value: Response) => void = () => undefined

  const cache = createServerQueryClient()
  await startSignIn(cache)
  send
    .mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
    .mockImplementation(async () => new Response('busy', { status: 409 }))
  await wait(3000)
  expect(send).toHaveBeenCalledTimes(3)
  await act(async () => {
    await cache.cancelQueries()
    void cache.invalidateQueries()
    await vi.advanceTimersByTimeAsync(10)
  })
  await act(async () => answer(Response.json({ state: 'denied' })))
  expect(await screen.findByText('Sign-in was declined or expired.')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(send).toHaveBeenCalledTimes(3)
})

it('keeps polling while the tab is hidden, since sign-in completes on the OpenAI tab', async () => {
  focusManager.setFocused(false)
  try {
    await startSignIn()
    send.mockImplementation(async () => challenge())
    await wait(6000)
    expect(send.mock.calls.length).toBeGreaterThanOrEqual(4)
  } finally {
    focusManager.setFocused(undefined)
  }
})

it('commands wait for this login’s poll, which can end the login', async () => {
  let answer: (value: Response) => void = () => undefined

  await startSignIn()
  send.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  await wait(3000)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel sign-in' })).toBeDisabled())
  await act(async () => answer(Response.json({ state: 'denied' })))
  expect(await screen.findByText('Sign-in was declined or expired.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
  expect(send).toHaveBeenCalledTimes(3)
})

it('closing a reopened dialog while its first read waits in the queue never sends that read', async () => {
  let answer: (value: Response) => void = () => undefined

  await startSignIn()
  send.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  await wait(3000)
  close()
  send.mockResolvedValueOnce(challenge()).mockResolvedValueOnce(signedOut())
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey('second key')
  close()
  await act(async () => answer(challenge()))
  await wait()
  expect(sent().slice(3)).toEqual([
    { action: 'status', loginId: 'device-1' },
    { action: 'cancel', loginId: 'device-1' },
  ])
  expect(authorizations()).not.toContain('Bearer second key')
})

it('closing while a start is still unanswered finishes the login it creates', async () => {
  let answer: (value: Response) => void = () => undefined

  send.mockResolvedValueOnce(signedOut())
  openDialog()
  await enterKey()
  send.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  await wait()
  close()
  send.mockResolvedValueOnce(challenge()).mockResolvedValueOnce(signedOut())
  await act(async () => answer(challenge()))
  await wait()
  expect(sent()).toEqual([
    { action: 'status' },
    { action: 'start' },
    { action: 'status', loginId: 'device-1' },
    { action: 'cancel', loginId: 'device-1' },
  ])
})

it('a sign-in that is declined or expires has the card read the VM again', async () => {
  await startSignIn()
  onChanged.mockClear()
  send.mockResolvedValueOnce(Response.json({ state: 'denied' }))
  await wait(3000)
  expect(await screen.findByText('Sign-in was declined or expired.')).toBeVisible()
  expect(onChanged).toHaveBeenCalledTimes(1)
  expect(onConfirmed).not.toHaveBeenCalled()
})

it('the challenge leaves the query cache once the dialog closes', async () => {
  const cache = createServerQueryClient()
  await startSignIn(cache)
  send.mockResolvedValueOnce(challenge()).mockResolvedValueOnce(signedOut())
  close()
  await wait()
  const held = cache
    .getQueryCache()
    .getAll()
    .filter((query) => JSON.stringify(query.queryKey).includes('codex-login'))
  expect(held).toEqual([])
  expect(
    JSON.stringify(
      cache
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('TEST-CODE')
})

it('closing after a start the runner refused leaves other logins alone', async () => {
  send.mockResolvedValueOnce(signedOut())
  openDialog()
  await enterKey()
  send.mockResolvedValueOnce(new Response('{}', { status: 409 }))
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
  close()
  await wait()
  expect(sent()).toEqual([{ action: 'status' }, { action: 'start' }])
})

it('a disconnect whose answer was lost has the card read the VM again', async () => {
  send.mockResolvedValueOnce(Response.json({ state: 'connected' }))
  openDialog()
  await enterKey()
  onChanged.mockClear()
  send.mockRejectedValueOnce(new TypeError('network_failed'))
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
  expect(onChanged).toHaveBeenCalledTimes(1)
  expect(sent()).toEqual([{ action: 'status' }, { action: 'disconnect' }])
})

it('once the page needs an update, an open sign-in sends no further runner call and stores nothing', async () => {
  const gate = createWriteGate()
  send.mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(challenge())
  render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
  const calls = send.mock.calls.length

  act(() => gate.latch('update_required'))
  await wait(10_000)
  expect(send).toHaveBeenCalledTimes(calls)
  expect(sessionStorage.length).toBe(0)
})

it('a runner call already out when the page needs an update is the last one sent', async () => {
  const gate = createWriteGate()
  const poll = deferred<Response>()
  send
    .mockResolvedValueOnce(signedOut())
    .mockResolvedValueOnce(challenge())
    .mockImplementationOnce(() => poll.promise)
  render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
  // The next poll goes out and is held there.
  await wait(POLL_MS)
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3))

  act(() => gate.latch('update_required'))
  // The held poll answers that the login still waits, so another poll would come due.
  await act(async () => {
    poll.resolve(challenge())
  })
  await wait(10_000)
  expect(send).toHaveBeenCalledTimes(3)
  expect(sessionStorage.length).toBe(0)
})

it('a start the page refuses after it needs an update says nothing was sent and reports no change', async () => {
  const gate = createWriteGate()
  send.mockResolvedValueOnce(signedOut())
  render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey()
  const start = await screen.findByRole('button', { name: 'Sign in with ChatGPT' })

  act(() => gate.latch('update_required'))
  fireEvent.click(start)
  expect(
    await screen.findByText(
      /needs an update before it can reach the Codex runner\. Nothing was sent\./,
    ),
  ).toBeVisible()
  await wait(10_000)
  expect(sent()).toEqual([{ action: 'status' }])
  expect(onChanged).not.toHaveBeenCalled()

  // Closing doesn't treat it as a start whose outcome is unknown.
  close()
  await wait(10_000)
  expect(sent()).toEqual([{ action: 'status' }])
  expect(onChanged).not.toHaveBeenCalled()
})

it('unmounting on a restore adoption dispatches no status or cancel call to the restored page', async () => {
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  send.mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(challenge())
  const view = render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(await screen.findByText('TEST-CODE')).toBeVisible()
  onChanged.mockClear()
  const sentBeforeAdoption = send.mock.calls.length

  act(() => gate.adoptHistory('70000000-0000-4000-8000-00000000000b'))
  view.unmount()
  await wait(10_000)
  expect(send).toHaveBeenCalledTimes(sentBeforeAdoption)
  expect(onChanged).not.toHaveBeenCalled()
})

it('treats a dispatched disconnect caught by a history boundary as unconfirmed and locks modal close until discard', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const disconnected = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockReturnValueOnce(disconnected.promise)
  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }}>
        <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey()
    onChanged.mockClear()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    expect(hasUnsavedDrafts()).toBe(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

    act(() => {
      gate.observeHistory('70000000-0000-4000-8000-00000000000b')
      disconnected.resolve(Response.json({ state: 'disconnected' }))
    })
    await wait()

    expect(await screen.findByText(/Could not confirm sign-in status/)).toBeVisible()
    expect(
      screen.getByText(/An earlier sign-in change didn’t confirm before the restore/),
    ).toBeVisible()
    expect(screen.queryByText(/Nothing was sent/)).toBeNull()
    expect(onChanged).not.toHaveBeenCalled()
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('retains unconfirmed lock on a post-dispatch network drop across boundary and across management-key edits', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const disconnected = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockReturnValueOnce(disconnected.promise)
  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }}>
        <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey()
    onChanged.mockClear()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

    act(() => {
      gate.observeHistory('70000000-0000-4000-8000-00000000000b')
      disconnected.reject(new TypeError('network_failed'))
    })
    await wait()

    expect(await screen.findByText(/Could not confirm sign-in status/)).toBeVisible()
    expect(
      screen.getByText(/An earlier sign-in change didn’t confirm before the restore/),
    ).toBeVisible()
    expect(screen.queryByText(/Nothing was sent/)).toBeNull()
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

    await enterKey('another-key')
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('holds lock across boundary when management key was edited while disconnect was already in flight', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const disconnected = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockReturnValueOnce(disconnected.promise)
    .mockResolvedValue(Response.json({ state: 'connected' }))
  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }}>
        <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey()
    onChanged.mockClear()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

    // Editing the key before the boundary cannot drop the active in-flight op's tracking.
    await enterKey('rotated-before-boundary')
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => {
      gate.observeHistory('70000000-0000-4000-8000-00000000000b')
      disconnected.reject(new TypeError('network_failed'))
    })
    await wait()

    expect(await screen.findByText(/database was restored from a backup/)).toBeVisible()
    expect(
      screen.getByText(/An earlier sign-in change didn’t confirm before the restore/),
    ).toBeVisible()
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

    await enterKey('rotated-after-boundary')
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('guards modal dismissal across update_required with an in-flight action until Discard and close', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const disconnected = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockReturnValueOnce(disconnected.promise)

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

    act(() => gate.latch('update_required'))
    const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
    expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    disconnected.resolve(Response.json({ state: 'connected' }))
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('retains unconfirmed dismissal lock across update_required when rekeyed after late disconnect reply', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const disconnected = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockReturnValueOnce(disconnected.promise)
    .mockResolvedValue(Response.json({ state: 'connected' }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

    act(() => gate.latch('update_required'))
    await act(async () => {
      disconnected.resolve(Response.json({ state: 'disconnected' }))
    })
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

    await enterKey('rotated-after-update-required')
    expect(hasUnsavedDrafts()).toBe(true)
    const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
    expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    disconnected.resolve(Response.json({ state: 'disconnected' }))
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('preserves unconfirmed lock across seeded sequences of rekey, boundary latch, and late settlement', async () => {
  const seeds = [
    0x13579bdf, 0x31415926, 0x27182818, 0x9e3779b9, 0x7f4a7c15, 0xfeedface, 0x12345678, 0x87654321,
    0xdeadbeef, 0xcafebabe,
  ]
  let sawPending = false
  let sawCancel = false
  let sawConnected = false
  let sawNoIdCleanup = false
  let sawPendingRefusal = false

  for (const seed of seeds) {
    let rng = seed

    const nextInt = (max: number) => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
      return (rng >>> 16) % max
    }

    const sequence: string[] = []
    clearUnsavedDrafts()
    resetRunnerQueue()
    send.mockReset()
    onConfirmed.mockReset()
    onChanged.mockReset()

    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    // Model matches intake-server/src/agents/shared-vm/codex-login.ts:528-581.
    let vmState: 'disconnected' | 'pending' | 'connected' =
      seed % 2 === 0 ? 'connected' : 'disconnected'
    let pendingLoginId: string | undefined
    let lastStatusLogin: string | undefined
    const inflight: Array<{
      action: 'disconnect' | 'start' | 'cancel' | 'status'
      loginId?: string
      reply: ReturnType<typeof deferred<Response>>
    }> = []

    send.mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { action: string; loginId?: string }
      if (body.action === 'status' && !body.loginId && vmState !== 'pending') {
        return Response.json({ state: vmState })
      }
      const action = body.action as 'disconnect' | 'start' | 'cancel' | 'status'
      const reply = deferred<Response>()
      inflight.push({ action, loginId: body.loginId, reply })
      return reply.promise
    })

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
      </WriteGateContext.Provider>,
    )
    let boundaryReached = false
    let clientHasUnresolved = false
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
      await enterKey('seed-key-0')
      await screen.findByRole('button', {
        name: vmState === 'connected' ? 'Disconnect ChatGPT' : 'Sign in with ChatGPT',
      })

      for (let step = 0; step < 32; step++) {
        const blockNow = gate.blocked()
        const isBlocked = blockNow === 'history_changed' || blockNow === 'update_required'
        const disconnectBtn = screen.queryByRole('button', { name: 'Disconnect ChatGPT' })
        const startBtn = screen.queryByRole('button', { name: 'Sign in with ChatGPT' })
        const cancelBtn = screen.queryByRole('button', { name: 'Cancel sign-in' })
        const choices: string[] = ['editKey']
        if (disconnectBtn && !disconnectBtn.hasAttribute('disabled')) {
          choices.push('disconnect')
        }
        if (startBtn && !startBtn.hasAttribute('disabled')) {
          choices.push('start')
        }
        if (cancelBtn && !cancelBtn.hasAttribute('disabled')) {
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
        const action = choices[nextInt(choices.length)]
        sequence.push(`${action}@${blockNow ?? 'clear'}`)

        if (action === 'editKey') {
          await enterKey(`seed-key-${step + 1}`)
          await wait(0)
          if (!isBlocked && inflight.length === 0 && pendingLoginId === undefined) {
            clientHasUnresolved = false
          }
        } else if (action === 'disconnect') {
          const button = screen.queryByRole('button', { name: 'Disconnect ChatGPT' })
          if (button && !button.hasAttribute('disabled')) {
            const before = inflight.length
            fireEvent.click(button)
            await wait(0)
            if (inflight.length > before && isBlocked) {
              boundaryReached = true
            }
          }
        } else if (action === 'start') {
          const button = screen.queryByRole('button', { name: 'Sign in with ChatGPT' })
          if (button && !button.hasAttribute('disabled')) {
            const before = inflight.length
            fireEvent.click(button)
            await wait(0)
            if (inflight.length > before && isBlocked) {
              boundaryReached = true
            }
          }
        } else if (action === 'cancel') {
          const button = screen.queryByRole('button', { name: 'Cancel sign-in' })
          if (button && !button.hasAttribute('disabled')) {
            fireEvent.click(button)
            await wait(0)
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
          const item = inflight.shift()!
          await act(async () => {
            if (item.action === 'start') {
              if (vmState === 'disconnected') {
                vmState = 'pending'
                pendingLoginId = 'device-1'
                sawPending = true
                clientHasUnresolved = true
                item.reply.resolve(challenge(pendingLoginId))
              } else if (vmState === 'connected') {
                // codex-login.ts:583-598 returns connected when an account is already active.
                clientHasUnresolved = false
                item.reply.resolve(Response.json({ state: 'connected' }))
              } else {
                sawPendingRefusal = true
                if (!isBlocked) {
                  clientHasUnresolved = true
                }
                item.reply.resolve(new Response('{}', { status: 409 }))
              }
            } else if (item.action === 'cancel') {
              if (vmState === 'pending' && item.loginId === pendingLoginId) {
                vmState = 'disconnected'
                pendingLoginId = undefined
                sawCancel = true
                clientHasUnresolved = false
                item.reply.resolve(signedOut())
              } else {
                if (!isBlocked) {
                  clientHasUnresolved = true
                }
                item.reply.resolve(new Response('{}', { status: 409 }))
              }
            } else if (item.action === 'disconnect') {
              if (vmState === 'pending') {
                sawPendingRefusal = true
                if (!isBlocked) {
                  clientHasUnresolved = true
                }
                item.reply.resolve(new Response('{}', { status: 409 }))
              } else {
                vmState = 'disconnected'
                pendingLoginId = undefined
                clientHasUnresolved = false
                item.reply.resolve(signedOut())
              }
            } else if (vmState === 'pending') {
              if (item.loginId !== undefined && item.loginId !== pendingLoginId) {
                sawPendingRefusal = true
                if (!isBlocked) {
                  clientHasUnresolved = true
                }
                item.reply.resolve(new Response('{}', { status: 409 }))
              } else {
                if (!item.loginId) {
                  sawNoIdCleanup = true
                }
                // Matches codex-login.ts:554-571: either status form can stay pending or promote to connected.
                if (nextInt(2) === 0) {
                  vmState = 'connected'
                  lastStatusLogin = pendingLoginId
                  pendingLoginId = undefined
                  sawConnected = true
                  clientHasUnresolved = false
                  item.reply.resolve(Response.json({ state: 'connected' }))
                } else {
                  item.reply.resolve(challenge(pendingLoginId))
                }
              }
            } else if (item.loginId !== undefined && item.loginId !== lastStatusLogin) {
              sawPendingRefusal = true
              if (!isBlocked) {
                clientHasUnresolved = true
              }
              item.reply.resolve(new Response('{}', { status: 409 }))
            } else {
              clientHasUnresolved = false
              item.reply.resolve(Response.json({ state: vmState }))
            }
          })
        } else if (action === 'vm_state_shift') {
          if (vmState === 'connected') {
            vmState = 'pending'
            pendingLoginId = 'other-device'
          } else if (vmState === 'pending') {
            vmState = 'disconnected'
            pendingLoginId = undefined
          }
        } else if (action === 'reject_late') {
          const item = inflight.shift()!
          if (!isBlocked) {
            clientHasUnresolved = true
            if (item.action === 'start' && pendingLoginId === undefined) {
              // Simulate the server creating the pending login right before the reply drops.
              vmState = 'pending'
              pendingLoginId = 'device-1'
              sawPending = true
            }
          }
          await act(async () => {
            item.reply.reject(new TypeError('network_failed'))
          })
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
          fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
        }
      }
    } finally {
      for (const pending of inflight) {
        pending.reply.resolve(signedOut())
      }
      view.unmount()
      clearUnsavedDrafts()
    }
  }

  expect({ sawPending, sawCancel, sawConnected, sawNoIdCleanup, sawPendingRefusal }).toEqual({
    sawPending: true,
    sawCancel: true,
    sawConnected: true,
    sawNoIdCleanup: true,
    sawPendingRefusal: true,
  })
})

for (const boundaryKind of ['history_changed', 'update_required'] as const) {
  it(`holds a lost start reply across ${boundaryKind} via startUnconfirmed`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    send.mockResolvedValueOnce(signedOut()).mockRejectedValueOnce(new TypeError('network_failed'))

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <BoundaryHandoffContext.Provider
          value={
            boundaryKind === 'history_changed'
              ? { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }
              : null
          }
        >
          <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
        </BoundaryHandoffContext.Provider>
      </WriteGateContext.Provider>,
    )
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
      await enterKey()
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
      await screen.findByText(/Could not confirm sign-in status/)
      expect(hasUnsavedDrafts()).toBe(true)

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory('70000000-0000-4000-8000-00000000000b')
        } else {
          gate.latch('update_required')
        }
      })

      expect(hasUnsavedDrafts()).toBe(true)
      const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
      fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()

      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
        expect(hasUnsavedDrafts()).toBe(false)
      }
    } finally {
      view.unmount()
      clearUnsavedDrafts()
    }
  })

  it(`holds an in-flight retire finishLogin cleanup after rekeying across ${boundaryKind}`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    const cleanupStatus = deferred<Response>()
    send
      .mockResolvedValueOnce(signedOut())
      .mockResolvedValueOnce(challenge())
      .mockReturnValueOnce(cleanupStatus.promise)
      .mockResolvedValueOnce(signedOut())
      .mockResolvedValue(signedOut())

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <BoundaryHandoffContext.Provider
          value={
            boundaryKind === 'history_changed'
              ? { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }
              : null
          }
        >
          <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
        </BoundaryHandoffContext.Provider>
      </WriteGateContext.Provider>,
    )
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
      await enterKey('key-1')
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
      expect(await screen.findByText('TEST-CODE')).toBeVisible()

      // Rekeying ends generation 1 cleanly and dispatches finishLogin status/cancel on runnerQueue.
      await enterKey('key-2')
      expect(hasUnsavedDrafts()).toBe(true)

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory('70000000-0000-4000-8000-00000000000b')
        } else {
          gate.latch('update_required')
        }
      })

      // Still locked while finishLogin is in flight across the boundary.
      expect(hasUnsavedDrafts()).toBe(true)
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

      await act(async () => {
        cleanupStatus.resolve(Response.json({ state: 'connected' }))
      })

      // Remains locked in unconfirmedOps after cleanup finishes post-boundary.
      expect(hasUnsavedDrafts()).toBe(true)
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
      const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
      fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()

      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
        expect(hasUnsavedDrafts()).toBe(false)
      }
    } finally {
      cleanupStatus.resolve(signedOut())
      view.unmount()
      clearUnsavedDrafts()
    }
  })
}

for (const boundaryKind of ['history_changed', 'update_required'] as const) {
  it(`holds an active device-login poll across ${boundaryKind} when the poll confirms connected`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    const pollReply = deferred<Response>()
    send
      .mockResolvedValueOnce(signedOut())
      .mockResolvedValueOnce(challenge())
      .mockReturnValueOnce(pollReply.promise)

    const onLoad = vi.fn()
    const view = render(
      <WriteGateContext.Provider value={gate}>
        <BoundaryHandoffContext.Provider
          value={
            boundaryKind === 'history_changed' ? { state: 'read', onLoad, onRetry: vi.fn() } : null
          }
        >
          <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
        </BoundaryHandoffContext.Provider>
      </WriteGateContext.Provider>,
    )
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
      await enterKey()
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
      expect(await screen.findByText('TEST-CODE')).toBeVisible()

      await wait(POLL_MS)
      expect(send).toHaveBeenCalledTimes(3)

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory('70000000-0000-4000-8000-00000000000b')
        } else {
          gate.latch('update_required')
        }
      })

      await act(async () => {
        pollReply.resolve(Response.json({ state: 'connected' }))
      })

      expect(onConfirmed).not.toHaveBeenCalled()
      expect(hasUnsavedDrafts()).toBe(true)
      const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
      fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()

      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
        expect(hasUnsavedDrafts()).toBe(false)
      }
    } finally {
      pollReply.resolve(Response.json({ state: 'disconnected' }))
      view.unmount()
      clearUnsavedDrafts()
    }
  })

  it(`holds failed finishLogin cleanup across a subsequent ${boundaryKind} after clearing the key`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    send
      .mockResolvedValueOnce(signedOut())
      .mockResolvedValueOnce(challenge())
      .mockRejectedValueOnce(new TypeError('network_failed'))

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <BoundaryHandoffContext.Provider
          value={
            boundaryKind === 'history_changed'
              ? { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }
              : null
          }
        >
          <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
        </BoundaryHandoffContext.Provider>
      </WriteGateContext.Provider>,
    )
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
      await enterKey('key-1')
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
      expect(await screen.findByText('TEST-CODE')).toBeVisible()

      // Clear the key to blank: retire() runs finishLogin cleanup, which drops before the boundary.
      fireEvent.change(screen.getByLabelText('Codex runner management key'), {
        target: { value: '' },
      })
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
      expect(hasUnsavedDrafts()).toBe(true)
      expect(
        screen.getByText(/An earlier sign-in change wasn’t confirmed; enter the management key/),
      ).toBeVisible()

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory('70000000-0000-4000-8000-00000000000b')
        } else {
          gate.latch('update_required')
        }
      })

      expect(hasUnsavedDrafts()).toBe(true)
      const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
      fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeVisible()

      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(screen.queryByRole('dialog', { name: 'Sign in to ChatGPT' })).toBeNull()
        expect(hasUnsavedDrafts()).toBe(false)
      }
    } finally {
      view.unmount()
      clearUnsavedDrafts()
    }
  })

  it(`holds a lost disconnect reply before ${boundaryKind} until a qualified status read or discard`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    send
      .mockResolvedValueOnce(Response.json({ state: 'connected' }))
      .mockRejectedValueOnce(new TypeError('network_failed'))
      .mockResolvedValueOnce(signedOut())

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <BoundaryHandoffContext.Provider
          value={
            boundaryKind === 'history_changed'
              ? { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }
              : null
          }
        >
          <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
        </BoundaryHandoffContext.Provider>
      </WriteGateContext.Provider>,
    )
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
      await enterKey('key-1')
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
      await screen.findByText(/Could not confirm sign-in status/)
      expect(hasUnsavedDrafts()).toBe(true)

      // Clearing the key without a qualified read does not drop unconfirmed work.
      fireEvent.change(screen.getByLabelText('Codex runner management key'), {
        target: { value: '' },
      })
      expect(hasUnsavedDrafts()).toBe(true)

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory('70000000-0000-4000-8000-00000000000b')
        } else {
          gate.latch('update_required')
        }
      })

      expect(hasUnsavedDrafts()).toBe(true)
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(hasUnsavedDrafts()).toBe(false)
      }
    } finally {
      view.unmount()
      clearUnsavedDrafts()
    }
  })
}

it('treats a 409 disconnect refusal as unconfirmed across a boundary', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockResolvedValueOnce(new Response('{}', { status: 409 }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey('key-1')
    onChanged.mockClear()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => gate.latch('update_required'))
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('treats a 502 runner failure as unconfirmed across a boundary', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  send
    .mockResolvedValueOnce(Response.json({ state: 'connected' }))
    .mockResolvedValueOnce(new Response('', { status: 502 }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <ChatGPTSignIn onConfirmed={onConfirmed} onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    await enterKey('key-1')
    onChanged.mockClear()
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm sign-in status')
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => gate.observeHistory('70000000-0000-4000-8000-00000000000b'))
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})
