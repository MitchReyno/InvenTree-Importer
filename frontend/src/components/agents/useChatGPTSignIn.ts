import { useEffect, useRef, useState } from 'react'
import type { CodexHoldStatusDto, CredentialHoldDto } from '@invimport/contracts'
import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'
import {
  classifyCredentialFailure,
  keepsRequestKey,
  notSentReason,
  refusalReason,
} from './credential-failure'
import { releaseHold } from './credential-release'

type AgentsClient = ReturnType<typeof agentsClient>

export const POLL_MS = 3000

/** The only page the device code is entered on; an answer naming another is not used. */
export const DEVICE_URL = 'https://auth.openai.com/codex/device'

/**
 * The guest's Codex takes one action at a time and refuses a start while a login is pending, so
 * every dialog shares one queue. It outlives the dialog, because a closing dialog's final poll
 * and cancel run after it has gone, as one entry; a reopened dialog's start waits for them.
 * An entry decides whether it is still wanted when its turn comes, not when it was queued: a
 * start or poll of a dialog since closed sends nothing. Only an ending releases or cancels.
 */
let codexQueue: Promise<unknown> = Promise.resolve()

/**
 * The key of a start that got no answer. The next start sends it again, so a login the guest did
 * start is found instead of blocking every new one until its code expires. It is kept until an
 * answer settles it (`keepsRequestKey`). A key the API says can never answer is not kept: its
 * login, if any, is the guest's to end when its code expires.
 */
let unansweredStart: string | null = null

/** How often, and how many times, a call the worker refused as busy is sent again. */
export const BUSY_RETRY_MS = 2000
export const BUSY_RETRIES = 15
/** How many times a cancel that may not have been taken is sent again, as the same request. */
export const CANCEL_RETRIES = 3

const SERVER_FAILED = 500

/** Whether a failed cancel may have left the login pending: no answer came, or the server failed. */
function mayBePending(error: unknown) {
  const failure = classifyCredentialFailure(error)
  if (failure.kind === 'not_sent' || failure.kind === 'boundary') {
    return false
  }

  return !(error instanceof IntakeRequestError) || error.status >= SERVER_FAILED
}

/** How many times a start still running on the server is asked for again: its 90 s budget. */
export const RUNNING_RETRIES = 45

