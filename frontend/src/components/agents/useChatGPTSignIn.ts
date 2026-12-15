import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'

import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'

import { useServerScope, useWriteGate } from '#/context'
import { useDraftHandle } from '#/lifecycle/useDraftHandle'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import { serverQueryKey } from '#/queries/scope'

import { classifyCredentialFailure, notSentReason, refusalReason } from './credential-failure'

type AgentsClient = ReturnType<typeof agentsClient>

/** The ChatGPT sign-in as the dialog keeps it. The device code is held apart, never in here. */
type Account = {
  state: 'pending' | 'connected' | 'disconnected' | 'denied'
  loginId?: string
  verificationUrl?: string
}

/** One answer from the VM: the account, and the device code when a status read named one. */
type CodexAnswer = { account: Account; userCode?: string }

export type CodexAction = 'status' | 'start' | 'cancel' | 'disconnect'

export const POLL_MS = 3000

/** The only page the device code is entered on; an answer naming another is not used. */
const DEVICE_URL = 'https://auth.openai.com/codex/device'

/**
 * The guest's Codex takes one action at a time, so every dialog shares one queue. It outlives the
 * dialog, because a closing dialog's final poll and cancel run after it has gone; a reopened
 * dialog's command waits for them.
 */
let codexQueue: Promise<unknown> = Promise.resolve()

/** Gives tests a fresh queue, so a call one test leaves pending can't hold up the next. */
export function resetCodexQueue() {
  codexQueue = Promise.resolve()
}

const FAILED =
  'Couldn’t confirm the sign-in status. Check that the agent VM is running, then check again.'

function refusedMessage(code: string) {
  if (code === 'codex_sign_in_expired') {
    return 'That sign-in had expired, so it was ended. Start again for a new code.'
  }
  if (code === 'codex_already_signed_in') {
    return 'ChatGPT is already signed in. Check again to read its status.'
  }
  return refusalReason(code)
}

/** One opening of the dialog. Once it ends, its queued calls aren't sent and late answers are ignored. */
type Generation = { ended: boolean }

/** What a closing dialog knows of the login to finish: its ID, none, or a start with no answer. */
type LoginToFinish = string | undefined | 'unknown'

/** A call dropped before sending because its generation ended. */
class DroppedCall extends Error {
  constructor() {
    super('codex_call_dropped')
  }
}

/** A start, cancel or disconnect the guest may have acted on before failing. */
class UnconfirmedChange extends Error {
  constructor() {
    super('codex_change_unconfirmed')
  }
}

/** An answer naming a device page other than OpenAI's; it is not shown. */
class UnexpectedAnswer extends Error {
  constructor() {
    super('codex_answer_unexpected')
  }
}

function verifiedUrl(url: string) {
  if (url !== DEVICE_URL) {
    throw new UnexpectedAnswer()
  }
  return url
}

/** Whether the call reached the intake API, which then refused it without changing anything. */
function refusedBeforeEffect(error: unknown) {
  return classifyCredentialFailure(error).kind === 'refused'
}

/** Whether the page's write gate refused the call before it was sent. */
function refusedBeforeSending(error: unknown) {
  return classifyCredentialFailure(error).kind === 'not_sent'
}

/**
 * One call to the intake API's Codex routes. Each call, including each poll, has its own
 * idempotency key, so the VM runs it at most once and a later call is never taken for a replay.
 */
async function callCodex(
  client: AgentsClient,
  action: CodexAction,
  loginId?: string,
): Promise<CodexAnswer> {
  const idempotencyKey = crypto.randomUUID()
  if (action === 'status') {
    // TODO(#496): a failed poll may have promoted an approved login, but counts as a refusal.
    const status = await client.codexSignInStatus(
      loginId === undefined
        ? { idempotency_key: idempotencyKey }
        : { idempotency_key: idempotencyKey, login_id: loginId },
    )
    if (status.state !== 'pending') {
      return { account: { state: status.state } }
    }
    return {
      account: {
        state: 'pending',
        loginId: status.login_id,
        verificationUrl: verifiedUrl(status.verification_url),
      },
      userCode: status.user_code,
    }
  }
  const result = await client
    .codexSignIn(
      action === 'cancel'
        ? { idempotency_key: idempotencyKey, action, login_id: loginId ?? '' }
        : { idempotency_key: idempotencyKey, action },
    )
    .catch((error: unknown) => {
      throw error instanceof IntakeRequestError && error.code === 'credential_unavailable'
        ? new UnconfirmedChange()
        : error
    })
  if (result.state === 'pending') {
    return {
      account: {
        state: 'pending',
        loginId: result.login_id,
        verificationUrl: verifiedUrl(result.verification_url),
      },
    }
  }
  return { account: { state: 'disconnected' } }
}

