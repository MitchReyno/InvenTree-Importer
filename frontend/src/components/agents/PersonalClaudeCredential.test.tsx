import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { deferred } from '#/test/deferred'
import { PersonalClaudeCredential } from './PersonalClaudeCredential'
import { KEY_PAUSE_MS } from './usePersonalClaudeCredential'
import { BoundaryHandoffContext, WriteGateContext } from '#/context'
import { clearUnsavedDrafts, hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { createDraftHandle } from '#/lifecycle/unsaved-drafts'
import { createWriteGate, type WriteBlock } from '#/lifecycle/write-gate'

const TOKEN = 'sk-ant-oat01-abcdefghijklmnop'

let send: Mock<typeof fetch>
let onChanged: Mock<(configured: boolean | undefined) => void | Promise<boolean | void>>

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  send = vi.fn<typeof fetch>()
  onChanged = vi.fn()
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('fetch', send)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const sent = () => send.mock.calls.map(([, request]) => JSON.parse(String(request?.body)))

const authorizations = () =>
  send.mock.calls.map(([, request]) => new Headers(request?.headers).get('authorization'))

function openDialog() {
  render(<PersonalClaudeCredential onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  return screen.getByRole('dialog', { name: 'Claude subscription token' })
}

/** Types the key and waits past its pause, for the protected status read. */
async function enterKey(value = 'operator') {
  fireEvent.change(screen.getByLabelText('Personal runner management key'), {
    target: { value },
  })
  await act(() => vi.advanceTimersByTimeAsync(KEY_PAUSE_MS))
}

function typeToken(value: string) {
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value } })
}

const save = () => screen.getByRole('button', { name: /Save token|Replace token|Saving…/ })

it('reads the protected status after the key is entered, then saves and closes once the VM confirms', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'two' }))
  openDialog()
  expect(save()).toBeDisabled()
  await enterKey()
  expect(await screen.findByText('No token is saved.')).toBeVisible()
  expect(save()).toBeEnabled()
  typeToken(TOKEN)
  fireEvent.click(save())
  expect(save()).toBeDisabled()
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(sent()).toEqual([{ action: 'status' }, { action: 'save', revision: 'one', token: TOKEN }])
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
})

it('an API key pasted as a token keeps the dialog open and sends nothing', async () => {
  send.mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
  openDialog()
  await enterKey()
  await screen.findByText('A token is saved.')
  typeToken('sk-ant-api03-abcdefghijklmnop')
  fireEvent.click(save())
  expect(screen.getByRole('alert')).toHaveTextContent(
    'That looks like an API key, not a subscription token',
  )
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(sent()).toEqual([{ action: 'status' }])
  expect(onChanged).not.toHaveBeenCalled()
})

it('a wrong management key is refused with the reason, and Save and Remove stay disabled', async () => {
  send.mockResolvedValueOnce(new Response('{}', { status: 403 }))
  openDialog()
  await enterKey('wrong')
  expect(await screen.findByRole('alert')).toHaveTextContent('The management key was refused')
  expect(save()).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Remove token' })).not.toBeInTheDocument()
  expect(sent()).toEqual([{ action: 'status' }])
})

it('a token replaced elsewhere is refused as stale: the dialog stays open, says so and reads again', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockResolvedValueOnce(new Response('{}', { status: 409 }))
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'three' }))
  openDialog()
  await enterKey()
  await screen.findByText('A token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('The token changed since this dialog read it')
  expect(sent().map((body) => body.action)).toEqual(['status', 'save', 'status'])
  expect(save()).toBeEnabled()
  expect(onChanged).not.toHaveBeenCalled()
})

it('Remove closes once the VM confirms no token is stored', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'two' }))
  openDialog()
  await enterKey()
  fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(sent()[1]).toEqual({ action: 'remove', revision: 'one' })
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(false)
})

