import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { HISTORY_HEADER } from '@invimport/contracts'
import { executedTuples, fullCorpus, seedsFrom } from '@invimport/test-kit'
import { deferred } from '#/test/deferred'
import {
  apiError,
  claudeChanged,
  claudeRead,
  credentialClient,
  revision,
  sentCalls,
} from '#/test/credential-api'
import { PersonalClaudeCredential } from './PersonalClaudeCredential'
import { BoundaryHandoffContext, WriteGateContext } from '#/context'
import { clearUnsavedDrafts, hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { createDraftHandle } from '#/lifecycle/unsaved-drafts'
import { createWriteGate, type WriteBlock, type WriteGate } from '#/lifecycle/write-gate'

const TOKEN = 'sk-ant-oat01-abcdefghijklmnop'
const CREDENTIAL_PATH = '/api/v1/agents/credentials/claude'
const HISTORY_A = '70000000-0000-4000-8000-00000000000a'
const HISTORY_B = '70000000-0000-4000-8000-00000000000b'

let send: Mock<typeof fetch>
let onChanged: Mock<(configured: boolean | undefined) => void | Promise<boolean | void>>

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  send = vi.fn<typeof fetch>()
  onChanged = vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
})

/** A reply naming the database history, as the intake API marks every response once it has one. */
function named(response: Response, history = HISTORY_A) {
  response.headers.set(HISTORY_HEADER, history)
  return response
}

/** What a request whose deadline passed rejects with, as `AbortSignal.timeout` aborts `fetch`. */
function timedOut() {
  return new DOMException('signal timed out', 'TimeoutError')
}

const calls = () => sentCalls(send)

const READ = { method: 'GET', path: CREDENTIAL_PATH, body: undefined }

const changes = () => calls().filter((call) => call.method === 'POST')

function openDialog(client = credentialClient(send)) {
  render(<PersonalClaudeCredential client={client} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
  return screen.getByRole('dialog', { name: 'Claude subscription token' })
}

/** The dialog behind a write gate over `send`, its client bound to the gate's current mount. */
function renderGated(
  gate: WriteGate,
  handoff: Parameters<typeof BoundaryHandoffContext.Provider>[0]['value'] = null,
) {
  return render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={handoff}>
        <PersonalClaudeCredential client={credentialClient(gate.bound())} onChanged={onChanged} />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )
}

function reopen() {
  fireEvent.click(screen.getByRole('button', { name: 'Subscription token…' }))
}

function typeToken(value: string) {
  fireEvent.change(screen.getByLabelText('Subscription token'), { target: { value } })
}

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0))
}

const save = () => screen.getByRole('button', { name: /Save token|Replace token|Saving…/ })

it('has no management-key field and sends no Authorization header', async () => {
  send.mockResolvedValueOnce(claudeRead(false, 1)).mockResolvedValueOnce(claudeChanged('saved', 2))
  const dialog = openDialog()
  expect(dialog).not.toHaveTextContent(/management key/i)
  expect(screen.queryByRole('textbox', { name: /management key/i })).toBeNull()
  expect(screen.queryByLabelText(/management key/i)).toBeNull()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await settle()
  expect(send).toHaveBeenCalledTimes(2)
  for (const [, init] of send.mock.calls) {
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
  }
})

it('keeps Save and Remove disabled until the credential read, a GET with no body, lands', async () => {
  const read = deferred<Response>()
  send.mockReturnValueOnce(read.promise)
  openDialog()
  await settle()
  expect(screen.getByText('Checking…')).toBeVisible()
  expect(save()).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Remove token' })).toBeNull()
  expect(calls()).toEqual([READ])

  await act(async () => read.resolve(claudeRead(true, 1)))
  expect(await screen.findByText('A token is saved.')).toBeVisible()
  expect(save()).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Remove token' })).toBeEnabled()
})

