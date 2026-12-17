import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CredentialHoldDto } from '@invimport/contracts'
import {
  apiError,
  CODEX_HOLD_STATUS,
  CODEX_HOLDS,
  credentialClient,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import { credentialVm, holdRouteReply } from '#/test/credential-vm'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { ChatGPTSignInDialog } from './ChatGPTSignInDialog'
import { POLL_MS, resetCodexQueue } from './useChatGPTSignIn'

/*
 * Eight rules, checked over random sequences of polls, approvals, declines, lost answers, Cancel
 * sign-in, new codes, Use, closing and reopening. The server is the shared model in
 * `#/test/credential-vm`, which cites the intake-server code each of its answers follows.
 *
 * 1. The dialog polls and cancels only logins it was told it started.
 * 2. The sign-in it hands over is one the server holds, and it never releases that one.
 * 3. Once it has closed and every answer has landed, each sign-in it was told is held is the one
 *    handed over or has been released.
 * 4. It then leaves no login pending that it was told of, unless a request about that login was
 *    lost, in which case the guest ends the login when its code expires.
 * 5. It never asks for a start the guest refuses for a login of its own that it has not yet
 *    ended, unless a poll or cancel of that login was lost, or the login's start was passed to
 *    the guest and its answer never kept, so no request can find it. A start lost any other way
 *    is no excuse: the same start is sent again and finds its login.
 * 6. It sends a start only while a dialog is open.
 * 7. It never releases a sign-in twice, unless the first release's answer was lost.
 * 8. It never sends a start again once the server has said that start can never answer.
 */

function generator(seed: number) {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

type Sent = {
  path: string
  body: Record<string, unknown>
  answer: ReturnType<typeof deferred<Response>>
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T

  resetCodexQueue()
  const log: string[] = []
  const broken: string[] = []
  const out: Sent[] = []
  const vm = credentialVm()
  const told = new Set<string>()
  const toldHeld = new Set<string>()
  const lost = new Set<string>()
  // Logins a poll or cancel was lost for, which the dialog can't know it ended.
  const lostEnding = new Set<string>()
  // Logins whose start was passed to the guest with no answer kept: no request can find them.
  const unreachable = new Set<string>()
  const lostReleases = new Set<string>()
  // Start keys the dialog was told can never answer.
  const spent = new Set<string>()
  const startKeys = new Set<string>()
  let used: CredentialHoldDto | undefined

  /** The model's answer to one request, with what the rules note of it. */
  function serve({ path, body }: Sent): Response {
    const pendingBefore = vm.pendingLogin
    if (path === RELEASE) {
      const hold = String(body.hold_id)
      if (vm.holdState(hold) === 'released' && !lostReleases.has(hold)) {
        broken.push(`released sign-in ${hold} twice`)
      }
    }
    const response = holdRouteReply(vm, { path, body })
    const refusedStart = body.action === 'start' && response.status === 503
    const excused =
      pendingBefore === undefined || lostEnding.has(pendingBefore) || unreachable.has(pendingBefore)
    if (refusedStart && !excused) {
      broken.push(`a start refused for its own login ${pendingBefore}`)
    }

    return response
  }

  const send = vi.fn<typeof fetch>((...request) => {
    const [call] = sentCalls({ mock: { calls: [request] } })
    const sent: Sent = {
      path: call?.path ?? '',
      body: call?.body ?? {},
      answer: deferred<Response>(),
    }
    const named = sent.path === RELEASE ? undefined : sent.body.login_id
    if (named !== undefined && !told.has(String(named))) {
      broken.push(`request for login ${String(named)} it was never told of`)
    }
    if (sent.path === RELEASE && used?.hold_id === sent.body.hold_id) {
      broken.push('released the sign-in it handed over')
    }
    const startKey = sent.body.action === 'start' ? String(sent.body.idempotency_key) : undefined
    // With no dialog open, only a start whose answer was lost is sent again, to end its login.
    if (startKey !== undefined && !screen.queryByRole('dialog') && !startKeys.has(startKey)) {
      broken.push('a new start sent with no dialog open')
    }
    if (startKey !== undefined) {
      startKeys.add(startKey)
    }
    if (sent.body.action === 'start' && spent.has(String(sent.body.idempotency_key))) {
      broken.push('a start sent again after the server said it can never answer')
    }
    out.push(sent)

    return sent.answer.promise
  })

  const LOSSES = ['lost-before', 'lost-after', 'lost-unkept'] as const
  // Refusals that reach no guest: the worker is running another Codex command, or the API
  // couldn't read the request's receipt (`credentialReceipt` in
  // intake-server/src/agents/credentials/credential-receipt.service.ts).
  const REFUSALS = ['busy', 'unavailable'] as const

  /**
   * A request still out is answered, or its answer is lost: before it reached the server, after
   * the server kept its answer, or (`lost-unkept`) after the guest acted on it and before the API
   * kept a receipt, so the same key can never answer. Usually the oldest request, sometimes
   * another, since a release and a poll travel separately.
   */
  async function answer(
    how = pick(['answer', 'answer', 'answer', 'answer', ...LOSSES, ...REFUSALS] as const),
  ) {
    const index = random() < 0.25 ? Math.floor(random() * out.length) : 0
    const [next] = out.splice(index, 1)
    if (!next) {
      return
    }
    const subject = next.path === RELEASE ? 'release' : (next.body.action ?? 'poll')
    log.push(`${how} ${String(subject)}`)
    const known = vm.pendingLogin
    if (how === 'lost-before') {
      noteLost(next, known)
      next.answer.reject(new TypeError('network_failed'))

      return
    }
    if (how === 'unavailable') {
      noteLost(next, known)
      next.answer.resolve(apiError('credential_unavailable', 503))

      return
    }
    const key = String(next.body.idempotency_key)
    // A resend the server answers from its receipt keeps that receipt, whatever happens to it.
    const replay = vm.answered(key)
    // A release is the API's own write, which no worker runs.
    const free = how === 'busy' && next.path !== RELEASE ? vm.occupy('codex') : undefined
    const response = serve(next)
    free?.()
    if (how === 'lost-unkept' && next.path === CODEX_HOLDS && !replay) {
      vm.loseAnswer(key)
      const started = next.body.action === 'start' ? vm.pendingLogin : undefined
      if (started !== undefined && started !== known) {
        unreachable.add(started)
      }
    }
    if (how !== 'answer' && how !== 'busy') {
      noteLost(next, known ?? vm.pendingLogin)
      next.answer.reject(new TypeError('network_failed'))

      return
    }
    // A busy worker's refusal of a poll or cancel reached no guest, and the dialog is to send
    // it again: its login is not excused. Any other refusal leaves the login as it was.
    const owed = how === 'busy' && next.body.action !== 'start'
    if (!response.ok && !owed) {
      noteLost(next, known)
    }
    const body: unknown = await response.clone().json()
    noteTold(next, response, body as Record<string, unknown>)
    next.answer.resolve(response)
  }

  /** What an answer the dialog received told it. */
  function noteTold(sent: Sent, response: Response, body: Record<string, unknown>) {
    if (sent.body.action === 'start' && response.ok) {
      told.add(String(body.login_id))
    }
    if (sent.body.action === 'start' && body.code === 'credential_command_dispatched') {
      spent.add(String(sent.body.idempotency_key))
    }
    if (sent.path === CODEX_HOLD_STATUS && body.state === 'held') {
      toldHeld.add((body.hold as CredentialHoldDto).hold_id)
    }
  }

  /** A lost request leaves the login it was about for the guest to end by itself. */
  function noteLost(sent: Sent, pendingLogin: string | undefined) {
    const login = sent.body.login_id === undefined ? pendingLogin : String(sent.body.login_id)
    if (login !== undefined) {
      lost.add(login)
      if (sent.body.action !== 'start') {
        lostEnding.add(login)
      }
    }
    if (sent.path === RELEASE) {
      lostReleases.add(String(sent.body.hold_id))
    }
  }

  function operator(does: 'approved' | 'declined') {
    if (vm.operator(does)) {
      log.push(does)
    }
  }

  function press(name: string) {
    const button = screen.queryByRole('button', { name })
    if (button) {
      log.push(`press ${name}`)
      fireEvent.click(button)
    }
  }

  function Harness() {
    const [open, setOpen] = useState(true)
    if (!open) {
      return <button onClick={() => setOpen(true)}>Open</button>
    }

    return (
      <ChatGPTSignInDialog
        client={credentialClient((...request) => send(...request))}
        saved
        inDraft={null}
        onUse={(signIn) => {
          used = signIn
          setOpen(false)
        }}
        onClose={() => setOpen(false)}
      />
    )
  }

  async function settle(ms = 0) {
    await act(() => vi.advanceTimersByTimeAsync(ms))
    await act(() => vi.advanceTimersByTimeAsync(0))
  }

  function check() {
    const where = `seed ${seed}: ${log.join(' → ')}`
    expect(broken, where).toEqual([])
    if (used) {
      expect(
        vm.holdState(used.hold_id),
        `handed over a sign-in the server doesn’t hold; ${where}`,
      ).toBe('held')
    }
  }

  render(<Harness />)
  let reached = 0
  try {
    await settle()
    // A handed-over sign-in ends the run: the page's draft owns it from there.
    for (let step = 0; step < steps && !used; step += 1) {
      reached = step + 1
      const event = pick<() => Promise<void> | void>([
        () => answer(),
        () => answer(),
        () => answer(),
        () => operator('approved'),
        () => operator('approved'),
        () => operator('declined'),
        () => press('Cancel sign-in'),
        () => press('Cancel sign-in'),
        // Twice as likely, so a start often follows a cancel whose requests are still out.
        () => press('Get a new code'),
        () => press('Get a new code'),
        () => press('Check again'),
        () => press('Use this sign-in'),
        () => press('Use this sign-in'),
        () => press('Close'),
        // Reopened while the closed dialog's requests may still be out or queued.
        () => press('Open'),
        () => press('Open'),
      ])
      await event()
      await settle(random() < 0.5 ? POLL_MS : 0)
      check()
    }
    press('Close')
    await settle()
    for (let rounds = 0; rounds < 12; rounds += 1) {
      while (out.length > 0) {
        await answer('answer')
        await settle()
      }
      await settle(POLL_MS)
    }
    check()
    const where = `seed ${seed}: ${log.join(' → ')}`
    for (const hold of toldHeld) {
      if (hold !== used?.hold_id && !lostReleases.has(hold)) {
        expect(vm.holdState(hold), `left sign-in ${hold} held; ${where}`).toBe('released')
      }
    }
    const left = vm.pendingLogin
    if (left !== undefined && told.has(left)) {
      expect(lost.has(left), `left login ${left} pending; ${where}`).toBe(true)
    }
  } catch (caught) {
    throw new Error(`seed ${seed}: ${log.join(' → ')}`, { cause: caught })
  } finally {
    cleanup()
    await vi.advanceTimersByTimeAsync(0)
  }

  return reached
}

test('random sequences of polls, approvals, lost answers, cancels and closing keep the dialog’s rules', async () => {
  const seeds = runs('frontend/chatgpt-sign-in')
  const executed = executedTuples('frontend/chatgpt-sign-in', 'default')
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      executed.add(seed, await run(seed, 18))
    }
  } finally {
    executed.report()
  }
}, 120_000)