it('an unanswered save keeps the dialog open, never replays the token, and reads the status again', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockRejectedValueOnce(new TypeError('network_failed'))
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
  openDialog()
  await enterKey()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.getByRole('alert')).toHaveTextContent('didn’t confirm the change')
  expect(screen.getByRole('alert').textContent).not.toContain(TOKEN)
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(undefined)
  expect(sent().map((body) => body.action)).toEqual(['status', 'save', 'status'])
  expect(send.mock.calls[2][1]?.body).not.toContain(TOKEN)
})

it('editing the key ends the read in flight, ignoring its answer, and reads with the new key', async () => {
  let answer: (value: Response) => void = () => undefined

  send
    .mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'two' }))
  openDialog()
  await enterKey('first')
  await enterKey('second')
  await act(async () => answer(Response.json({ configured: true, revision: 'one' })))
  expect(await screen.findByText('No token is saved.')).toBeVisible()
  expect(authorizations()).toEqual(['Bearer first', 'Bearer second'])
})

it('closing drops the key: a reopened dialog starts empty and never sends the old key', async () => {
  send.mockResolvedValue(Response.json({ configured: false, revision: 'one' }))
  openDialog()
  await enterKey('old key')
  await screen.findByText('No token is saved.')
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  expect(screen.getByLabelText('Personal runner management key')).toHaveValue('')
  expect(save()).toBeDisabled()
  await act(() => vi.advanceTimersByTimeAsync(KEY_PAUSE_MS * 2))
  await enterKey('new key')
  expect(authorizations()).toEqual(['Bearer old key', 'Bearer new key'])
})

it('closing during a save ignores its late answer, and the card reads the status again when it lands', async () => {
  let answer: (value: Response) => void = () => undefined

  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  openDialog()
  await enterKey()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(undefined)
  await act(async () => answer(Response.json({ configured: true, revision: 'two' })))
  // The late answer isn't shown, but the change it reports restarts the card's own read.
  expect(onChanged.mock.calls).toEqual([[undefined], [undefined, true]])
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('a request the VM never answers stops waiting and says so', async () => {
  send.mockImplementationOnce(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      }),
  )
  openDialog()
  await enterKey()
  expect(screen.getByText('Checking…')).toBeVisible()
  await act(() => vi.advanceTimersByTimeAsync(15_000))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Couldn’t reach the Claude token service',
  )
})

it('a save whose answer is lost is unconfirmed: the card reads the VM again, and the token is not resent', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockResolvedValueOnce(new Response('{}', { status: 502 }))
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'two' }))
  openDialog()
  await enterKey()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.getByRole('alert')).toHaveTextContent('didn’t confirm the change')
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(undefined)
  expect(await screen.findByText('A token is saved.')).toBeVisible()
  expect(sent().map((body) => body.action)).toEqual(['status', 'save', 'status'])
})

it('a stale save stays reported when the reread fails, with Save still disabled', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockResolvedValueOnce(new Response('{}', { status: 409 }))
    .mockResolvedValueOnce(new Response('{}', { status: 503 }))
  openDialog()
  await enterKey()
  await screen.findByText('A token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await act(() => vi.advanceTimersByTimeAsync(0))
  const alerts = screen.getAllByRole('alert').map((alert) => alert.textContent)
  expect(alerts).toEqual([
    expect.stringContaining('The token changed since this dialog read it'),
    expect.stringContaining('Couldn’t reach the Claude token service'),
  ])
  expect(save()).toBeDisabled()
})

it('a confirmation still settling when the dialog is closed never closes it once reopened', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'two' }))

  let settle: () => void = () => {}

  onChanged.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve
      }),
  )
  openDialog()
  await enterKey()
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(onChanged).toHaveBeenCalledWith(true)
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  await act(async () => settle())
  expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()
})

it('stays open to say the model list may be out of date when it couldn’t be marked', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'two' }))
  onChanged.mockResolvedValue(false)
  openDialog()
  await enterKey()
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  expect(
    await screen.findByText(
      'Token saved. Claude’s model list may be out of date for up to a minute.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
  // The token it sent is cleared, so it can't be sent twice.
  expect(screen.getByLabelText('Subscription token')).toHaveValue('')
})