it('saves the token at the read revision, closes once acknowledged and reports a saved token', async () => {
  send.mockResolvedValueOnce(claudeRead(false, 1)).mockResolvedValueOnce(claudeChanged('saved', 2))
  openDialog()
  expect(await screen.findByText('No token is saved.')).toBeVisible()
  typeToken(TOKEN)
  fireEvent.click(save())
  expect(save()).toBeDisabled()
  await settle()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(calls()).toEqual([
    READ,
    {
      method: 'POST',
      path: CREDENTIAL_PATH,
      body: {
        idempotency_key: expect.any(String),
        action: 'save',
        revision: revision(1),
        token: TOKEN,
      },
    },
  ])
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
})

it('Remove names the read revision, sends no token, and closes once no token is stored', async () => {
  send.mockResolvedValueOnce(claudeRead(true, 1)).mockResolvedValueOnce(claudeChanged('removed', 2))
  openDialog()
  fireEvent.click(await screen.findByRole('button', { name: 'Remove token' }))
  await settle()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(changes()).toEqual([
    {
      method: 'POST',
      path: CREDENTIAL_PATH,
      body: { idempotency_key: expect.any(String), action: 'remove', revision: revision(1) },
    },
  ])
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(false)
})

it('an API key pasted as a token keeps the dialog open and sends nothing', async () => {
  send.mockResolvedValueOnce(claudeRead(true, 1))
  openDialog()
  await screen.findByText('A token is saved.')
  typeToken('sk-ant-api03-abcdefghijklmnop')
  fireEvent.click(save())
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'That looks like an API key, not a subscription token',
  )
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(calls()).toEqual([READ])
  expect(onChanged).not.toHaveBeenCalled()
})

