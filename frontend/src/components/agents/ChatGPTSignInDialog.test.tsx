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
  CANCEL_RETRIES,
  POLL_MS,
  resetCodexQueue,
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
  resetCodexQueue()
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

// A closing dialog ends its login after the test's last line; those requests are let out here.
afterEach(async () => {
  cleanup()
  await vi.advanceTimersByTimeAsync(0)
  vi.useRealTimers()
})

const used = vi.fn<(hold: CredentialHoldDto) => void>()

function Harness({ saved, inDraft }: { saved: boolean; inDraft: string | null }) {
  const [open, setOpen] = useState(true)
  if (!open) {
    return <p>Closed</p>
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

test('closing while the sign-in is pending polls once more, then cancels that login', async () => {
  starts.push(codexStarted(1))
  await open()
  press('Close')
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1'])
  await tick(POLL_MS * 3)
  expect(sent()).toHaveLength(4)
  expect(used).not.toHaveBeenCalled()
})

test('a sign-in ChatGPT confirmed as the dialog closed is released, not cancelled', async () => {
  starts.push(codexStarted(1))
  await open()
  polls.push(codexHeld(3))
  press('Close')
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'release 3'])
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

  expect(screen.getByRole('alert')).toHaveTextContent('The sign-in was cancelled.')
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1'])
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

test('a login whose start answers after the dialog closed is cancelled unseen', async () => {
  const late = deferred<Response>()
  starts.push(late.promise)
  await open()
  press('Close')
  await act(async () => late.resolve(codexStarted(4)))
  await tick()

  expect(sent()).toEqual(['start', 'cancel 4'])
})

test('a poll answered after Cancel sign-in never brings its sign-in back', async () => {
  starts.push(codexStarted(1))
  await open()
  const late = deferred<Response>()
  polls.push(late.promise)
  await tick(POLL_MS)
  press('Cancel sign-in')
  polls.push(codexHeld(5))
  await act(async () => late.resolve(codexPending(1)))
  await tick()

  expect(screen.getByRole('alert')).toHaveTextContent('The sign-in was cancelled.')
  expect(screen.queryByRole('button', { name: 'Use this sign-in' })).not.toBeInTheDocument()
  // Its final poll found the sign-in held, so that is released.
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'poll 1', 'release 5'])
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
  // The guest refuses a start while a login is pending (`performPending` in
  // intake-server/src/agents/shared-vm/credentials/codex-login.ts).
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

test('a dialog closed before its queued start is sent never sends it', async () => {
  const late = deferred<Response>()
  starts.push(late.promise)
  await open()
  press('Close')
  // Opened again while the first start is still out, then closed before its own turn comes.
  await open()
  press('Close')
  await act(async () => late.resolve(codexStarted(4)))
  await tick()

  expect(sent()).toEqual(['start', 'cancel 4'])
})

test('reopened while a start is still out, a start that then gets no answer is sent again as itself', async () => {
  const late = deferred<Response>()
  starts.push(late.promise, codexStarted(1))
  await open()
  press('Close')
  await open()
  await act(async () => late.reject(new TypeError('network_failed')))
  await tick()

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  const keys = startKeys()
  expect(keys).toHaveLength(2)
  expect(keys[1]).toBe(keys[0])
})

test('a start the API says can never answer is not sent again: the next start is a new one', async () => {
  // The worker passed the first start to the guest and its answer was never kept
  // (`already_dispatched` in intake-server/src/agents/credentials/credential-commands.service.ts).
  starts.push(
    Promise.reject(new TypeError('network_failed')),
    apiError('credential_command_dispatched', 409),
    codexStarted(2),
  )
  await open()
  press('Get a new code')
  await tick()

  expect(screen.getByText(/may still be waiting on a sign-in/)).toBeVisible()
  press('Get a new code')
  await tick()

  const keys = startKeys()
  expect(keys).toHaveLength(3)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).not.toBe(keys[0])
})

test('a resent start refused before its receipt could be read keeps its key', async () => {
  // The receipt read failed, which says nothing of what the first start did
  // (`credentialReceipt`'s lookup in intake-server/src/agents/credentials/credential-receipt.service.ts).
  starts.push(
    Promise.reject(new TypeError('network_failed')),
    apiError('credential_unavailable', 503),
    codexStarted(2),
  )
  await open()
  press('Get a new code')
  await tick()
  press('Get a new code')
  await tick()

  const keys = startKeys()
  expect(keys).toHaveLength(3)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).toBe(keys[0])
})

test('a sign-in confirmed to a poll still out when the dialog closes is released once, by the final poll', async () => {
  starts.push(codexStarted(1))
  await open()
  const late = deferred<Response>()
  polls.push(late.promise)
  await tick(POLL_MS)
  press('Close')
  // A completed login's poll answers with its hold again (`rememberSignIn`, same file).
  polls.push(codexHeld(5))
  await act(async () => late.resolve(codexHeld(5)))
  await tick()

  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'poll 1', 'release 5'])
})

test('a new code asked for straight after Cancel sign-in waits for that login to be cancelled', async () => {
  starts.push(codexStarted(1), codexStarted(2))
  await open()
  press('Cancel sign-in')
  press('Get a new code')
  await tick()
  await tick()

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1', 'cancel 1', 'start', 'poll 2'])
})

