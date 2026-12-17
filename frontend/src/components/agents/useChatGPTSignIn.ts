import { useEffect, useRef, useState } from 'react'
import type { CodexHoldStatusDto, CredentialHoldDto } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { classifyCredentialFailure, notSentReason, refusalReason } from './credential-failure'
import { releaseHold } from './credential-release'

type AgentsClient = ReturnType<typeof agentsClient>

export const POLL_MS = 3000

/** The only page the device code is entered on; an answer naming another is not used. */
export const DEVICE_URL = 'https://auth.openai.com/codex/device'

/** How often, and how many times, a call the worker refused as busy is sent again. */
export const BUSY_RETRY_MS = 2000
export const BUSY_RETRIES = 15

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function refusedBusy(error: unknown) {
  const failure = classifyCredentialFailure(error)

  return failure.kind === 'refused' && failure.code === 'credential_busy'
}

/**
 * Sends a call again while the worker refuses it as busy with another Codex command and the
 * dialog still wants it: such a refusal reached no guest. Any other outcome is the call's own.
 */
async function whenFree<T>(call: () => Promise<T>, wanted: () => boolean): Promise<T> {
  for (let retries = 0; ; retries += 1) {
    try {
      return await call()
    } catch (error) {
      if (!refusedBusy(error) || retries === BUSY_RETRIES) {
        throw error
      }
      await wait(BUSY_RETRY_MS)
      if (!wanted()) {
        throw error
      }
    }
  }
}

/** How long a new start waits for an earlier one's answer. */
export const START_WAIT_MS = 30_000

// The start still out, whichever dialog sent it. The guest replaces the pending login with each
// start it receives, so a start sent before an earlier one answered could be overtaken by it and
// lose its login to a dialog that has closed.
let startOut: Promise<unknown> | null = null

/** Forgets a start left unanswered, between tests. */
export function forgetStartOut() {
  startOut = null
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
  if (failure.kind === 'unknown' || failure.kind === 'spent') {
    return 'The agent VM didn’t answer. Try again.'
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
 * The ChatGPT device sign-in of one dialog. Opening the dialog starts a login; it shows its code
 * from the status polls and, once ChatGPT confirms the account, offers the sign-in the agent VM
 * holds unsaved. Closing sends one cancel for a login it shows as pending and releases a sign-in
 * it holds but did not hand to the draft. It keeps nothing afterwards: the agent VM replaces a
 * login left pending when the next one starts, and a hold nobody released runs out within the hour.
 */
export function useChatGPTSignIn({ client, inDraft }: Options) {
  const [state, setState] = useState<SignInState>({ phase: 'idle' })
  // The login this dialog shows; an older login's late answers change nothing it shows.
  const shown = useRef<string | null>(null)
  // A start whose answer hasn't come; closing or a newer start leaves its answer unused.
  const starting = useRef<object | null>(null)
  const offered = useRef<string | null>(null)
  const open = useRef(false)
  const latest = useRef({ client, inDraft })
  useEffect(() => {
    latest.current = { client, inDraft }
  })

  /** Releases a hold nobody will use: sent again only while the dialog is open. */
  function release(holdId: string) {
    if (holdId === latest.current.inDraft) {
      return
    }
    void releaseHold(latest.current.client, holdId, () => open.current)
  }

  /** One cancel, whose answer nothing waits for. */
  function sendCancel(loginId: string) {
    const request = {
      action: 'cancel' as const,
      idempotency_key: crypto.randomUUID(),
      login_id: loginId,
    }
    latest.current.client.codexHoldCommand(request).catch(() => undefined)
  }

  // Syncs the agent VM's device sign-in with the dialog: opening starts a login, and closing
  // cancels the login it shows and releases a sign-in it still offers.
  useEffect(() => {
    open.current = true
    void start()

    return () => {
      open.current = false
      starting.current = null
      if (shown.current !== null) {
        sendCancel(shown.current)
        shown.current = null
      }
      if (offered.current !== null) {
        release(offered.current)
        offered.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on open and close; reads refs only
  }, [])

  function sendStart() {
    return latest.current.client.codexHoldCommand({
      action: 'start',
      idempotency_key: crypto.randomUUID(),
    })
  }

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
    // A dialog React mounts twice in development closes the first mount before this runs. An
    // earlier dialog's start is answered first, so this one's login is the one that stands.
    await Promise.resolve()
    if (startOut !== null) {
      // No request times out by itself, so one that never answers is waited for only so long.
      await Promise.race([startOut.catch(() => undefined), wait(START_WAIT_MS)])
    }
    if (starting.current !== mine) {
      return
    }
    let started: Awaited<ReturnType<typeof sendStart>>
    const sending = whenFree(sendStart, () => starting.current === mine)
    startOut = sending
    try {
      started = await sending
    } catch (error) {
      if (startOut === sending) {
        startOut = null
      }
      if (starting.current === mine) {
        starting.current = null
        setState({ phase: 'ended', text: failureText(error) })
      }

      return
    }
    if (startOut === sending) {
      startOut = null
    }
    if (starting.current !== mine) {
      // Closed meanwhile: nobody saw its code, and the next start replaces its login.
      return
    }
    starting.current = null
    if (started.state !== 'pending') {
      setState({ phase: 'ended', text: 'The agent VM didn’t start a sign-in. Try again.' })

      return
    }
    if (started.verification_url !== DEVICE_URL) {
      sendCancel(started.login_id)
      setState({
        phase: 'ended',
        text: 'The agent VM named an unexpected sign-in page, so the sign-in was cancelled.',
      })

      return
    }
    shown.current = started.login_id
    setState({ phase: 'pending', loginId: started.login_id, polling: true })
  }

  /** One status poll of the shown login. */
  async function poll(loginId: string) {
    let status: CodexHoldStatusDto
    try {
      status = await latest.current.client.codexHoldStatus({
        idempotency_key: crypto.randomUUID(),
        login_id: loginId,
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

      return
    }
    if (shown.current !== loginId) {
      // Closed or cancelled while the poll was out: a sign-in it completed has no other owner.
      if (status.state === 'held') {
        release(status.hold.hold_id)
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

  /** Cancels the shown login; a sign-in a poll still out completes is released when it answers. */
  function cancel() {
    if (shown.current === null) {
      return
    }
    sendCancel(shown.current)
    shown.current = null
    setState({ phase: 'ended', text: 'Stopped waiting for that sign-in.' })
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