it('a token replaced elsewhere is refused as stale: the dialog stays open, says so and reads again', async () => {
  send
    .mockResolvedValueOnce(claudeRead(true, 1))
    .mockResolvedValueOnce(apiError('credential_revision_conflict', 409))
    .mockResolvedValueOnce(claudeRead(true, 3))
    .mockResolvedValueOnce(claudeChanged('saved', 4))
  openDialog()
  await screen.findByText('A token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await settle()
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('The token changed since this dialog read it')
  expect(calls().map((call) => call.method)).toEqual(['GET', 'POST', 'GET'])
  expect(save()).toBeEnabled()
  expect(onChanged).not.toHaveBeenCalled()

  // The next save names the revision the dialog read again.
  fireEvent.click(save())
  await settle()
  expect(changes()[1].body).toMatchObject({ action: 'save', revision: revision(3) })
})

it.each([
  ['credential_vm_unreachable', 503, 'Couldn’t reach the agent VM'],
  ['credential_guest_outdated', 503, 'image is too old to change sign-ins'],
  ['credential_busy', 409, 'busy with another sign-in change'],
  ['access_denied', 403, 'Intake refused the request'],
])(
  'a save refused with %s keeps the dialog open with the reason and reports no change',
  async (code, status, reason) => {
    send
      .mockResolvedValueOnce(claudeRead(false, 1))
      .mockResolvedValueOnce(apiError(code, status))
      .mockResolvedValueOnce(claudeRead(false, 1))
    openDialog()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    fireEvent.click(save())
    await settle()
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(reason)
    expect(screen.queryByText(/didn’t confirm|wasn’t confirmed/)).toBeNull()
    expect(onChanged).not.toHaveBeenCalled()
    expect(await screen.findByText('No token is saved.')).toBeVisible()
  },
)

it.each<[string, () => Promise<Response>]>([
  ['credential_outcome_unknown', async () => apiError('credential_outcome_unknown', 503)],
  // The guest answers it for any failure, including one after the token was stored.
  ['credential_unavailable', async () => apiError('credential_unavailable', 503)],
  [
    'a network failure',
    async () => {
      throw new TypeError('network_failed')
    },
  ],
  [
    'a timeout',
    async () => {
      throw timedOut()
    },
  ],
  ['a proxy error without an API body', async () => new Response('{}', { status: 502 })],
])(
  'a save answered with %s is unconfirmed: the card reads the VM again and the token is not resent',
  async (_case, answer) => {
    send
      .mockResolvedValueOnce(claudeRead(false, 1))
      .mockImplementationOnce(answer)
      .mockResolvedValueOnce(claudeRead(true, 2))
    openDialog()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    fireEvent.click(save())
    await settle()
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('may or may not have applied')
    expect(screen.getByRole('alert').textContent).not.toContain(TOKEN)
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(await screen.findByText('A token is saved.')).toBeVisible()
    expect(calls().map((call) => call.method)).toEqual(['GET', 'POST', 'GET'])
    expect(changes()).toHaveLength(1)
  },
)

it('each Save click sends a new idempotency key', async () => {
  send
    .mockResolvedValueOnce(claudeRead(false, 1))
    .mockRejectedValueOnce(new TypeError('network_failed'))
    .mockResolvedValueOnce(claudeRead(false, 1))
    .mockResolvedValueOnce(claudeChanged('saved', 2))
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await settle()
  await screen.findByText('No token is saved.')
  fireEvent.click(save())
  await settle()
  const keys = changes().map((call) => call.body?.idempotency_key)
  expect(keys).toHaveLength(2)
  expect(keys[0]).toEqual(expect.any(String))
  expect(keys[1]).toEqual(expect.any(String))
  expect(keys[0]).not.toBe(keys[1])
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('a failed read shows the reason and Check again, which reads again', async () => {
  send
    .mockResolvedValueOnce(apiError('credential_vm_unreachable', 503))
    .mockResolvedValueOnce(claudeRead(true, 1))
  openDialog()
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t reach the agent VM')
  expect(save()).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
  expect(await screen.findByText('A token is saved.')).toBeVisible()
  expect(save()).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
  expect(calls()).toEqual([READ, READ])
})

it('a read the VM never answers stops waiting and says so', async () => {
  send.mockRejectedValueOnce(timedOut())
  openDialog()
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Couldn’t reach the Claude token service',
  )
  expect(screen.getByRole('button', { name: 'Check again' })).toBeVisible()
})

it('closing during a read ignores its answer, and the reopened dialog shows its own read', async () => {
  const first = deferred<Response>()
  send.mockReturnValueOnce(first.promise).mockResolvedValueOnce(claudeRead(false, 2))
  openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  reopen()
  expect(await screen.findByText('No token is saved.')).toBeVisible()
  await act(async () => first.resolve(claudeRead(true, 1)))
  expect(screen.getByText('No token is saved.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Remove token' })).toBeNull()
  expect(calls()).toEqual([READ, READ])
})

it('reopening reads afresh: the token is empty and Save waits for the new read', async () => {
  const second = deferred<Response>()
  send.mockResolvedValueOnce(claudeRead(false, 1)).mockReturnValueOnce(second.promise)
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  reopen()
  expect(screen.getByLabelText('Subscription token')).toHaveValue('')
  expect(save()).toBeDisabled()
  await act(async () => second.resolve(claudeRead(true, 2)))
  expect(await screen.findByText('A token is saved.')).toBeVisible()
  expect(calls()).toEqual([READ, READ])
})

it('closing during a save ignores its late answer, and the card reads the status again when it lands', async () => {
  const stored = deferred<Response>()
  send.mockImplementation(async (_input, init) => {
    if ((init?.method ?? 'GET') === 'GET') {
      return claudeRead(false, 1)
    }
    return stored.promise
  })
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await settle()
  expect(changes()).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(undefined)
  reopen()
  expect(await screen.findByText('No token is saved.')).toBeVisible()
  await act(async () => stored.resolve(claudeChanged('saved', 2)))
  await settle()
  // The late answer isn't shown, but the change it reports restarts the card's own read.
  expect(onChanged.mock.calls).toEqual([[undefined], [undefined, true]])
  expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()
  expect(screen.getByText('No token is saved.')).toBeVisible()
  expect(calls().map((call) => call.method)).toEqual(['GET', 'POST', 'GET'])
})

it('a stale save stays reported when the reread fails, with Save still disabled', async () => {
  send
    .mockResolvedValueOnce(claudeRead(true, 1))
    .mockResolvedValueOnce(apiError('credential_revision_conflict', 409))
    .mockRejectedValueOnce(new TypeError('network_failed'))
  openDialog()
  await screen.findByText('A token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await settle()
  const alerts = screen.getAllByRole('alert').map((alert) => alert.textContent)
  expect(alerts).toEqual([
    expect.stringContaining('The token changed since this dialog read it'),
    expect.stringContaining('Couldn’t reach the Claude token service'),
  ])
  expect(save()).toBeDisabled()
})

it('a confirmation still settling when the dialog is closed never closes it once reopened', async () => {
  send
    .mockResolvedValueOnce(claudeRead(false, 1))
    .mockResolvedValueOnce(claudeChanged('saved', 2))
    .mockResolvedValueOnce(claudeRead(true, 2))

  let finish: () => void = () => {}

  onChanged.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  await settle()
  expect(onChanged).toHaveBeenCalledWith(true)
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  reopen()
  await act(async () => finish())
  expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()
})

it('stays open to say the model list may be out of date when it couldn’t be marked', async () => {
  send.mockResolvedValueOnce(claudeRead(false, 1)).mockResolvedValueOnce(claudeChanged('saved', 2))
  onChanged.mockResolvedValue(false)
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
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

it('clears the saved token as soon as the VM stores it, before its effects are recorded', async () => {
  send.mockResolvedValueOnce(claudeRead(false, 1)).mockResolvedValueOnce(claudeChanged('saved', 2))
  onChanged.mockReturnValue(new Promise<boolean>(() => {}))
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  await settle()
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
  expect(screen.getByLabelText('Subscription token')).toHaveValue('')
})

it('keeps a replacement typed while the VM was storing the token', async () => {
  const stored = deferred<Response>()
  send.mockResolvedValueOnce(claudeRead(false, 1)).mockReturnValueOnce(stored.promise)
  onChanged.mockReturnValue(new Promise<boolean>(() => {}))
  openDialog()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }))
  const replacement = 'sk-ant-oat01-zyxwvutsrqponmlk'
  typeToken(replacement)
  await act(async () => stored.resolve(claudeChanged('saved', 2)))
  await settle()
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true)
  expect(screen.getByLabelText('Subscription token')).toHaveValue(replacement)
})