function stillRunning(error: unknown) {
  return error instanceof IntakeRequestError && error.code === 'credential_command_in_progress'
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * A login whose ending isn't confirmed: its cancel was refused or got no answer, or the worker
 * stayed busy for the whole wait. The guest may still have it pending and refuses a start while
 * it does, so the next start ends it first.
 */
let unended: string | null = null

/** Starts a dialog has queued and not yet sent; one of them sends an unanswered start again. */
let startsQueued = 0

/** Gives tests a fresh queue, so a call one test leaves pending can't hold up the next. */
export function resetCodexQueue() {
  codexQueue = Promise.resolve()
  unansweredStart = null
  unended = null
  startsQueued = 0
}

function refusedBusy(error: unknown) {
  const failure = classifyCredentialFailure(error)

  return failure.kind === 'refused' && failure.code === 'credential_busy'
}

/**
 * Sends a call again while the worker refuses it as busy with another Codex command: such a
 * refusal reached no guest, so the call is still owed. Any other outcome is the call's own.
 */
async function whenFree<T>(call: () => Promise<T>): Promise<T> {
  for (let retries = 0; ; retries += 1) {
    try {
      return await call()
    } catch (error) {
      if (!refusedBusy(error) || retries === BUSY_RETRIES) {
        throw error
      }
      await wait(BUSY_RETRY_MS)
    }
  }
}

function queued<T>(call: () => Promise<T>): Promise<T> {
  const result = codexQueue.then(call, call)
  codexQueue = result.catch(() => undefined)

  return result
}

export type SignInState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  /** A code is out. `problem` says why the last poll didn't answer; polling waits for Check again. */
  | { phase: 'pending'; loginId: string; userCode?: string; problem?: string; polling: boolean }
  | { phase: 'held'; hold: CredentialHoldDto }
  /** The sign-in ended without an account: declined, expired, cancelled or never started. */
  | { phase: 'ended'; text: string }

function failureText(error: unknown) {
  const failure = classifyCredentialFailure(error)
  if (failure.kind === 'not_sent') {
    return notSentReason(failure.block, 'sign-ins')
  }
  if (failure.kind === 'boundary') {
    return 'Intake’s database was restored during the sign-in. Once the restored data loads, start again.'
  }
  if (failure.kind === 'unknown') {
    return 'The agent VM didn’t answer. Try again.'
  }
  if (failure.kind === 'spent') {
    return 'The agent VM’s answer to an earlier start was lost, so it may still be waiting on a sign-in. A new one can start once that runs out, within 15 minutes.'
  }
  if (failure.code === 'credential_hold_limit') {
    return 'Too many sign-ins are waiting to be saved. Save or discard the page’s changes, or try again within the hour.'
  }
  if (failure.code === 'codex_sign_in_expired') {
    return 'An earlier sign-in had expired and was cleared. Start again.'
  }

  return refusalReason(failure.code)
}

type Options = {
  client: AgentsClient
  /** A hold the draft already uses, which this dialog never releases. */
  inDraft: string | null
}

/**
 * The ChatGPT device sign-in of one dialog. Opening the dialog starts a login; it shows its code from the
 * status polls and, once ChatGPT confirms the account, offers the sign-in the agent VM holds
 * unsaved. It polls and cancels only the login it started; closing makes one final poll, cancels a
 * login still pending and releases a sign-in it holds but did not hand to the draft.
 */
export function useChatGPTSignIn({ client, inDraft }: Options) {
  const [state, setState] = useState<SignInState>({ phase: 'idle' })
  // The login this dialog shows; an older login's late answers are for no one.
  const shown = useRef<string | null>(null)
  // A start whose answer hasn't come; closing or a newer start leaves its login to be cancelled.
  const starting = useRef<object | null>(null)
  const offered = useRef<string | null>(null)
  // Sign-ins a poll found held after its login stopped being shown, for that login's ending.
  const heldUnseen = useRef(new Map<string, string>())
  const latest = useRef({ client, inDraft })
  useEffect(() => {
    latest.current = { client, inDraft }
  })

  function release(holdId: string) {
    if (holdId === latest.current.inDraft) {
      return
    }
    void releaseHold(latest.current.client, holdId)
  }

  function readStatus(loginId: string) {
    return latest.current.client.codexHoldStatus({
      idempotency_key: crypto.randomUUID(),
      login_id: loginId,
    })
  }

  /** Whether a login is known to be over; a sign-in found held on the way is released. */
  async function knownEnded(loginId: string) {
    const now = await lastStatus(loginId)
    if (now === null || now === 'busy' || now.state === 'pending') {
      return false
    }
    if (now.state === 'held') {
      release(now.hold.hold_id)
    }

    return true
  }

  /**
   * Sends a cancel until it is taken: again while the worker is busy, and a few times more when
   * it got no answer or the server failed, which may have left the login pending. Those go as
   * the same request, until the server says that request's key is spent: then a poll says whether
   * the login ended, and one still pending gets a new cancel.
   */
  async function sendCancel(loginId: string) {
    let key = crypto.randomUUID()
    for (let retries = 0; ; retries += 1) {
      const request = { action: 'cancel' as const, idempotency_key: key, login_id: loginId }
      try {
        await whenFree(() => latest.current.client.codexHoldCommand(request))

        return
      } catch (error) {
        if (retries === CANCEL_RETRIES) {
          throw error
        }
        if (classifyCredentialFailure(error).kind === 'spent') {
          if (await knownEnded(loginId)) {
            return
          }
          key = crypto.randomUUID()
        } else if (!mayBePending(error)) {
          throw error
        }
        await wait(BUSY_RETRY_MS)
      }
    }
  }

  /**
   * Cancels a login inside its queue entry, so a start waits for it. One still not confirmed as
   * cancelled is kept for this page's next start to end first.
   */
  async function cancelLogin(loginId: string) {
    try {
      await sendCancel(loginId)
    } catch {
      unended = loginId
    }
  }

  /**
   * Sends a start, as its turn in the queue comes. The key is chosen then, so a start that ran
   * out of time just before is sent again rather than met by its own pending login.
   */
  async function sendStart() {
    const earlier = unansweredStart
    const idempotencyKey = earlier ?? crypto.randomUUID()
    unansweredStart = null
    try {
      return await latest.current.client.codexHoldCommand({
        action: 'start',
        idempotency_key: idempotencyKey,
      })
    } catch (error) {
      if (keepsRequestKey(classifyCredentialFailure(error), earlier !== null)) {
        unansweredStart = idempotencyKey
      }
      throw error
    }
  }

  /** A login's last poll, or null when it got no answer. */
  async function lastStatus(loginId: string): Promise<CodexHoldStatusDto | 'busy' | null> {
    try {
      return await whenFree(() => readStatus(loginId))
    } catch (error) {
      return refusedBusy(error) ? 'busy' : null
    }
  }

  /** Ends a login: a sign-in its last poll finds held is released, one still pending cancelled. */
  async function end(loginId: string) {
    const last = await lastStatus(loginId)
    if (last === 'busy') {
      unended = loginId

      return
    }
    const held = last?.state === 'held' ? last.hold.hold_id : heldUnseen.current.get(loginId)
    if (held !== undefined) {
      release(held)

      return
    }
    if (last !== null && last.state !== 'pending') {
      return
    }
    // Still pending, or unknown with no answer.
    // TODO(#974): a sign-in this poll completed, with its answer lost, is held until it expires.
    await cancelLogin(loginId)
  }

  /**
   * Ends the login a start may have begun with its answer lost, once no dialog will send that
   * start again: the same start is sent once more to learn its login, which is then cancelled.
   * A start a later dialog already sent again is left to that dialog.
   */
  async function endUnanswered() {
    for (let retries = 0; unansweredStart !== null && startsQueued === 0; retries += 1) {
      let answer: Awaited<ReturnType<typeof sendStart>>
      try {
        answer = await sendStart()
      } catch (error) {
        // The start itself is still running on the server: its answer comes under the same key.
        if (!stillRunning(error) || retries === RUNNING_RETRIES) {
          return
        }
        await wait(BUSY_RETRY_MS)
        continue
      }
      if (answer.state === 'pending') {
        await cancelLogin(answer.login_id)
      }

      return
    }
  }

  /**
   * Ends a login no dialog shows any more, as one entry in the queue so no start runs between its
   * steps.
   */
  function finish(loginId: string) {
    return queued(() => end(loginId))
  }

  // Syncs the agent VM's device sign-in with the dialog: opening starts a login, and closing ends
  // the login it shows and releases a sign-in it still offers.
  useEffect(() => {
    void start()

    return () => {
      starting.current = null
      if (shown.current !== null) {
        void finish(shown.current)
        shown.current = null
      }
      if (offered.current !== null) {
        release(offered.current)
        offered.current = null
      }
      // After any start already queued, which sends an unanswered one again itself.
      void queued(endUnanswered)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on open and close; reads refs only
  }, [])

  async function start() {
    if (starting.current !== null || shown.current !== null) {
      return
    }
    if (offered.current !== null) {
      release(offered.current)
      offered.current = null
    }
    const mine = {}
    starting.current = mine
    setState({ phase: 'starting' })
    try {
      // One entry in the queue: a login nobody will see is cancelled before the next start runs.
      startsQueued += 1
      const started = await queued(async () => {
        startsQueued -= 1
        if (starting.current !== mine) {
          return null
        }
        if (unended !== null) {
          const left = unended
          unended = null
          await end(left)
          if (starting.current !== mine) {
            // Closed while the earlier login was being ended.
            return null
          }
        }
        const answer = await sendStart()
        const unseen =
          answer.state === 'pending' &&
          (starting.current !== mine || answer.verification_url !== DEVICE_URL)
        if (unseen) {
          await cancelLogin(answer.login_id)
        }

        return answer
      })
      if (started === null || starting.current !== mine) {
        // Closed meanwhile: nobody saw its code.
        return
      }
      starting.current = null
      if (started.state !== 'pending') {
        setState({ phase: 'ended', text: 'The agent VM didn’t start a sign-in. Try again.' })

        return
      }
      if (started.verification_url !== DEVICE_URL) {
        setState({
          phase: 'ended',
          text: 'The agent VM named an unexpected sign-in page, so the sign-in was cancelled.',
        })

        return
      }
      shown.current = started.login_id
      setState({ phase: 'pending', loginId: started.login_id, polling: true })
    } catch (error) {
      if (starting.current !== mine) {
        // Closed while the start was out: nothing else may come to end what it began.
        void queued(endUnanswered)

        return
      }
      starting.current = null
      setState({ phase: 'ended', text: failureText(error) })
    }
  }

  /** One status poll of the shown login, sent and used only while that login is still shown. */
  async function poll(loginId: string) {
    try {
      const status = await queued(() =>
        shown.current === loginId ? readStatus(loginId) : Promise.resolve(null),
      )
      if (status === null) {
        return
      }
      // A login no longer shown is its ending's to release or cancel.
      if (shown.current !== loginId) {
        if (status.state === 'held') {
          heldUnseen.current.set(loginId, status.hold.hold_id)
        }

        return
      }
      if (status.state === 'pending') {
        setState({ phase: 'pending', loginId, userCode: status.user_code, polling: true })

        return
      }
      shown.current = null
      if (status.state === 'held') {
        offered.current = status.hold.hold_id
        setState({ phase: 'held', hold: status.hold })

        return
      }
      setState({
        phase: 'ended',
        text:
          status.state === 'denied'
            ? 'The sign-in was declined, or its code expired.'
            : 'The sign-in ended before ChatGPT confirmed it.',
      })
    } catch (error) {
      if (shown.current !== loginId) {
        return
      }
      setState((current) =>
        current.phase === 'pending' && current.loginId === loginId
          ? { ...current, problem: failureText(error), polling: false }
          : current,
      )
    }
  }

  const pending = state.phase === 'pending' && state.polling ? state : null
  const pendingLogin = pending?.loginId
  // The first poll reads the code at once; later ones wait.
  const delay = pending?.userCode === undefined ? 0 : POLL_MS
  // Syncs a timer with the pending login: each answer schedules the next poll.
  useEffect(() => {
    if (pendingLogin === undefined) {
      return
    }
    const timer = setTimeout(() => void poll(pendingLogin), delay)

    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pending` changes with each answer
  }, [pending])

  /** Polls again after a poll that didn't answer. */
  function checkAgain() {
    setState((current) =>
      current.phase === 'pending' ? { ...current, problem: undefined, polling: true } : current,
    )
  }

  /** Cancels the shown login; a sign-in it completes meanwhile is released. */
  function cancel() {
    if (shown.current === null) {
      return
    }
    void finish(shown.current)
    shown.current = null
    setState({ phase: 'ended', text: 'The sign-in was cancelled.' })
  }

  /** Hands the held sign-in to the draft, which holds it from here on. */
  function take() {
    if (state.phase !== 'held') {
      return null
    }
    offered.current = null

    return state.hold
  }

  return { state, start, checkAgain, cancel, take }
}
