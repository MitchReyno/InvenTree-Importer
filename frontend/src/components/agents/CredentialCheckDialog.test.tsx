import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CredentialHoldDto } from '@invimport/contracts'
import { hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { createWriteGate } from '#/lifecycle/write-gate'
import {
  apiError,
  apiJson,
  credentialClient,
  held,
  hold,
  holdId,
  HOLDS,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import type { PastedKind } from './credential-check'
import { CredentialCheckDialog } from './CredentialCheckDialog'

const send = vi.fn<typeof fetch>()

const KEY = `sk-ant-api03-${'a'.repeat(24)}`
const OTHER_KEY = `sk-ant-api03-${'b'.repeat(24)}`
const PERSONAL_KEY = `sk-ant-usr-${'f'.repeat(24)}`
const TOKEN = `sk-ant-oat01-${'c'.repeat(24)}`
const OPENAI_KEY = `sk-proj-${'d'.repeat(24)}`

const CLAUDE_KEY: PastedKind = { provider: 'claude', method: 'api_key' }

/** Each check's answer, in the order the checks are sent. A release is always acknowledged. */
let checks: (Response | Promise<Response> | Error)[] = []

beforeEach(() => {
  checks = []
  send.mockReset()
  send.mockImplementation(async (...request) => {
    const [call] = sentCalls({ mock: { calls: [request] } })
    if (call?.path === RELEASE) {
      return apiJson({ hold_id: call.body?.hold_id, released: true })
    }
    const answer = checks.shift()
    if (answer === undefined) {
      throw new Error('unexpected_check')
    }
    if (answer instanceof Error) {
      throw answer
    }

    return answer
  })
})

// A closing dialog releases what it holds after the test's last line, so that request is let
// out here, where it can't be counted as the next test's.
afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 0))
})

type Options = {
  transport?: typeof fetch
  kind?: PastedKind
  saved?: boolean
  removable?: boolean
  inDraft?: string | null
}

const used = vi.fn<(hold: CredentialHoldDto) => void>()

const removed = vi.fn()

function Harness({
  transport = (...request) => send(...request),
  kind = CLAUDE_KEY,
  saved = true,
  removable = false,
  inDraft = null,
}: Options) {
  const [open, setOpen] = useState(true)
  if (!open) {
    return <p>Closed</p>
  }

  return (
    <CredentialCheckDialog
      client={credentialClient(transport)}
      kind={kind}
      saved={saved}
      removable={removable}
      inDraft={inDraft}
      onUse={(checked) => {
        used(checked)
        setOpen(false)
      }}
      onRemove={removed}
      onClose={() => setOpen(false)}
    />
  )
}

function open(options: Options = {}) {
  used.mockReset()
  removed.mockReset()
  render(<Harness {...options} />)
}

function paste(text: string, label = 'API key') {
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } })
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

/** The hold routes' requests, without the keys each carries. */
function sent() {
  return sentCalls(send).map(({ path, body }) => {
    const { idempotency_key: _key, ...rest } = body ?? {}

    return { path, ...rest }
  })
}

const releases = () => sent().filter(({ path }) => path === RELEASE)

test('a key the provider accepts is held, and Use hands its hold to the page', async () => {
  const answer = deferred<Response>()
  checks.push(answer.promise)
  open()
  paste(KEY)
  press('Check key')

  expect(screen.getByRole('status')).toHaveTextContent('Checking the key with the agent VM…')
  expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled()
  await act(async () => answer.resolve(held(1)))

  expect(screen.getByRole('status')).toHaveTextContent(
    '✓ The key works: 14 models. It replaces the saved key when you save the page.',
  )
  press('Use this key')
  expect(used).toHaveBeenCalledWith(hold(1))
  expect(sent()).toEqual([{ path: HOLDS, provider: 'claude', authentication: 'api_key', key: KEY }])
  // The page holds it now, so closing releases nothing.
  expect(screen.getByText('Closed')).toBeInTheDocument()
})

test('with none saved the checked credential is saved, not a replacement', async () => {
  checks.push(held(1, { model_count: 1 }))
  open({ saved: false })
  paste(KEY)
  press('Check key')

  expect(
    await screen.findByText('✓ The key works: 1 model. It is saved when you save the page.'),
  ).toBeInTheDocument()
})

