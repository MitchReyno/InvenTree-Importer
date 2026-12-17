import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CredentialHoldDto } from '@invimport/contracts'
import {
  apiError,
  apiJson,
  CODEX_HOLD_STATUS,
  CODEX_HOLDS,
  codexEnded,
  codexHeld,
  codexPending,
  codexStarted,
  credentialClient,
  hold,
  holdId,
  loginId,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { ChatGPTSignInDialog } from './ChatGPTSignInDialog'
import {
  BUSY_RETRIES,
  BUSY_RETRY_MS,
  forgetStartOut,
  POLL_MS,
  START_WAIT_MS,
} from './useChatGPTSignIn'

type Reply = Response | Promise<Response> | Error

const send = vi.fn<typeof fetch>()

/** Answers to each start and each status poll, in order. A poll with none stays pending. */
let starts: Reply[] = []
let polls: Reply[] = []
/** Answers to each cancel, in order. A cancel with none is taken. */
let cancels: Reply[] = []

function taken(reply: Reply | undefined) {
  if (reply instanceof Error) {
    throw reply
  }

  return reply
}

beforeEach(() => {
  vi.useFakeTimers()
  forgetStartOut()
  starts = []
  polls = []
  cancels = []
  send.mockReset()
  send.mockImplementation(async (...request) => {
    const [call] = sentCalls({ mock: { calls: [request] } })
    const body = call?.body ?? {}
    if (call?.path === RELEASE) {
      return apiJson({ hold_id: body.hold_id, released: true })
    }
    if (call?.path === CODEX_HOLD_STATUS) {
      return taken(polls.shift()) ?? codexPending(Number(String(body.login_id).slice(-12)))
    }
    if (call?.path === CODEX_HOLDS && body.action === 'cancel') {
      return taken(cancels.shift()) ?? apiJson({ state: 'disconnected', login_id: body.login_id })
    }
    const started = taken(starts.shift())
    if (!started) {
      throw new Error('unexpected_start')
    }

    return started
  })
})

// A closing dialog cancels its login after the test's last line; that request is let out here.
afterEach(async () => {
  cleanup()
  await vi.advanceTimersByTimeAsync(0)
  vi.useRealTimers()
})

const used = vi.fn<(hold: CredentialHoldDto) => void>()

function Harness({ saved, inDraft }: { saved: boolean; inDraft: string | null }) {
  const [open, setOpen] = useState(true)
  if (!open) {
    return <button onClick={() => setOpen(true)}>Open again</button>
  }

  return (
    <ChatGPTSignInDialog
      client={credentialClient((...request) => send(...request))}
      saved={saved}
      inDraft={inDraft}
      onUse={(signIn) => {
        used(signIn)
        setOpen(false)
      }}
      onClose={() => setOpen(false)}
    />
  )
}

async function open({ saved = true, inDraft = null as string | null } = {}) {
  used.mockReset()
  render(<Harness saved={saved} inDraft={inDraft} />)
  await tick()
}

/** Lets `ms` pass, with every request and answer that falls due, and the poll an answer starts. */
async function tick(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
  await act(() => vi.advanceTimersByTimeAsync(0))
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

/** What the dialog sent, in order: each start, poll, cancel and release with its subject. */
function sent() {
  return sentCalls(send).map(({ path, body }) => {
    const login = Number(String(body?.login_id ?? '').slice(-12))
    if (path === RELEASE) {
      return `release ${Number.parseInt(String(body?.hold_id), 16)}`
    }
    if (path === CODEX_HOLD_STATUS) {
      return `poll ${login}`
    }

    return body?.action === 'cancel' ? `cancel ${login}` : 'start'
  })
}

test('opening starts a sign-in, shows its code, and offers the held sign-in once ChatGPT confirms', async () => {
  starts.push(codexStarted(1))
  await open()

  const dialog = screen.getByRole('dialog', { name: 'Sign in to ChatGPT for Codex' })
  expect(within(dialog).queryByLabelText(/key/i)).not.toBeInTheDocument()
  expect(within(dialog).getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(within(dialog).getByRole('status')).toHaveTextContent('Waiting for you to approve it…')
  expect(screen.queryByRole('button', { name: 'Use this sign-in' })).not.toBeInTheDocument()
  expect(sent()).toEqual(['start', 'poll 1'])

  polls.push(codexPending(1), codexHeld(7))
  await tick(POLL_MS)
  expect(screen.queryByRole('button', { name: 'Use this sign-in' })).not.toBeInTheDocument()
  await tick(POLL_MS)

  expect(screen.getByRole('status')).toHaveTextContent(
    '✓ Signed in. This sign-in replaces the current one when you save the page.',
  )
  press('Use this sign-in')
  expect(used).toHaveBeenCalledWith(
    hold(7, { provider: 'codex', authentication: 'subscription', model_count: null }),
  )
  await tick(POLL_MS * 3)
  // Handed to the page: nothing is released or cancelled, and polling has stopped.
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'poll 1'])
})

test('with Codex signed out the held sign-in is saved, not a replacement', async () => {
  starts.push(codexStarted(1))
  polls.push(codexHeld(1))
  await open({ saved: false })

  expect(screen.getByRole('status')).toHaveTextContent(
    '✓ Signed in. This sign-in is saved when you save the page.',
  )
})

test('every poll is its own command', async () => {
  starts.push(codexStarted(1))
  await open()
  await tick(POLL_MS)
  await tick(POLL_MS)

  const keys = sentCalls(send).map(({ body }) => body?.idempotency_key)
  expect(keys).toHaveLength(4)
  expect(new Set(keys).size).toBe(4)
})

test('closing while the sign-in is pending sends one cancel for that login, and no poll', async () => {
  starts.push(codexStarted(1))
  await open()
  press('Close')
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'cancel 1'])
  await tick(POLL_MS * 3)
  expect(sent()).toHaveLength(3)
  expect(used).not.toHaveBeenCalled()
})