/** Queues a call; it is sent only if `generation` is still current when its turn comes. */
function queueCall(
  client: () => AgentsClient,
  generation: Generation,
  action: CodexAction,
  loginId?: string,
) {
  const call = codexQueue.then(() => {
    if (generation.ended) {
      throw new DroppedCall()
    }
    return callCodex(client(), action, loginId)
  })
  codexQueue = call.catch(() => undefined)
  return call
}

/**
 * Ending a dialog mid-sign-in: one final poll completes a login already approved, and a login
 * still pending is cancelled, so the provider status never reports it as signing in for good.
 * The login may still be on its way from a start already sent, which is ahead in the queue; a
 * start whose answer was lost is found by a status read, which names a pending login. The calls
 * take one turn of the queue, so the next dialog's first read sees the outcome.
 */
function finishLogin(client: () => AgentsClient, login: Promise<LoginToFinish>) {
  const call = codexQueue.then(async () => {
    let checked = false
    let loginId = await login
    if (loginId === 'unknown') {
      const found = await callCodex(client(), 'status')
      checked = true
      loginId = found.account.state === 'pending' ? found.account.loginId : undefined
    }
    if (!loginId) {
      return checked
    }
    const final = await callCodex(client(), 'status', loginId)
    if (final.account.state === 'pending') {
      // TODO(#403): may cancel another tab's pending login, not one this dialog started.
      await callCodex(client(), 'cancel', loginId)
    }
    return true
  })
  codexQueue = call.catch(() => undefined)
  return call
}

/** The login a start will name: none if the start was never sent, unknown if it got no answer. */
function startedLogin(start: Promise<CodexAnswer>): Promise<LoginToFinish> {
  return start.then(
    (next) => (next.account.state === 'pending' ? next.account.loginId : undefined),
    (error: unknown) =>
      error instanceof DroppedCall || refusedBeforeSending(error) || refusedBeforeEffect(error)
        ? undefined
        : 'unknown',
  )
}

type Options = {
  /** A closed dialog started a final poll or cancellation whose outcome is still unknown. */
  cleanupUnconfirmed: RefObject<boolean>
  /** The intake API's agent routes, through the page's write gate. */
  client: AgentsClient
  /** The VM confirmed the ChatGPT account after a sign-in: the dialog closes by itself. */
  onConfirmed: () => void
  /**
   * The sign-in may have changed, for the VM's status to report. For a disconnect the VM
   * confirmed, answering false says the model list couldn't be marked as out of date.
   */
  onChanged: () => void | Promise<boolean | void>
}

/**
 * The ChatGPT sign-in dialog's state, command queue and sign-in poll. Opening the dialog reads
 * the sign-in status through the intake API. Closing it ends its generation: queued calls aren't
 * sent, the poll stops and late answers are ignored.
 */