test('an OpenAI key is checked with OpenAI, as a Claude key is with Anthropic', async () => {
  // The VM asks the provider's models endpoint for either key (`check` in
  // intake-server/src/agents/shared-vm/credentials/api-key.ts).
  checks.push(held(1, { provider: 'codex', model_count: 9 }))
  open({ kind: { provider: 'codex', method: 'api_key' } })
  paste(OPENAI_KEY)
  press('Check key')

  expect(
    await screen.findByText(
      '✓ The key works: 9 models. It replaces the saved key when you save the page.',
    ),
  ).toBeInTheDocument()
  expect(sent()).toEqual([
    { path: HOLDS, provider: 'codex', authentication: 'api_key', key: OPENAI_KEY },
  ])
})

test('a hold the contract marks as checked by shape alone is not said to work', async () => {
  // No check answers this today; the contract allows it, so the dialog never overstates it.
  checks.push(held(1, { provider: 'codex', checked: 'shape_only', model_count: null }))
  open({ kind: { provider: 'codex', method: 'api_key' } })
  paste(OPENAI_KEY)
  press('Check key')

  expect(
    await screen.findByText(
      /^✓ The key has the right shape\. OpenAI checks it when a session first uses it\./,
    ),
  ).toBeInTheDocument()
})

test('text in the field is unsaved input until it is cleared, handed over or the dialog closes', async () => {
  checks.push(held(1))
  open()
  expect(hasUnsavedDrafts()).toBe(false)
  paste(KEY)
  expect(hasUnsavedDrafts()).toBe(true)
  paste('')
  expect(hasUnsavedDrafts()).toBe(false)
  paste(KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  expect(hasUnsavedDrafts()).toBe(true)
  press('Use this key')

  expect(used).toHaveBeenCalledTimes(1)
  expect(hasUnsavedDrafts()).toBe(false)
})

test('closing with text in the field leaves no unsaved input behind', () => {
  open()
  paste(KEY)
  press('Cancel')

  expect(hasUnsavedDrafts()).toBe(false)
})

test('a key the provider refuses keeps the dialog open, offers no Use and holds nothing', async () => {
  checks.push(apiError('credential_refused', 422))
  open()
  paste(KEY)
  press('Check key')

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Invalid key: Anthropic refused it. Ensure the key you provide is generated using the instructions above. Nothing saved has changed.',
  )
  expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: /^Use this/ })).not.toBeInTheDocument()
  expect(used).not.toHaveBeenCalled()
  expect(releases()).toEqual([])
})

test('a stopped agent VM is named, and nothing is held', async () => {
  checks.push(apiError('credential_vm_unreachable', 503))
  open({ kind: { provider: 'claude', method: 'subscription' } })
  paste(TOKEN, 'Subscription token')
  press('Check token')

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Couldn’t reach the agent VM. Check that it is running and paired, then try again.',
  )
  expect(screen.queryByRole('button', { name: /^Use this/ })).not.toBeInTheDocument()
})

test('text of the wrong shape is refused in the browser, and the right shape is sent', async () => {
  open()
  press('Check key')
  expect(screen.getByRole('alert')).toHaveTextContent('Paste the key first.')

  paste(TOKEN)
  press('Check key')
  expect(screen.getByRole('alert')).toHaveTextContent(
    'That looks like a subscription token, not an API key.',
  )

  paste('sk-ant-api03-short')
  press('Check key')
  expect(screen.getByRole('alert')).toHaveTextContent('That doesn’t look like a key.')
  expect(send).not.toHaveBeenCalled()

  checks.push(held(1))
  paste(`  ${KEY}  `)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  expect(sent()).toEqual([{ path: HOLDS, provider: 'claude', authentication: 'api_key', key: KEY }])
})