it.each<[WriteBlock, RegExp]>([
  ['no_database', /Intake is running without its database, so the token can’t be changed/],
  ['update_required', /This app needs an update before it can change the token/],
])(
  'with writes latched for %s, the read still lands but a save says why and sends nothing',
  async (reason, message) => {
    const gate = createWriteGate(send)
    gate.latch(reason)
    send.mockResolvedValueOnce(claudeRead(false, 1))
    renderGated(gate)
    reopen()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    fireEvent.click(save())
    await settle()
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.some((alert) => message.test(alert.textContent ?? ''))).toBe(true)
    expect(calls()).toEqual([READ])
    expect(onChanged).not.toHaveBeenCalled()
  },
)

it('a save the page refuses after the status was read says so once and reads nothing again', async () => {
  const gate = createWriteGate(send)
  send.mockResolvedValueOnce(claudeRead(false, 1))
  renderGated(gate)
  reopen()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)

  act(() => gate.latch('update_required'))
  fireEvent.click(save())
  await settle()
  const refusals = screen
    .getAllByRole('alert')
    .filter((alert) =>
      /needs an update before it can change the token/.test(alert.textContent ?? ''),
    )
  expect(refusals).toHaveLength(1)
  expect(screen.getByText('No token is saved.')).toBeVisible()
  expect(screen.getByLabelText('Subscription token')).toHaveValue(TOKEN)
  expect(calls()).toEqual([READ])
  expect(onChanged).not.toHaveBeenCalled()
})

it('unmounting on a restore adoption sends nothing more and drops late answers from the earlier history', async () => {
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  const stored = deferred<Response>()
  send.mockResolvedValueOnce(named(claudeRead(false, 1))).mockReturnValueOnce(stored.promise)
  const view = renderGated(gate)
  reopen()
  await screen.findByText('No token is saved.')
  typeToken(TOKEN)
  fireEvent.click(save())
  await settle()

  act(() => gate.adoptHistory(HISTORY_B))
  view.unmount()
  await act(async () => stored.resolve(named(claudeChanged('saved', 2))))
  await settle()
  expect(calls()).toEqual([
    READ,
    {
      method: 'POST',
      path: CREDENTIAL_PATH,
      body: {
        idempotency_key: expect.any(String),
        action: 'save',
        revision: revision(1),
        token: TOKEN,
      },
    },
  ])
  expect(onChanged).not.toHaveBeenCalled()
})