test('a cancel the API refuses at the close is not sent again', async () => {
  starts.push(codexStarted(1))
  await open()
  cancels.push(apiError('server_unavailable', 503))
  press('Close')
  await tick(BUSY_RETRY_MS * 5)

  expect(sent()).toEqual(['start', 'poll 1', 'cancel 1'])
})

test('closing with a held sign-in it didn’t hand over releases it', async () => {
  starts.push(codexStarted(1))
  polls.push(codexHeld(2))
  await open()
  press('Cancel')
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'release 2'])
  expect(used).not.toHaveBeenCalled()
})

test('the sign-in the page’s draft already uses is never released', async () => {
  starts.push(codexStarted(1))
  polls.push(codexHeld(2))
  await open({ inDraft: holdId(2) })
  press('Cancel')
  await tick()

  expect(sent()).toEqual(['start', 'poll 1'])
})

test('a declined sign-in says so, and a new code starts another login', async () => {
  starts.push(codexStarted(1), codexStarted(2))
  polls.push(codexEnded('denied'))
  await open()

  expect(screen.getByRole('alert')).toHaveTextContent(
    'The sign-in was declined, or its code expired.',
  )
  expect(screen.queryByLabelText('Sign-in code')).not.toBeInTheDocument()
  press('Get a new code')
  await tick()

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual(['start', 'poll 1', 'start', 'poll 2'])
})

test('Cancel sign-in ends the login and keeps the dialog open for another', async () => {
  starts.push(codexStarted(1))
  await open()
  press('Cancel sign-in')
  await tick()

  expect(screen.getByRole('alert')).toHaveTextContent('Stopped waiting for that sign-in.')
  expect(sent()).toEqual(['start', 'poll 1', 'cancel 1'])
  expect(screen.getByRole('button', { name: 'Get a new code' })).toBeInTheDocument()
})