it('clears the saved token as soon as the VM stores it, even if the key is edited meanwhile', async () => {
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'two' }))
  const recording = new Promise<boolean>(() => {})
  onChanged.mockReturnValue(recording)
  openDialog()
  await enterKey()
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
  fireEvent.change(screen.getByLabelText('Personal runner management key'), {
    target: { value: 'another' },
  })
  expect(screen.getByLabelText('Subscription token')).toHaveValue('')
})

it('keeps a replacement typed while the VM was storing the token', async () => {
  const stored = deferred<Response>()

  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockReturnValueOnce(stored.promise)
  onChanged.mockReturnValue(new Promise<boolean>(() => {}))
  openDialog()
  await enterKey()
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  const replacement = 'sk-ant-oat01-zyxwvutsrqponmlk'
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value: replacement } })
  await act(async () => stored.resolve(Response.json({ configured: true, revision: 'two' })))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
  expect(screen.getByLabelText('Subscription token')).toHaveValue(replacement)
})

it.each<[WriteBlock, RegExp]>([
  ['no_database', /Intake is running without its database, so the token can’t be changed/],
  ['update_required', /This app needs an update before it can change the token/],
])('with writes latched for %s, the dialog says why and sends nothing', async (reason, message) => {
  const gate = createWriteGate(send)
  gate.latch(reason)
  render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  await enterKey()
  const alerts = await screen.findAllByRole('alert')
  expect(alerts.some((alert) => message.test(alert.textContent ?? ''))).toBe(true)
  expect(send).not.toHaveBeenCalled()
})

it('a save the page refuses after the status was read says so once and reads nothing again', async () => {
  const gate = createWriteGate(send)
  send.mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
  render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  await enterKey()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)

  act(() => gate.latch('update_required'))
  fireEvent.click(save())
  await act(() => vi.advanceTimersByTimeAsync(0))
  const refusals = screen
    .getAllByRole('alert')
    .filter((alert) =>
      /needs an update before it can change the token/.test(alert.textContent ?? ''),
    )
  expect(refusals).toHaveLength(1)
  expect(screen.getByText('No token is saved.')).toBeVisible()
  expect(screen.getByLabelText('Subscription token')).toHaveValue(TOKEN)
  expect(sent()).toEqual([{ action: 'status' }])
  expect(onChanged).not.toHaveBeenCalled()
})

it('unmounting on a restore adoption sends nothing and drops late answers from the earlier history', async () => {
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const stored = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockReturnValueOnce(stored.promise)
  const view = render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  await enterKey()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())

  act(() => gate.adoptHistory('70000000-0000-4000-8000-00000000000b'))
  view.unmount()
  await act(async () => stored.resolve(Response.json({ configured: true, revision: 'two' })))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(sent()).toEqual([{ action: 'status' }, { action: 'save', revision: 'one', token: TOKEN }])
  expect(onChanged).not.toHaveBeenCalled()
})

it('registers unsaved token input and saving state synchronously and offers boundary discard in the modal', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const stored = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockReturnValueOnce(stored.promise)
  const onLoad = vi.fn()
  const onRetry = vi.fn()

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad, onRetry }}>
        <PersonalClaudeCredential onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    expect(hasUnsavedDrafts()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('No token is saved.')

    typeToken(TOKEN)
    expect(hasUnsavedDrafts()).toBe(true)

    typeToken('')
    expect(hasUnsavedDrafts()).toBe(false)

    typeToken(TOKEN)
    fireEvent.click(save())
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => gate.observeHistory('70000000-0000-4000-8000-00000000000b'))
    const discard = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    expect(discard).toBeEnabled()
    fireEvent.click(discard)
    expect(onLoad).toHaveBeenCalledOnce()
  } finally {
    stored.resolve(Response.json({ configured: true, revision: 'two' }))
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('keeps unsaved-drafts clear when a late fenced save rejects after discard and unmount', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const stored = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockReturnValueOnce(stored.promise)

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    fireEvent.click(save())
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => {
      clearUnsavedDrafts()
      gate.adoptHistory('70000000-0000-4000-8000-00000000000b')
    })
    view.unmount()
    expect(hasUnsavedDrafts()).toBe(false)

    await act(async () => stored.reject(new TypeError('network_failed')))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(hasUnsavedDrafts()).toBe(false)
    expect(onChanged).not.toHaveBeenCalled()
  } finally {
    clearUnsavedDrafts()
  }
})