export function useChatGPTSignIn({ client, onConfirmed, onChanged, cleanupUnconfirmed }: Options) {
  const gate = useWriteGate()
  const ownerEpoch = useMemo(() => gate?.epoch(), [gate])
  // Calls go through the newest client, so a refreshed bootstrap never ends this sign-in.
  const clientRef = useRef(client)
  const currentClient = useRef(() => clientRef.current).current
  const draft = useDraftHandle()
  const nextOpId = useRef(0)
  const inFlightOps = useRef(new Set<number>())
  const unconfirmedOps = useRef(new Set<number>())
  const [hasPending, setHasPending] = useState(false)
  const [hasUnconfirmed, setHasUnconfirmed] = useState(false)
  const generation = useRef<Generation>({ ended: false })

  const syncPending = () => {
    const pending =
      inFlightOps.current.size > 0 ||
      unconfirmedOps.current.size > 0 ||
      pendingLogin.current !== undefined ||
      startUnconfirmed.current
    draft.set(pending)
    setHasPending(pending)
    setHasUnconfirmed(unconfirmedOps.current.size > 0)
  }

  const beginOp = () => {
    const opId = ++nextOpId.current
    inFlightOps.current.add(opId)
    syncPending()
    return opId
  }

  const isRetiredByHistory = () => {
    const { gate: latestGate, ownerEpoch: mountEpoch } = ownerRef.current
    return (
      latestGate !== undefined &&
      (isBoundaryBlock(latestGate.blocked()) || latestGate.epoch() !== mountEpoch)
    )
  }

  const finishTrackedOp = (
    opId: number,
    mine: Generation,
    outcome: { ok: true } | { ok: false; error: unknown },
  ) => {
    inFlightOps.current.delete(opId)
    const retiredByHistory = isRetiredByHistory()
    if (outcome.ok) {
      if (mine.ended && retiredByHistory) {
        unconfirmedOps.current.add(opId)
      }
      syncPending()
      return { preDispatchBlocked: false }
    }
    const { error } = outcome
    if (refusedBeforeSending(error)) {
      if (retiredByHistory && cleanupUnconfirmed.current) {
        unconfirmedOps.current.add(opId)
      }
      syncPending()
      return { preDispatchBlocked: true }
    }
    const sent = !(error instanceof DroppedCall)
    if (sent && !refusedBeforeEffect(error)) {
      unconfirmedOps.current.add(opId)
    }
    syncPending()
    return { preDispatchBlocked: false }
  }

  // The login a closing dialog must finish or cancel, or a start whose answer will name it.
  const pendingLogin = useRef<string | undefined>(undefined)
  const startCall = useRef<Promise<CodexAnswer> | undefined>(undefined)
  // A start that got no answer may have made a login only a status read can name.
  const startUnconfirmed = useRef(false)
  const callbacks = useRef({ onConfirmed, onChanged })
  const ownerRef = useRef({ gate, ownerEpoch })
  useLayoutEffect(() => {
    clientRef.current = client
    callbacks.current = { onConfirmed, onChanged }
    ownerRef.current = { gate, ownerEpoch }
  })
  const scope = useServerScope()
  // Each mount starts its own polls; this keeps an earlier mount's entry out of the key.
  const mount = useId()
  const [epoch, setEpoch] = useState(0)
  const [account, setAccount] = useState<Account>()
  // The device code on screen, for the login it belongs to. Only the dialog holds it.
  const [deviceCode, setDeviceCode] = useState<{ loginId: string; code: string }>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(true)
  // A disconnect the VM confirmed whose model list the server couldn't mark as out of date.
  const [listNotMarked, setListNotMarked] = useState(false)
  // A confirmed disconnect whose effects, such as the model list marked stale, are being recorded.
  const [recording, setRecording] = useState(false)
  // A status call can end the login, so a replayed poll adopts the call still running for it.
  const statusCall = useRef<{ id: string; call: Promise<Account> } | null>(null)
  const polling = account?.state === 'pending'
  const codeKnown = polling && deviceCode?.loginId === account.loginId
  const status = useQuery({
    // Neither the seed nor a poll's result holds the device code, so the cache never has it.
    gcTime: 0,
    queryKey: serverQueryKey(scope, 'codex-login', mount, String(epoch), account?.loginId ?? ''),
    queryFn: () => pollStatus(`${epoch}:${account?.loginId ?? ''}`, account?.loginId),
    // A failed or finished poll disables itself rather than relying on the interval alone. No
    // poll is queued behind a command.
    enabled: (query) =>
      polling && !busy && query.state.status !== 'error' && query.state.data?.state === 'pending',
    initialData: account,
    // A start names no code, so its login is read at once for one; otherwise the next poll waits.
    initialDataUpdatedAt: codeKnown ? Date.now : 0,
    staleTime: POLL_MS,
    retry: false,
    refetchInterval: (query) =>
      query.state.status === 'error' || query.state.data?.state !== 'pending' ? false : POLL_MS,
    // The login completes on the OpenAI tab, so polling continues while this one is hidden.
    refetchIntervalInBackground: true,
    // A status call can complete or end the login, so only this dialog's cadence sends one.
    meta: { liveReconcile: false },
  })

  // The dialog is open while mounted: it reads the sign-in status. Closing ends its generation and
  // finishes or cancels a login still pending with one final poll, unless this mount's history ended.
  useEffect(() => {
    const generations = generation
    generations.current = { ended: false }
    const onUnmount = latestRetire
    void latestRequest.current('status', undefined, true)
    return () => {
      onUnmount.current(true)
    }
  }, [])

  /** Ends the dialog's generation. A login it started is finished or cancelled, ahead of anything a reopened dialog sends. */
  function retire(unmounting = false) {
    const ending = generation.current
    const opDraft = draft.capture()
    const loginId = pendingLogin.current
    const started = startCall.current
    const unconfirmed = startUnconfirmed.current
    pendingLogin.current = undefined
    startCall.current = undefined
    startUnconfirmed.current = false
    const { gate: ownerGate, ownerEpoch: mountEpoch } = ownerRef.current
    const historyRetired =
      ownerGate !== undefined &&
      (ownerGate.epoch() !== mountEpoch || isBoundaryBlock(ownerGate.blocked()))
    if (historyRetired && (loginId || started || unconfirmed)) {
      unconfirmedOps.current.add(++nextOpId.current)
    } else if (!historyRetired) {
      let outstanding: Promise<LoginToFinish> | undefined
      if (loginId) {
        outstanding = Promise.resolve(loginId)
      } else if (started) {
        outstanding = startedLogin(started)
      } else if (unconfirmed) {
        outstanding = Promise.resolve('unknown')
      }
      if (outstanding) {
        cleanupUnconfirmed.current = true
        void callbacks.current.onChanged()
        const cleanupOpId = ++nextOpId.current
        inFlightOps.current.add(cleanupOpId)
        if (!unmounting) {
          syncPending()
        }
        void finishLogin(currentClient, outstanding)
          .then(
            (checked) => {
              if (!isRetiredByHistory()) {
                cleanupUnconfirmed.current = false
              }
              if (opDraft?.isRetired()) {
                return
              }
              inFlightOps.current.delete(cleanupOpId)
              if (isRetiredByHistory()) {
                if (checked) {
                  unconfirmedOps.current.add(cleanupOpId)
                }
              } else if (checked) {
                unconfirmedOps.current.clear()
              }
              syncPending()
            },
            (error: unknown) => {
              if (opDraft?.isRetired()) {
                return
              }
              inFlightOps.current.delete(cleanupOpId)
              const sent = !(error instanceof DroppedCall)
              if (sent && !refusedBeforeEffect(error) && !refusedBeforeSending(error)) {
                unconfirmedOps.current.add(cleanupOpId)
              }
              syncPending()
            },
          )
          .finally(() => {
            inFlightOps.current.delete(cleanupOpId)
            const latest = ownerRef.current
            if (
              !latest.gate ||
              (latest.gate.epoch() === latest.ownerEpoch && !latest.gate.boundary())
            ) {
              void callbacks.current.onChanged()
            }
          })
      }
    }
    ending.ended = true
  }

  // Commands wait for this login's poll, which can end the login.
  const blocked = busy || status.isFetching
  const pollFailed = polling && status.isError
  const shownAccount = pollFailed ? undefined : polling ? status.data : account
  const shown =
    shownAccount === undefined
      ? undefined
      : {
          ...shownAccount,
          userCode:
            shownAccount.state === 'pending' && deviceCode?.loginId === shownAccount.loginId
              ? deviceCode?.code
              : undefined,
        }
  const shownMessage = pollFailed ? FAILED : message

  function pollStatus(id: string, loginId?: string) {
    if (statusCall.current?.id === id) {
      return statusCall.current.call
    }
    const mine = generation.current
    const opDraft = draft.capture()
    const opId = beginOp()
    const call = queueCall(currentClient, mine, 'status', loginId).then(
      (next) => {
        if (opDraft?.isRetired()) {
          return next.account
        }
        finishTrackedOp(opId, mine, { ok: true })
        if (!mine.ended) {
          adopt(next)
        }
        return next.account
      },
      (error: unknown) => {
        if (!opDraft?.isRetired()) {
          finishTrackedOp(opId, mine, { ok: false, error })
        }
        throw error
      },
    )
    const entry = { id, call }
    statusCall.current = entry
    void call
      .catch(() => undefined)
      .finally(() => {
        if (statusCall.current === entry) {
          statusCall.current = null
        }
      })
    return call
  }

  /**
   * Records what the VM reported. A sign-in that ends changes the card: confirmed, it closes the
   * dialog; denied or expired, the card reads the VM again.
   */
  function adopt(next: CodexAnswer) {
    // Any qualified answer says what the guest holds now, settling unconfirmed work before a boundary.
    startUnconfirmed.current = false
    if (!isRetiredByHistory()) {
      cleanupUnconfirmed.current = false
      unconfirmedOps.current.clear()
    }
    const { account: reported, userCode } = next
    if (reported.state === 'pending' && reported.loginId && userCode) {
      setDeviceCode({ loginId: reported.loginId, code: userCode })
    } else if (reported.state !== 'pending') {
      setDeviceCode(undefined)
    }
    const wasSigningIn = pendingLogin.current !== undefined
    pendingLogin.current = reported.state === 'pending' ? reported.loginId : undefined
    syncPending()
    if (!wasSigningIn || reported.state === 'pending') {
      return
    }
    if (reported.state === 'connected') {
      // TODO(#500): an unscoped read can confirm another tab's sign-in as this dialog's.
      callbacks.current.onConfirmed()
    } else {
      void callbacks.current.onChanged()
    }
  }

  async function request(action: CodexAction, loginId?: string, opening = false) {
    if (blocked && !opening) {
      return
    }
    const mine = generation.current
    const opDraft = draft.capture()
    const opId = beginOp()
    setBusy(true)
    try {
      const call = queueCall(currentClient, mine, action, loginId)
      if (action === 'start') {
        startCall.current = call
      }
      const next = await call.finally(() => {
        if (startCall.current === call) {
          startCall.current = undefined
        }
      })
      if (opDraft?.isRetired()) {
        return
      }
      finishTrackedOp(opId, mine, { ok: true })
      if (mine.ended) {
        return
      }
      adopt(next)
      // The new account starts its own polling generation, so no older poll can replace it.
      setEpoch((value) => value + 1)
      setAccount(next.account)
      setMessage('')
      if (action === 'disconnect') {
        // The dialog stays busy until the change's effects are recorded.
        setRecording(true)
        const marked = await Promise.resolve(callbacks.current.onChanged()).catch(() => undefined)
        if (opDraft?.isRetired()) {
          return
        }
        if (!mine.ended) {
          setRecording(false)
          setListNotMarked(marked === false)
        }
      } else if (action !== 'status') {
        void callbacks.current.onChanged()
      }
    } catch (error) {
      if (opDraft?.isRetired()) {
        return
      }
      const failure = classifyCredentialFailure(error)
      const sent = !(error instanceof DroppedCall)
      if (
        !mine.ended &&
        action === 'start' &&
        sent &&
        (failure.kind === 'unknown' || failure.kind === 'boundary')
      ) {
        startUnconfirmed.current = true
      }
      const { preDispatchBlocked } = finishTrackedOp(opId, mine, { ok: false, error })
      if (preDispatchBlocked) {
        // Refused before sending: nothing changed, so nothing is read again or left unconfirmed.
        if (!mine.ended && failure.kind === 'not_sent') {
          setMessage(notSentReason(failure.block, 'the Codex sign-in'))
        }
        return
      }
      if (!mine.ended) {
        if (action !== 'status' && sent && failure.kind === 'unknown') {
          // It may have applied before its answer was lost, so the card reads the VM again.
          void callbacks.current.onChanged()
        }
        const unchanged =
          failure.kind === 'refused' &&
          action !== 'status' &&
          failure.code !== 'codex_already_signed_in'
        if (!unchanged) {
          setAccount(undefined)
        }
        setMessage(failure.kind === 'refused' ? refusedMessage(failure.code) : FAILED)
      }
    } finally {
      if (!mine.ended) {
        setBusy(false)
      }
    }
  }

  // The opening Effect and Check again send through the newest render's state.
  const latestRequest = useRef(request)
  const latestRetire = useRef(retire)
  useLayoutEffect(() => {
    latestRequest.current = request
    latestRetire.current = retire
  })

  return {
    listNotMarked,
    recording,
    hasPending,
    hasUnconfirmed,
    busy,
    blocked,
    shown,
    shownMessage,
    request,
    /** Reads the status again, of the login this dialog is following if there is one. */
    checkAgain: () => void request('status', polling ? account.loginId : undefined),
  }
}