test('a personal Console key is sent, and an Admin API key is refused in the browser', async () => {
  open()
  paste(`sk-ant-admin01-${'e'.repeat(24)}`)
  press('Check key')
  expect(screen.getByRole('alert')).toHaveTextContent('That doesn’t look like a key.')
  expect(send).not.toHaveBeenCalled()

  checks.push(held(1))
  paste(PERSONAL_KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  expect(sent()).toEqual([
    { path: HOLDS, provider: 'claude', authentication: 'api_key', key: PERSONAL_KEY },
  ])
})

test('an API key pasted as a subscription token is told apart before it is sent', () => {
  open({ kind: { provider: 'claude', method: 'subscription' } })
  for (const key of [KEY, PERSONAL_KEY]) {
    paste(key, 'Subscription token')
    press('Check token')

    expect(screen.getByRole('alert')).toHaveTextContent(
      'That looks like an API key, not a subscription token.',
    )
  }
  for (const notAKey of [`sk-ant-admin01-${'e'.repeat(24)}`, 'sk-ant-usr-short']) {
    paste(notAKey, 'Subscription token')
    press('Check token')
    expect(screen.getByRole('alert')).toHaveTextContent('That doesn’t look like a token.')
  }
  expect(send).not.toHaveBeenCalled()
})

test('a newer key typed during a check is never offered the first key’s hold', async () => {
  const first = deferred<Response>()
  checks.push(first.promise)
  open()
  paste(KEY)
  press('Check key')
  paste(OTHER_KEY)

  expect(screen.getByRole('button', { name: 'Check key' })).toBeEnabled()
  await act(async () => first.resolve(held(1)))

  expect(screen.queryByRole('button', { name: /^Use this/ })).not.toBeInTheDocument()
  await waitFor(() => expect(releases()).toEqual([{ path: RELEASE, hold_id: holdId(1) }]))

  checks.push(held(2))
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  press('Use this key')
  expect(used).toHaveBeenCalledWith(hold(2))
  expect(releases()).toHaveLength(1)
})

test('editing after a check releases what was held and asks for a check again', async () => {
  checks.push(held(1))
  open()
  paste(KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  paste(OTHER_KEY)

  expect(screen.getByRole('button', { name: 'Check key' })).toBeInTheDocument()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  await waitFor(() => expect(releases()).toEqual([{ path: RELEASE, hold_id: holdId(1) }]))
})

test('closing after a check releases the hold, and a check still out is released when it lands', async () => {
  checks.push(held(1))
  open()
  paste(KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  press('Cancel')

  await waitFor(() => expect(releases()).toEqual([{ path: RELEASE, hold_id: holdId(1) }]))
  expect(used).not.toHaveBeenCalled()
})

test('a check answered after the dialog closed is released', async () => {
  const late = deferred<Response>()
  checks.push(late.promise)
  open()
  paste(KEY)
  press('Check key')
  press('Close')
  await act(async () => late.resolve(held(2)))

  await waitFor(() => expect(releases()).toEqual([{ path: RELEASE, hold_id: holdId(2) }]))
})

test('the hold the page’s draft already uses is never released by the dialog', async () => {
  // The server answers a repeated check with the hold it already made.
  checks.push(held(1))
  open({ inDraft: holdId(1) })
  paste(KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })
  press('Cancel')

  await act(async () => {})
  expect(releases()).toEqual([])
})

test('a check with no answer is sent again as the same check, and another key as a new one', async () => {
  checks.push(new TypeError('network_failed'), held(1), held(2))
  open()
  paste(KEY)
  press('Check key')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The check didn’t answer. Check the key again.',
  )
  press('Check again')
  await screen.findByRole('button', { name: 'Use this key' })
  paste(OTHER_KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })

  const keys = sentCalls(send)
    .filter(({ path }) => path === HOLDS)
    .map(({ body }) => body?.idempotency_key)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).not.toBe(keys[0])
})

test('a check the API says can never answer is checked again as a new one', async () => {
  // The worker passed the first check to the guest and its answer was never kept
  // (`already_dispatched` in intake-server/src/agents/credentials/credential-commands.service.ts).
  checks.push(
    new TypeError('network_failed'),
    apiError('credential_command_dispatched', 409),
    held(1),
  )
  open()
  paste(KEY)
  press('Check key')
  await screen.findByRole('alert')
  press('Check again')
  expect(await screen.findByText('The check’s answer was lost. Check the key again.')).toBeVisible()
  press('Check again')
  await screen.findByRole('button', { name: 'Use this key' })

  const keys = sentCalls(send)
    .filter(({ path }) => path === HOLDS)
    .map(({ body }) => body?.idempotency_key)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).not.toBe(keys[0])
})