it('disables modal Close, Escape and backdrop during a boundary with a token or unconfirmed remove', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const removed = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockReturnValueOnce(removed.promise)
  const onLoad = vi.fn()
  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad, onRetry: vi.fn() }}>
        <PersonalClaudeCredential onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))

    // Restore arrives after remove was dispatched: fence throws HistoryChanged(200), not pre-dispatch refusal.
    act(() => {
      gate.observeHistory('70000000-0000-4000-8000-00000000000b')
      removed.resolve(Response.json({ configured: false, revision: 'two' }))
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(await screen.findByText(/agent VM didn’t confirm the change/)).toBeVisible()
    expect(screen.queryByText(/Nothing was sent/)).toBeNull()
    expect(hasUnsavedDrafts()).toBe(true)

    const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Discard unsaved input and load the restored data' }),
    ).toBeEnabled()
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('createDraftHandle ignores writes after retire', () => {
  clearUnsavedDrafts()
  const handle = createDraftHandle('retired-handle-test')
  handle.set(true)
  expect(hasUnsavedDrafts()).toBe(true)
  handle.retire()
  expect(hasUnsavedDrafts()).toBe(false)
  handle.set(true)
  expect(hasUnsavedDrafts()).toBe(false)
})

it('retains token drafts under React StrictMode and clears after discard + late rejection', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const stored = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))
    .mockReturnValueOnce(stored.promise)

  const view = render(
    <StrictMode>
      <WriteGateContext.Provider value={gate}>
        <PersonalClaudeCredential onChanged={onChanged} />
      </WriteGateContext.Provider>
    </StrictMode>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    expect(hasUnsavedDrafts()).toBe(true)

    fireEvent.click(save())
    act(() => {
      clearUnsavedDrafts()
      gate.adoptHistory('70000000-0000-4000-8000-00000000000b')
    })
    view.unmount()
    expect(hasUnsavedDrafts()).toBe(false)

    await act(async () => stored.reject(new TypeError('network_failed')))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    clearUnsavedDrafts()
  }
})