test('a poll with no answer stops polling until Check again', async () => {
  starts.push(codexStarted(1))
  await open()
  polls.push(new TypeError('network_failed'))
  await tick(POLL_MS)

  expect(screen.getByRole('alert')).toHaveTextContent('The agent VM didn’t answer. Try again.')
  await tick(POLL_MS * 3)
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1'])

  press('Check again')
  await tick(POLL_MS)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'poll 1'])
})

test('a start the agent VM can’t take says why and offers another', async () => {
  starts.push(apiError('credential_vm_unreachable', 503))
  await open()

  expect(screen.getByRole('alert')).toHaveTextContent(
    'Couldn’t reach the agent VM. Check that it is running and paired, then try again.',
  )
  expect(screen.getByRole('button', { name: 'Get a new code' })).toBeInTheDocument()
  expect(sent()).toEqual(['start'])
})

test('too many sign-ins waiting to be saved is said in those words', async () => {
  starts.push(apiError('credential_hold_limit', 409))
  await open()

  expect(screen.getByRole('alert')).toHaveTextContent('Too many sign-ins are waiting to be saved.')
})

test('a sign-in page other than OpenAI’s is never shown, and its login is cancelled', async () => {
  starts.push(
    apiJson({
      state: 'pending',
      login_id: loginId(1),
      verification_url: 'https://example.test/device',
    }),
  )
  await open()

  expect(screen.getByRole('alert')).toHaveTextContent(
    'The agent VM named an unexpected sign-in page, so the sign-in was cancelled.',
  )
  expect(sent()).toEqual(['start', 'cancel 1'])
})

test('a start answered after the dialog closed sends nothing', async () => {
  const late = deferred<Response>()
  starts.push(late.promise)
  await open()
  press('Close')
  await act(async () => late.resolve(codexStarted(4)))
  await tick(POLL_MS * 3)

  expect(sent()).toEqual(['start'])
})

test('a poll answered after Cancel sign-in never brings its sign-in back, and a sign-in it completed is released', async () => {
  starts.push(codexStarted(1))
  await open()
  const late = deferred<Response>()
  polls.push(late.promise)
  await tick(POLL_MS)
  press('Cancel sign-in')
  await act(async () => late.resolve(codexHeld(5)))
  await tick()

  expect(screen.getByRole('alert')).toHaveTextContent('Stopped waiting for that sign-in.')
  expect(screen.queryByRole('button', { name: 'Use this sign-in' })).not.toBeInTheDocument()
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1', 'release 5'])
})

/** Opens the dialog in a later commit, which is when StrictMode replays a new component's effects. */
function Opener() {
  const [open, setOpen] = useState(false)

  return open ? (
    <Harness saved inDraft={null} />
  ) : (
    <button onClick={() => setOpen(true)}>Open</button>
  )
}

test('mounted twice, as React does in development, only the second mount starts a login', async () => {
  starts.push(codexStarted(1))
  render(
    <StrictMode>
      <Opener />
    </StrictMode>,
  )
  press('Open')
  await tick()
  await tick()

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent().slice(0, 2)).toEqual(['start', 'poll 1'])
  expect(sent().filter((call) => call === 'start')).toHaveLength(1)
})

function startKeys() {
  return sentCalls(send)
    .filter(({ path, body }) => path === CODEX_HOLDS && body?.action === 'start')
    .map(({ body }) => body?.idempotency_key)
}

/** Opens the dialog with a code showing and a second poll out, which the test answers. */
async function openWithPollOut() {
  starts.push(codexStarted(1))
  await open()
  const out = deferred<Response>()
  polls.push(out.promise)
  await tick(POLL_MS)
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1'])

  return out
}

test('a sign-in confirmed to a poll still out at the close is released once, when its answer arrives', async () => {
  const out = await openWithPollOut()
  press('Close')
  await tick()
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1'])
  await act(async () => out.resolve(codexHeld(3)))
  await tick(POLL_MS * 3)

  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1', 'release 3'])
  expect(used).not.toHaveBeenCalled()
})