it('registers unsaved token input and saving state synchronously and offers boundary discard in the modal', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  const stored = deferred<Response>()
  send.mockResolvedValueOnce(named(claudeRead(false, 1))).mockReturnValueOnce(stored.promise)
  const onLoad = vi.fn()
  const onRetry = vi.fn()

  const view = renderGated(gate, { state: 'read', onLoad, onRetry })
  try {
    expect(hasUnsavedDrafts()).toBe(false)
    reopen()
    await screen.findByText('No token is saved.')

    typeToken(TOKEN)
    expect(hasUnsavedDrafts()).toBe(true)

    typeToken('')
    expect(hasUnsavedDrafts()).toBe(false)

    typeToken(TOKEN)
    fireEvent.click(save())
    expect(hasUnsavedDrafts()).toBe(true)

    act(() => gate.observeHistory(HISTORY_B))
    const discard = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    expect(discard).toBeEnabled()
    fireEvent.click(discard)
    expect(onLoad).toHaveBeenCalledOnce()
  } finally {
    stored.resolve(named(claudeChanged('saved', 2)))
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('keeps unsaved-drafts clear when a late fenced save rejects after discard and unmount', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  const stored = deferred<Response>()
  send.mockResolvedValueOnce(named(claudeRead(false, 1))).mockReturnValueOnce(stored.promise)

  const view = renderGated(gate)
  try {
    reopen()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    fireEvent.click(save())
    expect(hasUnsavedDrafts()).toBe(true)
    await settle()
    expect(changes()).toHaveLength(1)

    act(() => {
      clearUnsavedDrafts()
      gate.adoptHistory(HISTORY_B)
    })
    view.unmount()
    expect(hasUnsavedDrafts()).toBe(false)

    await act(async () => stored.reject(new TypeError('network_failed')))
    await settle()
    expect(hasUnsavedDrafts()).toBe(false)
    expect(onChanged).not.toHaveBeenCalled()
  } finally {
    clearUnsavedDrafts()
  }
})

it('disables modal Close, Escape and backdrop during a boundary with an unconfirmed remove', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  const removed = deferred<Response>()
  send.mockResolvedValueOnce(named(claudeRead(true, 1))).mockReturnValueOnce(removed.promise)
  const onLoad = vi.fn()
  const view = renderGated(gate, { state: 'read', onLoad, onRetry: vi.fn() })
  try {
    reopen()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    await settle()

    // The restore arrives after the remove was sent, so its outcome is unknown, not refused.
    act(() => {
      gate.observeHistory(HISTORY_B)
      removed.resolve(named(claudeChanged('removed', 2)))
    })
    await settle()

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
  gate.observeHistory(HISTORY_A)
  const stored = deferred<Response>()
  send.mockImplementation(async (_input, init) => {
    if ((init?.method ?? 'GET') === 'GET') {
      return named(claudeRead(false, 1))
    }
    return stored.promise
  })

  const view = render(
    <StrictMode>
      <WriteGateContext.Provider value={gate}>
        <PersonalClaudeCredential client={credentialClient(gate.bound())} onChanged={onChanged} />
      </WriteGateContext.Provider>
    </StrictMode>,
  )
  try {
    reopen()
    await screen.findByText('No token is saved.')
    typeToken(TOKEN)
    expect(hasUnsavedDrafts()).toBe(true)

    fireEvent.click(save())
    await settle()
    expect(changes()).toHaveLength(1)
    act(() => {
      clearUnsavedDrafts()
      gate.adoptHistory(HISTORY_B)
    })
    view.unmount()
    expect(hasUnsavedDrafts()).toBe(false)

    await act(async () => stored.reject(new TypeError('network_failed')))
    await settle()
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    clearUnsavedDrafts()
  }
})

it('keeps the lock when a sent remove is lost across a boundary, and Check again does not lift it', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  const removed = deferred<Response>()
  send.mockResolvedValueOnce(named(claudeRead(true, 1))).mockReturnValueOnce(removed.promise)

  const view = renderGated(gate, { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() })
  try {
    reopen()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    await settle()

    act(() => {
      gate.observeHistory(HISTORY_B)
      removed.reject(new TypeError('network_failed'))
    })
    await settle()

    expect(await screen.findByText(/agent VM didn’t confirm the change/)).toBeVisible()
    expect(screen.queryByText(/Nothing was sent/)).toBeNull()
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

    // Until the restored data loads, a read is refused before sending and the lock holds.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    expect(calls().map((call) => call.method)).toEqual(['GET', 'POST'])
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('guards modal dismissal across update_required with a dirty token until explicitly discarded', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  send.mockResolvedValueOnce(named(claudeRead(false, 1)))

  const view = renderGated(gate)
  try {
    reopen()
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

it('retains the unconfirmed lock across update_required after late settlement and a fresh read', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  const removed = deferred<Response>()
  send
    .mockResolvedValueOnce(named(claudeRead(true, 1)))
    .mockReturnValueOnce(removed.promise)
    .mockImplementation(async () => named(claudeRead(true, 1)))

  const view = renderGated(gate)
  try {
    reopen()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    await settle()
    expect(send).toHaveBeenCalledTimes(2)

    act(() => gate.latch('update_required'))
    await act(async () => {
      removed.resolve(named(claudeChanged('removed', 2)))
    })
    await settle()
    expect(hasUnsavedDrafts()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()

    // Reads still go out under update_required, but one landing does not confirm the remove.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('A token is saved.')).toBeVisible()
    expect(hasUnsavedDrafts()).toBe(true)
    const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Claude subscription token' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Discard and close' }))
    expect(screen.queryByRole('dialog', { name: 'Claude subscription token' })).toBeNull()
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    removed.resolve(named(claudeChanged('removed', 2)))
    view.unmount()
    clearUnsavedDrafts()
  }
})

it('preserves the unconfirmed lock across seeded sequences of close/reopen, check again, boundary latch and late settlement', async () => {
  const seeds = seedsFrom(
    'frontend/personal-claude-credential',
    [0x1a2b3c4d, 0x2468ace1, 0x51a7c93d, 0x0badf00d, 0x7e57c0de, 0x13579bdf],
  )
  const executed = executedTuples('frontend/personal-claude-credential', 'default')
  // Steps where the lock invariant applied, so the seeds can't pass without testing it.
  let lockChecks = 0
  try {
    for (const seed of seeds) {
      executed.add(seed, 24)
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
      gate.observeHistory(HISTORY_A)
      // Each change still unanswered, with the dialog instance that sent it.
      const inflight: Array<{ dialog: number; reply: ReturnType<typeof deferred<Response>> }> = []
      let dialog = 0
      let reads = 0
      send.mockImplementation(async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          reads += 1
          return named(claudeRead(true, reads))
        }
        const reply = deferred<Response>()
        inflight.push({ dialog, reply })
        return reply.promise
      })

      const view = renderGated(gate)
      // The open dialog sent a change whose outcome a boundary left unknown.
      let dispatchedUnderBlock = false
      try {
        reopen()
        await settle()

        for (let step = 0; step < 24; step++) {
          const blockNow = gate.blocked()
          const mineInFlight = inflight.some((item) => item.dialog === dialog)
          const choices: string[] = ['close_reopen', 'check_again', 'remove']
          const blockEvents: string[] = []
          if (blockNow === null) {
            blockEvents.push('latch_update', 'mark_boundary')
          } else if (blockNow === 'update_required') {
            blockEvents.push('mark_boundary')
          }
          // Latches never lift, so most arrive while this dialog has a change in flight.
          if (mineInFlight || nextInt(8) === 0) {
            choices.push(...blockEvents)
          }
          if (inflight.length > 0) {
            choices.push('resolve_late', 'reject_late')
          }
          const action = choices[nextInt(choices.length)]
          sequence.push(`${action}@${blockNow ?? 'clear'}`)

          if (action === 'close_reopen') {
            // A confirmed remove closes the dialog by itself; then this only reopens it.
            const close = screen.queryByRole('button', { name: 'Close' })
            if (!close || !close.hasAttribute('disabled')) {
              if (close) {
                fireEvent.click(close)
              }
              dialog += 1
              dispatchedUnderBlock = false
              reopen()
            }
            await settle()
          } else if (action === 'check_again') {
            const button = screen.queryByRole('button', { name: 'Check again' })
            if (button) {
              fireEvent.click(button)
            }
            await settle()
          } else if (action === 'remove') {
            const button = screen.queryByRole('button', { name: 'Remove token' })
            if (button && !button.hasAttribute('disabled')) {
              fireEvent.click(button)
            }
            await settle()
          } else if (action === 'latch_update') {
            act(() => gate.latch('update_required'))
            if (mineInFlight) {
              dispatchedUnderBlock = true
            }
          } else if (action === 'mark_boundary') {
            act(() => gate.markBoundary())
            if (mineInFlight) {
              dispatchedUnderBlock = true
            }
          } else if (action === 'resolve_late') {
            const item = inflight.shift()!
            await act(async () => {
              item.reply.resolve(named(claudeChanged('removed', 100 + step)))
            })
            await settle()
          } else if (action === 'reject_late') {
            const item = inflight.shift()!
            await act(async () => {
              item.reply.reject(new TypeError('network_failed'))
            })
            await settle()
          }

          const afterBlock = gate.blocked()
          const blockedAfter = afterBlock === 'history_changed' || afterBlock === 'update_required'
          if (blockedAfter && dispatchedUnderBlock) {
            lockChecks += 1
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
        for (const item of inflight) {
          item.reply.resolve(named(claudeChanged('removed', 99)))
        }
        view.unmount()
        clearUnsavedDrafts()
      }
    }
  } finally {
    executed.report()
  }
  if (fullCorpus()) {
    expect(lockChecks).toBeGreaterThan(0)
  }
})

for (const boundaryKind of ['history_changed', 'update_required'] as const) {
  it(`holds a remove whose answer and reread both failed before ${boundaryKind}`, async () => {
    clearUnsavedDrafts()
    const gate = createWriteGate(send)
    gate.observeHistory(HISTORY_A)
    send
      .mockResolvedValueOnce(named(claudeRead(true, 1)))
      .mockRejectedValueOnce(new TypeError('remove_dropped'))
      .mockRejectedValueOnce(new TypeError('status_dropped'))

    const view = renderGated(
      gate,
      boundaryKind === 'history_changed'
        ? { state: 'read', onLoad: vi.fn(), onRetry: vi.fn() }
        : null,
    )
    try {
      reopen()
      await screen.findByText('A token is saved.')
      fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
      await settle()

      expect(await screen.findByText(/agent VM didn’t confirm the change/)).toBeVisible()
      expect(hasUnsavedDrafts()).toBe(true)

      act(() => {
        if (boundaryKind === 'history_changed') {
          gate.observeHistory(HISTORY_B)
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
      view.unmount()
      clearUnsavedDrafts()
    }
  })
}

it('holds an unanswered remove when the follow-up read also fails, then clears once Check again reads it', async () => {
  clearUnsavedDrafts()
  const gate = createWriteGate(send)
  gate.observeHistory(HISTORY_A)
  send
    .mockResolvedValueOnce(named(claudeRead(true, 1)))
    .mockRejectedValueOnce(new TypeError('remove_dropped'))
    .mockRejectedValueOnce(new TypeError('status_dropped'))
    .mockResolvedValueOnce(named(claudeRead(false, 2)))

  const view = renderGated(gate)
  try {
    reopen()
    await screen.findByText('A token is saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))
    await screen.findByText(/agent VM didn’t confirm the change/)
    expect(hasUnsavedDrafts()).toBe(true)

    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    await screen.findByText('No token is saved.')
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})