test('an ending the worker is too busy to take is sent again before the next start', async () => {
  // The worker refuses a command while it runs another for Codex, before any guest sees it
  // (`perform` in intake-server/src/agents/credentials/credential-command-channel.ts).
  const busy = () => apiError('credential_busy', 409)

  starts.push(codexStarted(1), codexStarted(2))
  await open()
  polls.push(busy(), busy())
  cancels.push(busy())
  press('Cancel sign-in')
  press('Get a new code')
  await tick()

  // Still ending the first login: no start has gone out.
  expect(sent()).toEqual(['start', 'poll 1', 'poll 1'])
  await tick(BUSY_RETRY_MS * 3)

  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual([
    'start',
    'poll 1',
    'poll 1',
    'poll 1',
    'poll 1',
    'cancel 1',
    'cancel 1',
    'start',
    'poll 2',
  ])
})

test('a cancel the API refused leaves its login for the next start to end first', async () => {
  // Refused before any worker saw it (`credentialReceipt` in
  // intake-server/src/agents/credentials/credential-receipt.service.ts): the login is still pending.
  starts.push(codexStarted(1), codexStarted(2))
  await open()
  const refusals = Array.from({ length: CANCEL_RETRIES + 1 }, () =>
    apiError('credential_unavailable', 503),
  )
  cancels.push(...refusals)
  press('Cancel sign-in')
  await tick(BUSY_RETRY_MS * (CANCEL_RETRIES + 1))
  expect(sent().slice(3)).toEqual(refusals.map(() => 'cancel 1'))

  send.mockClear()
  press('Get a new code')
  await tick()
  expect(screen.getByLabelText('Sign-in code')).toHaveTextContent('TEST-CODE')
  expect(sent()).toEqual(['poll 1', 'cancel 1', 'start', 'poll 2'])
})

test('a cancel whose key the server calls spent is followed by a poll and, for a login still pending, a new cancel', async () => {
  starts.push(codexStarted(1))
  await open()
  cancels.push(
    apiError('credential_unavailable', 503),
    apiError('credential_command_dispatched', 409),
  )
  press('Cancel sign-in')
  await tick(BUSY_RETRY_MS * 2)

  expect(sent().slice(3)).toEqual(['cancel 1', 'cancel 1', 'poll 1', 'cancel 1'])
  const keys = sentCalls(send)
    .filter(({ body }) => body?.action === 'cancel')
    .map(({ body }) => body?.idempotency_key)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).not.toBe(keys[0])
})

test('a cancel the API refused once is sent again as the same cancel, so another page can start', async () => {
  starts.push(codexStarted(1), codexStarted(2))
  await open()
  cancels.push(apiError('credential_unavailable', 503))
  press('Cancel sign-in')
  await tick(BUSY_RETRY_MS)

  const cancelKeys = sentCalls(send)
    .filter(({ body }) => body?.action === 'cancel')
    .map(({ body }) => body?.idempotency_key)
  expect(cancelKeys).toHaveLength(2)
  expect(cancelKeys[1]).toBe(cancelKeys[0])

  // A page loaded afresh knows nothing of the first login, and has nothing left to end.
  resetCodexQueue()
  send.mockClear()
  press('Get a new code')
  await tick()
  expect(sent()).toEqual(['start', 'poll 2'])
})

test('a login the worker stayed too busy to end is ended by the next start first', async () => {
  starts.push(codexStarted(1), codexStarted(2))
  await open()
  send.mockClear()
  polls.push(...Array.from({ length: BUSY_RETRIES + 1 }, () => apiError('credential_busy', 409)))
  press('Cancel sign-in')
  await tick(BUSY_RETRY_MS * (BUSY_RETRIES + 1))
  expect(sent()).toEqual(Array.from({ length: BUSY_RETRIES + 1 }, () => 'poll 1'))

  send.mockClear()
  press('Get a new code')
  await tick()
  expect(sent()).toEqual(['poll 1', 'cancel 1', 'start', 'poll 2'])
})

test('closing after a start whose answer was lost sends that start again and cancels the login it began', async () => {
  starts.push(new TypeError('network_failed'), codexStarted(1))
  await open()
  expect(screen.getByRole('alert')).toHaveTextContent('The agent VM didn’t answer. Try again.')
  press('Close')
  await tick()

  expect(sent()).toEqual(['start', 'start', 'cancel 1'])
  const keys = startKeys()
  expect(keys[1]).toBe(keys[0])
})

test('closing while a lost start still runs on the server asks again until it answers, then cancels its login', async () => {
  starts.push(
    new TypeError('network_failed'),
    apiError('credential_command_in_progress', 409),
    codexStarted(1),
  )
  await open()
  press('Close')
  await tick(BUSY_RETRY_MS)

  expect(sent()).toEqual(['start', 'start', 'start', 'cancel 1'])
  expect(new Set(startKeys()).size).toBe(1)
})

test('a start with no answer is sent again as the same start, so a login it did begin is found', async () => {
  starts.push(new TypeError('network_failed'), codexStarted(1), codexStarted(2))
  polls.push(codexEnded('denied'))
  await open()
  expect(screen.getByRole('alert')).toHaveTextContent('The agent VM didn’t answer. Try again.')
  press('Get a new code')
  await tick()
  press('Get a new code')
  await tick()

  const keys = sentCalls(send)
    .filter(({ path, body }) => path === CODEX_HOLDS && body?.action === 'start')
    .map(({ body }) => body?.idempotency_key)
  expect(keys).toHaveLength(3)
  expect(keys[1]).toBe(keys[0])
  // An answered start is never sent again.
  expect(keys[2]).not.toBe(keys[1])
})