test('the same answer arriving after the dialog is open again is released once, and that dialog shows none of it', async () => {
  const out = await openWithPollOut()
  press('Close')
  await tick()
  starts.push(codexStarted(2))
  press('Open again')
  await tick()
  await act(async () => out.resolve(codexHeld(3)))
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1', 'start', 'poll 2', 'release 3'])
  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(screen.queryByRole('button', { name: 'Use this sign-in' })).not.toBeInTheDocument()
  expect(used).not.toHaveBeenCalled()
})

test('a poll still out at the close that never answers sends nothing more', async () => {
  await openWithPollOut()
  press('Close')
  await tick(POLL_MS * 10)

  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1'])
})

test('reopening starts at once, under a new key, with no request for the old login', async () => {
  starts.push(codexStarted(1))
  await open()
  press('Close')
  await tick()
  starts.push(codexStarted(2))
  press('Open again')
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'cancel 1', 'start', 'poll 2'])
  expect(new Set(startKeys()).size).toBe(2)
})

test('a reopened dialog starts only once the closed one’s start has answered, so its login stands', async () => {
  const first = deferred<Response>()
  starts.push(first.promise, codexStarted(2))
  await open()
  press('Close')
  await tick()
  press('Open again')
  await tick(POLL_MS)

  // Sent now, the second start could reach the guest first and lose its login to the first.
  expect(sent()).toEqual(['start'])
  await act(async () => first.resolve(codexStarted(1)))
  await tick()

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual(['start', 'start', 'poll 2'])
})

test('a reopened dialog stops waiting for a start that never answers', async () => {
  starts.push(deferred<Response>().promise, codexStarted(2))
  await open()
  press('Close')
  await tick()
  press('Open again')
  await tick(START_WAIT_MS - 1)
  expect(sent()).toEqual(['start'])
  await tick(1)

  expect(sent()).toEqual(['start', 'start', 'poll 2'])
})

test('a reopened dialog starts after the closed one’s start fails', async () => {
  const first = deferred<Response>()
  starts.push(first.promise, codexStarted(2))
  await open()
  press('Close')
  await tick()
  press('Open again')
  await act(async () => first.reject(new TypeError('network_failed')))
  await tick()

  expect(sent()).toEqual(['start', 'start', 'poll 2'])
})

test('a start with no answer is offered again, as a new start under a new key', async () => {
  starts.push(new TypeError('network_failed'), codexStarted(2))
  await open()

  expect(screen.getByRole('alert')).toHaveTextContent('The agent VM didn’t answer. Try again.')
  press('Get a new code')
  await tick()

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual(['start', 'start', 'poll 2'])
  expect(new Set(startKeys()).size).toBe(2)
})

test('closing after a start with no answer sends nothing', async () => {
  starts.push(new TypeError('network_failed'))
  await open()
  press('Close')
  await tick(BUSY_RETRY_MS * 5)

  expect(sent()).toEqual(['start'])
})

test('a start the worker is too busy to take is sent again while the dialog is open', async () => {
  starts.push(apiError('credential_busy', 409), apiError('credential_busy', 409), codexStarted(1))
  await open()
  await tick(BUSY_RETRY_MS * 2)

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual(['start', 'start', 'start', 'poll 1'])
})

test('a dialog closed while the worker is busy sends its start no more', async () => {
  starts.push(apiError('credential_busy', 409))
  await open()
  press('Close')
  await tick(BUSY_RETRY_MS * (BUSY_RETRIES + 1))

  expect(sent()).toEqual(['start'])
})

test('a worker busy for the whole wait ends the start, saying so', async () => {
  starts.push(...Array.from({ length: BUSY_RETRIES + 1 }, () => apiError('credential_busy', 409)))
  await open()
  await tick(BUSY_RETRY_MS * (BUSY_RETRIES + 1))

  expect(screen.getByRole('alert')).toBeVisible()
  expect(sent()).toEqual(Array.from({ length: BUSY_RETRIES + 1 }, () => 'start'))
})
