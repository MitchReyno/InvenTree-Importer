import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { useState } from 'react'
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
  holdId,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { ChatGPTSignInDialog } from './ChatGPTSignInDialog'
import { POLL_MS, resetCodexQueue } from './useChatGPTSignIn'

/*
 * Five rules, checked over random sequences of polls, approvals, declines, lost answers, Cancel
 * sign-in, new codes, Use and closing:
 *
 * 1. The dialog polls and cancels only logins it was told it started.
 * 2. The sign-in it hands over is one the server holds, and it never releases that one.
 * 3. Once it has closed and every answer has landed, each sign-in it was told is held is the one
 *    handed over or has been released.
 * 4. It then leaves no login pending that it was told of, unless a request about that login was
 *    lost, in which case the guest ends the login when its code expires.
 * 5. It never asks for a start the guest refuses for a login of its own that it has not yet
 *    ended, unless a poll or cancel of that login was lost. A lost start is no excuse: the same
 *    start is sent again and finds its login.
 * 6. It sends a start only while a dialog is open.
 * 7. It never releases a sign-in twice, unless the first release's answer was lost.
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
  // The guest's one pending login (`CodexLogin.pending` in
  // intake-server/src/agents/shared-vm/credentials/codex-login.ts) and what the operator did
  // with its code in ChatGPT.
  let pending: { login: number; operator: 'waiting' | 'approved' | 'declined' } | undefined
  // The version each completed login became (`completedVersion`, same file), which is the id of
  // the hold the server records for it (`rememberSignIn` in credential-holds.service.ts).
  const completed = new Map<number, number>()
  // The acknowledgement kept for each start's key, which a resend of that key is answered with
  // (`mutateCredential` in intake-server/src/agents/credentials/credential-commands.service.ts).
  const startedByKey = new Map<string, number>()
  const holds = new Map<number, 'held' | 'released'>()
  let logins = 0
  const told = new Set<number>()
  const toldHeld = new Set<number>()
  const lost = new Set<number>()
  // Logins a poll or cancel was lost for, which the dialog can't know it ended.
  const lostEnding = new Set<number>()
  let used: CredentialHoldDto | undefined

  const loginOf = (body: Record<string, unknown>) => Number(String(body.login_id ?? '').slice(-12))

  /** The server's answer to one request, with its effect, as the hold routes give it. */
  function serve({ path, body }: Sent): Response {
    if (path === RELEASE) {
      const hold = Number.parseInt(String(body.hold_id), 16)
      // `releaseCredential`: only a live hold is released.
      if (holds.get(hold) === 'released' && !lostReleases.has(hold)) {
        broken.push(`released sign-in ${hold} twice`)
      }
      if (holds.get(hold) !== 'held') {
        return apiError('credential_hold_unavailable', 409)
      }
      holds.set(hold, 'released')

      return apiJson({ hold_id: body.hold_id, released: true })
    }
    const login = loginOf(body)
    if (path === CODEX_HOLD_STATUS) {
      const version = completed.get(login)
      if (version !== undefined) {
        // `rememberSignIn`: a late poll never brings a released hold back.
        return holds.get(version) === 'held'
          ? codexHeld(version)
          : apiError('credential_hold_unavailable', 409)
      }
      if (!pending) {
        // `perform`: no login is pending, which the poll route answers as disconnected.
        return codexEnded('disconnected')
      }
      if (pending.login !== login) {
        // `performPending`: another login's poll is refused.
        return apiError('credential_unavailable', 503)
      }
      if (pending.operator === 'waiting') {
        return codexPending(login)
      }
      const approved = pending.operator === 'approved'
      pending = undefined
      if (!approved) {
        return codexEnded('denied')
      }
      completed.set(login, login)
      holds.set(login, 'held')

      return codexHeld(login)
    }
    if (body.action === 'cancel') {
      if (pending && pending.login !== login) {
        return apiError('credential_unavailable', 503)
      }
      // `codexAcknowledgement`: a cancel that finds no login has what it asked for.
      pending = undefined

      return apiJson({ state: 'disconnected', login_id: body.login_id })
    }
    const key = String(body.idempotency_key)
    const earlier = startedByKey.get(key)
    if (earlier !== undefined) {
      return codexStarted(earlier)
    }
    if (pending) {
      // `performPending`: a start while a login is pending is refused.
      if (!lostEnding.has(pending.login)) {
        broken.push(`a start refused for its own login ${pending.login}`)
      }

      return apiError('credential_unavailable', 503)
    }
    logins += 1
    pending = { login: logins, operator: 'waiting' }
    startedByKey.set(key, logins)

    return codexStarted(logins)
  }

  const send = vi.fn<typeof fetch>((...request) => {
    const [call] = sentCalls({ mock: { calls: [request] } })
    const sent: Sent = {
      path: call?.path ?? '',
      body: call?.body ?? {},
      answer: deferred<Response>(),
    }
    const named = sent.path === RELEASE ? undefined : sent.body.login_id
    if (named !== undefined && !told.has(loginOf(sent.body))) {
      broken.push(`request for login ${loginOf(sent.body)} it was never told of`)
    }
    if (sent.path === RELEASE && used?.hold_id === sent.body.hold_id) {
      broken.push('released the sign-in it handed over')
    }
    if (sent.body.action === 'start' && !screen.queryByRole('dialog')) {
      broken.push('a start sent with no dialog open')
    }
    out.push(sent)

    return sent.answer.promise
  })

  /**
   * A request still out is answered, or its answer is lost before or after it applied: usually
   * the oldest, sometimes another, since a release and a poll travel separately.
   */
  function answer(
    how = pick(['answer', 'answer', 'answer', 'lost-before', 'lost-after'] as const),
  ) {
    const index = random() < 0.25 ? Math.floor(random() * out.length) : 0
    const [next] = out.splice(index, 1)
    if (!next) {
      return
    }
    const subject = next.path === RELEASE ? 'release' : (next.body.action ?? 'poll')
    log.push(`${how} ${String(subject)}`)
    const known = pending?.login
    if (how === 'lost-before') {
      noteLost(next, known)
      next.answer.reject(new TypeError('network_failed'))

      return
    }
    const response = serve(next)
    if (how === 'lost-after') {
      noteLost(next, known ?? pending?.login)
      next.answer.reject(new TypeError('network_failed'))

      return
    }
    if (next.path === CODEX_HOLDS && next.body.action === 'start' && response.ok) {
      told.add(startedByKey.get(String(next.body.idempotency_key)) ?? logins)
    }
    if (next.path === CODEX_HOLD_STATUS && completed.has(loginOf(next.body)) && response.ok) {
      toldHeld.add(completed.get(loginOf(next.body))!)
    }
    next.answer.resolve(response)
  }

  /** A lost request leaves the login it was about for the guest to end by itself. */
  function noteLost(sent: Sent, pendingLogin: number | undefined) {
    const login = sent.body.login_id === undefined ? pendingLogin : loginOf(sent.body)
    if (login !== undefined) {
      lost.add(login)
      if (sent.body.action !== 'start') {
        lostEnding.add(login)
      }
    }
    if (sent.path === RELEASE) {
      lostReleases.add(Number.parseInt(String(sent.body.hold_id), 16))
    }
  }

  const lostReleases = new Set<number>()

  function operator(does: 'approved' | 'declined') {
    if (pending?.operator === 'waiting') {
      log.push(does)
      pending.operator = does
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
      const hold = Number.parseInt(used.hold_id, 16)
      expect(holds.get(hold), `handed over a sign-in the server doesn’t hold; ${where}`).toBe(
        'held',
      )
    }
  }

  render(<Harness />)
  let reached = 0
  try {
    await settle()
    // A handed-over sign-in ends the run: the page's draft owns it from there.
    for (let step = 0; step < steps && !used; step += 1) {
      reached = step + 1
      const event = pick([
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
      event()
      await settle(random() < 0.5 ? POLL_MS : 0)
      check()
    }
    press('Close')
    await settle()
    for (let rounds = 0; rounds < 12; rounds += 1) {
      while (out.length > 0) {
        answer('answer')
        await settle()
      }
      await settle(POLL_MS)
    }
    check()
    const where = `seed ${seed}: ${log.join(' → ')}`
    for (const hold of toldHeld) {
      if (holdId(hold) !== used?.hold_id && !lostReleases.has(hold)) {
        expect(holds.get(hold), `left sign-in ${hold} held; ${where}`).toBe('released')
      }
    }
    if (pending && told.has(pending.login)) {
      expect(lost.has(pending.login), `left login ${pending.login} pending; ${where}`).toBe(true)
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