it('keeps lock when a dispatched remove hits a network drop across boundary and survives management-key edits', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const removed = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockReturnValueOnce(removed.promise)

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }}>
        <PersonalClaudeCredential onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))

    act(() => {
      gate.observeHistory('70000000-0000-4000-8000-00000000000b')
      removed.reject(new TypeError('network_failed'))
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(await screen.findByText(/agent VM didn’t confirm the change/)).toBeVisible()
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

it('holds lock across boundary when management key was edited while remove was already in flight', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const removed = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockReturnValueOnce(removed.promise)
    .mockResolvedValue(Response.json({ configured: true, revision: 'one' }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={{ state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }}>
        <PersonalClaudeCredential onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    expect(send).toHaveBeenCalledTimes(2)

    // Editing the key before the boundary cannot drop the active in-flight op's tracking.
    await enterKey('rotated-before-boundary')
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => {
      gate.observeHistory('70000000-0000-4000-8000-00000000000b')
      removed.reject(new TypeError('network_failed'))
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(
      screen.getByText(/An earlier token change didn’t confirm before the restore/),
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

it('guards modal dismissal across update_required with a dirty token until explicitly discarded', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  send.mockResolvedValueOnce(Response.json({ configured: false, revision: 'one' }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)

    act(() => gate.latch('update_required'))
    const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()
    expect(screen.getByLabelText('Subscription token')).toHaveValue(TOKEN)

    fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
    expect(screen.queryByRole('dialog', { name: 'Claude subscription token' })).toBeNull()
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('retains unconfirmed dismissal lock across update_required when rekeyed after late settlement', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const removed = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockReturnValueOnce(removed.promise)
    .mockResolvedValue(Response.json({ configured: true, revision: 'one' }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    expect(send).toHaveBeenCalledTimes(2)

    act(() => gate.latch('update_required'))
    await act(async () => {
      removed.resolve(Response.json({ configured: false, revision: 'two' }))
    })
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

    await enterKey('rotated-after-update-required')
    expect(hasUnsavedDrafts()).toBe(true)
    const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
    expect(screen.queryByRole('dialog', { name: 'Claude subscription token' })).toBeNull()
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    removed.resolve(Response.json({ configured: false, revision: 'two' }))
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('preserves unconfirmed lock across seeded sequences of rekey, boundary latch, and late settlement', async () => {
  const seeds = [0x1a2b3c4d, 0x2468ace1, 0x51a7c93d]
  for (const seed of seeds) {
    let rng = seed

    const nextInt = (max: number) => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
      return (rng >>> 16) % max
    }

    const sequence: string[] = []
    clearUnsavedDrafts()
    send.mockReset()
    onChanged.mockReset()

    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    const inflight: Array<ReturnType<typeof deferred<Response>>> = []
    let statusCalls = 0
    send.mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { action: string }
      if (body.action === 'status') {
        statusCalls += 1
        return Response.json({ configured: true, revision: `rev-${statusCalls}` })
      }
      const pending = deferred<Response>()
      inflight.push(pending)
      return pending.promise
    })

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <PersonalClaudeCredential onChanged={onChanged} />
      </WriteGateContext.Provider>,
    )
    let dispatchedUnderBlock = false
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
      await enterKey('seed-key-0')

      for (let step = 0; step < 18; step++) {
        const blockNow = gate.blocked()
        const isBlocked = blockNow === 'history_changed' || blockNow === 'update_required'
        const choices: string[] = ['editKey', 'remove']
        if (blockNow === null) {
          choices.push('latch_update', 'mark_boundary')
        } else if (blockNow === 'update_required') {
          choices.push('mark_boundary')
        }
        if (inflight.length > 0) {
          choices.push('resolve_late', 'reject_late')
        }
        const action = choices[nextInt(choices.length)]
        sequence.push(`${action}@${blockNow ?? 'clear'}`)

        if (action === 'editKey') {
          await enterKey(`seed-key-${step + 1}`)
        } else if (action === 'remove') {
          const button = screen.queryByRole('button', { name: 'Remove token' })
          if (button && !button.hasAttribute('disabled')) {
            const before = inflight.length
            fireEvent.click(button)
            if (inflight.length > before && isBlocked) {
              dispatchedUnderBlock = true
            }
          }
        } else if (action === 'latch_update') {
          act(() => gate.latch('update_required'))
          if (inflight.length > 0) {
            dispatchedUnderBlock = true
          }
        } else if (action === 'mark_boundary') {
          act(() => gate.markBoundary())
          if (inflight.length > 0) {
            dispatchedUnderBlock = true
          }
        } else if (action === 'resolve_late') {
          const item = inflight.shift()!
          await act(async () => {
            item.resolve(Response.json({ configured: false, revision: `late-${step}` }))
          })
        } else if (action === 'reject_late') {
          const item = inflight.shift()!
          await act(async () => {
            item.reject(new TypeError('network_failed'))
          })
        }

        const afterBlock = gate.blocked()
        const blockedAfter = afterBlock === 'history_changed' || afterBlock === 'update_required'
        if (blockedAfter && dispatchedUnderBlock) {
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
      }
    } finally {
      for (const pending of inflight) {
        pending.resolve(Response.json({ configured: false, revision: 'cleanup' }))
      }
      view.unmount()
      clearUnsavedDrafts()
    }
  }
})

for (const boundaryKind of ['history_changed', 'update_required'] as const) {
  it(`holds a remove failure after clearing the key before ${boundaryKind}`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory('70000000-0000-4000-8000-00000000000a')
    const removed = deferred<Response>()
    send
      .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
      .mockReturnValueOnce(removed.promise)

    const view = render(
      <WriteGateContext.Provider value={gate}>
        <BoundaryHandoffContext.Provider
          value={
            boundaryKind === 'history_changed'
              ? { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }
              : null
          }
        >
          <PersonalClaudeCredential onChanged={onChanged} />
        </BoundaryHandoffContext.Provider>
      </WriteGateContext.Provider>,
    )
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
      await enterKey('key-1')
      await screen.findByText('A token is saved.')
      fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))

      // Clear the key while remove is in flight, then lose the reply before any boundary.
      fireEvent.change(screen.getByLabelText('Personal runner management key'), {
        target: { value: '' },
      })
      await act(async () => {
        removed.reject(new TypeError('network_failed'))
      })

      expect(hasUnsavedDrafts()).toBe(true)
      expect(
        screen.getByText(/An earlier token change wasn’t confirmed; enter the management key/),
      ).toBeVisible()

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory('70000000-0000-4000-8000-00000000000b')
        } else {
          gate.latch('update_required')
        }
      })

      expect(hasUnsavedDrafts()).toBe(true)
      const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
      fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()

      if (boundaryKind === 'update_required') {
        fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
        expect(screen.queryByRole('dialog', { name: 'Claude subscription token' })).toBeNull()
        expect(hasUnsavedDrafts()).toBe(false)
      }
    } finally {
      removed.resolve(Response.json({ configured: false, revision: 'two' }))
      view.unmount()
      clearUnsavedDrafts()
    }
  })
}

it('holds an unanswered remove when follow-up status also fails, then clears once status succeeds', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockRejectedValueOnce(new TypeError('remove_dropped'))
    .mockRejectedValueOnce(new TypeError('status_dropped'))
    .mockResolvedValueOnce(Response.json({ configured: false, revision: 'two' }))

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey('key-1')
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    await screen.findByText(/agent VM didn’t confirm the change/)
    expect(hasUnsavedDrafts()).toBe(true)

    // Rekeying starts a qualified status read that succeeds and clears the unconfirmed hold.
    await enterKey('key-2')
    await screen.findByText('No token is saved.')
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('keeps unconfirmed remove held when a concurrent readStatus started before remove failed', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const removeOp = deferred<Response>()
  const rekeyStatus = deferred<Response>()
  send
    .mockResolvedValueOnce(Response.json({ configured: true, revision: 'one' }))
    .mockReturnValueOnce(removeOp.promise)
    .mockReturnValueOnce(rekeyStatus.promise)

  const view = render(
    <WriteGateContext.Provider value={gate}>
      <PersonalClaudeCredential onChanged={onChanged} />
    </WriteGateContext.Provider>,
  )
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
    await enterKey('key-1')
    await screen.findByText('A token is saved.')

    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))

    await enterKey('key-2')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3))

    await act(async () => {
      removeOp.reject(new TypeError('network_failed'))
    })
    expect(hasUnsavedDrafts()).toBe(true)

    await act(async () => {
      rekeyStatus.resolve(Response.json({ configured: true, revision: 'one' }))
    })
    await screen.findByText('A token is saved.')
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => {
      gate.latch('update_required')
    })
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  } finally {
    removeOp.resolve(Response.json({ configured: false, revision: 'two' }))
    rekeyStatus.resolve(Response.json({ configured: true, revision: 'one' }))
    view.unmount()
    clearUnsavedDrafts()
  }
})