test('a resent check refused before its receipt could be read stays the same check', async () => {
  // The receipt read failed, which says nothing of what the first check held
  // (`credentialReceipt` in intake-server/src/agents/credentials/credential-receipt.service.ts).
  checks.push(new TypeError('network_failed'), apiError('credential_unavailable', 503), held(1))
  open()
  paste(KEY)
  press('Check key')
  await screen.findByRole('alert')
  press('Check again')
  await screen.findByText(/Couldn’t reach the agent VM/)
  press('Check again')
  await screen.findByRole('button', { name: 'Use this key' })

  const keys = sentCalls(send)
    .filter(({ path }) => path === HOLDS)
    .map(({ body }) => body?.idempotency_key)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).toBe(keys[0])
})

test('text edited and put back while its check is out is not checked a second time', async () => {
  const first = deferred<Response>()
  checks.push(first.promise)
  open()
  paste(KEY)
  press('Check key')
  paste(`${KEY}x`)
  paste(KEY)
  press('Check key')
  await act(async () => first.resolve(held(1)))

  // The one check's answer is the one offered: nothing was sent twice or released.
  expect(await screen.findByRole('button', { name: 'Use this key' })).toBeVisible()
  expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])
})

test('a check that got no answer while its text was edited is the same check once the text is back', async () => {
  const first = deferred<Response>()
  checks.push(first.promise, held(1))
  open()
  paste(KEY)
  press('Check key')
  paste(`${KEY}x`)
  // Lost while the field held other text, so nobody was told.
  await act(async () => first.reject(new TypeError('network_failed')))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  paste(KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })

  const keys = sentCalls(send)
    .filter(({ path }) => path === HOLDS)
    .map(({ body }) => body?.idempotency_key)
  expect(keys).toHaveLength(2)
  expect(keys[1]).toBe(keys[0])
})

test('mounted twice, as React does in development, a check with no answer is still the same check', async () => {
  checks.push(new TypeError('network_failed'), held(1))
  used.mockReset()
  render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  )
  paste(KEY)
  press('Check key')
  await screen.findByRole('alert')
  press('Check again')
  await screen.findByRole('button', { name: 'Use this key' })

  const keys = sentCalls(send)
    .filter(({ path }) => path === HOLDS)
    .map(({ body }) => body?.idempotency_key)
  expect(keys[1]).toBe(keys[0])
})

test('a refused check is not sent again as the same check', async () => {
  checks.push(apiError('credential_refused', 422), held(1))
  open()
  paste(KEY)
  press('Check key')
  await screen.findByRole('alert')
  press('Check again')
  await screen.findByRole('button', { name: 'Use this key' })

  const [first, second] = sentCalls(send)
    .filter(({ path }) => path === HOLDS)
    .map(({ body }) => body?.idempotency_key)
  expect(second).not.toBe(first)
})

test('a check the page’s write gate refuses says nothing was sent', async () => {
  const gate = createWriteGate(send)
  open({ transport: gate.bound() })
  paste(KEY)
  act(() => gate.latch('update_required'))
  press('Check key')

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This app needs an update before it can change sign-ins. Nothing was sent.',
  )
  expect(screen.getByRole('button', { name: 'Check key' })).toBeEnabled()
  expect(send).not.toHaveBeenCalled()
})

test('Remove is offered only for a saved credential, and is the page’s to apply', () => {
  open({ removable: false })
  expect(screen.queryByRole('button', { name: 'Remove key' })).not.toBeInTheDocument()
})

test('Remove hands the removal to the page and sends nothing', () => {
  open({ removable: true })
  press('Remove key')

  expect(removed).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

test('the dialog never shows the text it was given', async () => {
  checks.push(held(1))
  open()
  paste(KEY)
  press('Check key')
  await screen.findByRole('button', { name: 'Use this key' })

  expect(screen.getByLabelText('API key')).toHaveAttribute('type', 'password')
  expect(document.body.textContent).not.toContain(KEY)
})
