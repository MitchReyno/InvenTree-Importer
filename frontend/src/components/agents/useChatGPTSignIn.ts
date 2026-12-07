import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { useServerScope, useWriteGate } from '#/context'
import { useDraftHandle } from '#/lifecycle/useDraftHandle'
import { KEY_PAUSE_MS } from './usePersonalClaudeCredential'
import {
  HistoryChanged,
  WritesBlocked,
  isBoundaryBlock,
  type WriteBlock,
} from '#/lifecycle/write-gate'

type Account = {
  state: 'pending' | 'connected' | 'disconnected' | 'denied'
  loginId?: string
  userCode?: string
  verificationUrl?: string
}

export const POLL_MS = 3000

/**
 * The runner takes one action at a time, and `/personal-runner/codex` is one same-origin endpoint,
 * so every dialog shares one queue. It outlives the dialog, because a closing dialog's final poll
 * and cancel run after it has gone; a reopened dialog's command waits for them.
 */
let runnerQueue: Promise<unknown> = Promise.resolve()

/** Gives tests a fresh queue, so a call one test leaves pending can't hold up the next. */
export function resetRunnerQueue() {
  runnerQueue = Promise.resolve()
}

// The guest gives each Codex RPC 20 s, and an action makes up to four in turn (a disconnect, or a
// start with an existing account), so a call fails only after those and a margin.
const GUEST_RPC_LIMIT_MS = 20_000
const MOST_GUEST_RPCS = 4
const RUNNER_TIMEOUT_MS = GUEST_RPC_LIMIT_MS * MOST_GUEST_RPCS + 10_000

function blockedMessage(reason: WriteBlock) {
  if (reason === 'update_required') {
    return 'This app needs an update before it can reach the Codex runner. Nothing was sent.'
  }
  if (reason === 'history_changed') {
    return 'Intake’s database was restored, so the Codex sign-in can’t be changed until the restored data loads. Nothing was sent.'
  }
  return 'Intake is running without its database, so the Codex sign-in can’t be changed. Nothing was sent.'
}

const FAILED =
  'Could not confirm sign-in status. Check the management key and reconnect to the runner.'

/**
 * One opening of the dialog, or one key typed in it, holding that key. A queued call reads the
 * key when it is sent; once the generation ends the key is gone, the call is never sent and its
 * answer is ignored.
 */
type Generation = { ended: boolean; key: string; transport: typeof fetch }

function endGeneration(generation: Generation) {
  generation.ended = true
  generation.key = ''
}

/** What a closing dialog knows of the login to finish: its ID, none, or a start with no answer. */
type LoginToFinish = string | undefined | 'unknown'

/** A call dropped before sending because its generation ended. */
class DroppedCall extends Error {
  constructor() {
    super('runner_call_dropped')
  }
}

/** One call to the shared VM's Codex runner, outside the validated client facades. */
async function callRunner(
  transport: typeof fetch,
  managementKey: string,
  action: string,
  loginId?: string,
) {
  if (!window.isSecureContext) {
    throw new Error('insecure_context')
  }
  // A timer rather than `AbortSignal.timeout`, so the bound follows the page's clock in tests too.
  // It covers reading the answer as well as sending the request.
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(new DOMException('runner_timeout', 'TimeoutError')),
    RUNNER_TIMEOUT_MS,
  )
  try {
    return await sendRunnerCall(transport, managementKey, action, loginId, deadline.signal)
  } finally {
    clearTimeout(timer)
  }
}

class RunnerHttpError extends Error {
  readonly status: number

  constructor(status: number) {
    super('runner_refused')
    this.name = 'RunnerHttpError'
    this.status = status
  }
}

function isPreEffectHttpRefusal(error: unknown): boolean {
  return (
    error instanceof RunnerHttpError &&
    (error.status === 400 || error.status === 403 || error.status === 413)
  )
}

async function sendRunnerCall(
  transport: typeof fetch,
  managementKey: string,
  action: string,
  loginId: string | undefined,
  signal: AbortSignal,
) {
  // The page's write gate refuses it, at send time, once the page needs an update.
  const r = await transport('/personal-runner/codex', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + managementKey,
    },
    body: JSON.stringify({ action, loginId }),
    signal,
  })
  if (!r.ok) {
    throw new RunnerHttpError(r.status)
  }
  const next = await r.json()
  if (
    !['pending', 'connected', 'disconnected', 'denied'].includes(next.state) ||
    (next.state === 'pending' &&
      (next.verificationUrl !== 'https://auth.openai.com/codex/device' ||
        typeof next.loginId !== 'string' ||
        typeof next.userCode !== 'string'))
  ) {
    throw new Error('runner_response_invalid')
  }
  return next as Account
}

/** Queues a runner call; it is sent only if `generation` is still current when its turn comes. */
function queueCall(generation: Generation, action: string, loginId?: string) {
  const call = runnerQueue.then(() => {
    if (generation.ended) {
      throw new DroppedCall()
    }
    return callRunner(generation.transport, generation.key, action, loginId)
  })
  runnerQueue = call.catch(() => undefined)
  return call
}

/**
 * Ending a generation mid-sign-in: one final protected poll completes a login already approved,
 * and a login still pending is cancelled, so the read-only status never reports it as signing in
 * for good. The login may still be on its way from a start already sent, which is ahead in the
 * queue; a start whose answer was lost is found by a status read, which names a pending login.
 * The calls take one turn of the queue, so the next generation's first read sees the outcome, and
 * the key is dropped once they are done.
 */
function finishLogin(ending: Generation, login: Promise<LoginToFinish>) {
  const holder = { key: ending.key }
  const transport = ending.transport
  const call = runnerQueue
    .then(async () => {
      let checked = false
      let loginId = await login
      if (loginId === 'unknown') {
        const found = await callRunner(transport, holder.key, 'status')
        checked = true
        loginId = found.state === 'pending' ? found.loginId : undefined
      }
      if (!loginId) {
        return checked
      }
      // TODO(KI-018): may cancel another tab's pending login, not one this dialog started.
      const final = await callRunner(transport, holder.key, 'status', loginId)
      if (final.state === 'pending') {
        await callRunner(transport, holder.key, 'cancel', loginId)
      }
      return true
    })
    .finally(() => {
      holder.key = ''
    })
  runnerQueue = call.catch(() => undefined)
  return call
}

/** The login a start will name: none if the start was never sent, unknown if it got no answer. */
function startedLogin(start: Promise<Account>): Promise<LoginToFinish> {
  return start.then(
    (next) => (next.state === 'pending' ? next.loginId : undefined),
    (error: unknown) => (error instanceof DroppedCall ? undefined : 'unknown'),
  )
}

type Options = {
  /** The VM confirmed the ChatGPT account after a sign-in: the dialog closes by itself. */
  onConfirmed: () => void
  /**
   * The sign-in may have changed, for the VM's status to report. For a disconnect the VM
   * confirmed, answering false says the model list couldn't be marked as out of date.
   */
  onChanged: () => void | Promise<boolean | void>
}

/**
 * The ChatGPT sign-in dialog's state, runner queue and sign-in poll. Each key typed starts a
 * generation, read with the protected status after a pause. Editing the key or closing the dialog
 * ends it: queued calls aren't sent, the poll stops and late answers are ignored.
 */
export function useChatGPTSignIn({ onConfirmed, onChanged }: Options) {
  // The current generation, holding the key only while the dialog is open.
  const gate = useWriteGate()
  const ownerEpoch = useMemo(() => gate?.epoch(), [gate])
  const transport = useMemo(() => (gate ? gate.bound(ownerEpoch) : fetch), [gate, ownerEpoch])
  const draft = useDraftHandle()
  const nextOpId = useRef(0)
  const inFlightOps = useRef(new Set<number>())
  const unconfirmedOps = useRef(new Set<number>())
  const [hasPending, setHasPending] = useState(false)
  const [hasUnconfirmed, setHasUnconfirmed] = useState(false)
  const generation = useRef<Generation>({ ended: false, key: '', transport })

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
    if (error instanceof WritesBlocked && !(error instanceof HistoryChanged && error.dispatched)) {
      syncPending()
      return { preDispatchBlocked: true }
    }
    const sent = !(error instanceof DroppedCall)
    const answered = isPreEffectHttpRefusal(error)
    if (sent && !answered) {
      unconfirmedOps.current.add(opId)
    }
    syncPending()
    return { preDispatchBlocked: false }
  }

  const pause = useRef<ReturnType<typeof setTimeout>>(undefined)
  // The login a closing dialog must finish or cancel, or a start whose answer will name it.
  const pendingLogin = useRef<string | undefined>(undefined)
  const startCall = useRef<Promise<Account> | undefined>(undefined)
  // A start that got no answer may have made a login only a status read can name.
  const startUnconfirmed = useRef(false)
  const callbacks = useRef({ onConfirmed, onChanged })
  const ownerRef = useRef({ gate, ownerEpoch })
  useLayoutEffect(() => {
    callbacks.current = { onConfirmed, onChanged }
    ownerRef.current = { gate, ownerEpoch }
  })
  const scope = useServerScope()
  // Generations restart with each mount; this keeps an earlier mount's entry out of the key.
  const mount = useId()
  const [epoch, setEpoch] = useState(0)
  const [account, setAccount] = useState<Account>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  // A disconnect the VM confirmed whose model list the server couldn't mark as out of date.
  const [listNotMarked, setListNotMarked] = useState(false)
  // A confirmed disconnect whose effects, such as the model list marked stale, are being recorded.
  const [recording, setRecording] = useState(false)
  // A status call can end the login, so a replayed poll adopts the call still running for it.
  const statusCall = useRef<{ id: string; call: Promise<Account> } | null>(null)
  const polling = account?.state === 'pending'
  const status = useQuery({
    // The management key is read from the hook and never enters the cache key; the challenge
    // leaves the cache as soon as its generation's poll is no longer observed.
    gcTime: 0,
    queryKey: serverQueryKey(scope, 'codex-login', mount, String(epoch), account?.loginId ?? ''),
    queryFn: () => pollStatus(`${epoch}:${account?.loginId ?? ''}`, account?.loginId),
    // A failed or finished poll disables itself rather than relying on the interval alone. No
    // poll is queued behind a command.
    enabled: (query) =>
      polling && !busy && query.state.status !== 'error' && query.state.data?.state === 'pending',
    initialData: account,
    initialDataUpdatedAt: Date.now,
    staleTime: POLL_MS,
    retry: false,
    refetchInterval: (query) =>
      query.state.status === 'error' || query.state.data?.state !== 'pending' ? false : POLL_MS,
    // The login completes on the OpenAI tab, so polling continues while this one is hidden.
    refetchIntervalInBackground: true,
    // A status call can complete or end the login, so only this dialog's cadence sends one.
    meta: { liveReconcile: false },
  })

  // The dialog is open while mounted. Closing ends its generation, drops the key, and finishes
  // or cancels a login still pending with one final poll, unless this mount's history ended.
  useEffect(() => {
    const generations = generation
    generations.current = { ended: false, key: '', transport }
    const waiting = pause
    const onUnmount = latestRetire
    return () => {
      clearTimeout(waiting.current)
      onUnmount.current(true)
    }
  }, [transport])

  /**
   * Ends the current generation. A login it started is finished or cancelled with its key, ahead
   * of anything the next generation sends; then the key is gone.
   */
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
        void callbacks.current.onChanged()
        const cleanupOpId = ++nextOpId.current
        inFlightOps.current.add(cleanupOpId)
        if (!unmounting) {
          syncPending()
        }
        void finishLogin(ending, outstanding)
          .then(
            (checked) => {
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
              const answered = isPreEffectHttpRefusal(error)
              if (
                sent &&
                !answered &&
                (error instanceof HistoryChanged || !(error instanceof WritesBlocked))
              ) {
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
    endGeneration(ending)
  }

  // Commands wait for this login's poll, which can end the login.
  const blocked = busy || status.isFetching
  const pollFailed = polling && status.isError
  const shown = pollFailed ? undefined : polling ? status.data : account
  const shownMessage = pollFailed ? FAILED : message

  function pollStatus(id: string, loginId?: string) {
    if (statusCall.current?.id === id) {
      return statusCall.current.call
    }
    const mine = generation.current
    const opDraft = draft.capture()
    const opId = beginOp()
    const call = queueCall(mine, 'status', loginId).then(
      (next) => {
        if (opDraft?.isRetired()) {
          return next
        }
        finishTrackedOp(opId, mine, { ok: true })
        if (!mine.ended) {
          adopt(next)
        }
        return next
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
   * Records what the runner reported. A sign-in that ends changes the card: confirmed, it closes
   * the dialog; denied or expired, the card reads the VM again.
   */
  function adopt(next: Account) {
    // Any qualified answer says what the guest holds now, settling unconfirmed work before a boundary.
    startUnconfirmed.current = false
    if (!isRetiredByHistory()) {
      unconfirmedOps.current.clear()
    }
    const wasSigningIn = pendingLogin.current !== undefined
    pendingLogin.current = next.state === 'pending' ? next.loginId : undefined
    syncPending()
    if (!wasSigningIn || next.state === 'pending') {
      return
    }
    if (next.state === 'connected') {
      callbacks.current.onConfirmed()
    } else {
      void callbacks.current.onChanged()
    }
  }

  async function request(action: string, loginId?: string) {
    if (blocked) {
      return
    }
    const mine = generation.current
    const opDraft = draft.capture()
    const opId = beginOp()
    setBusy(true)
    try {
      const call = queueCall(mine, action, loginId)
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
      setAccount(next)
      setMessage('')
      if (action === 'disconnect') {
        // The dialog stays busy, its key held, until the change's effects are recorded.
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
      const dispatchedBoundary = error instanceof HistoryChanged && error.dispatched
      const answered = isPreEffectHttpRefusal(error)
      const isStartConflict =
        action === 'start' && error instanceof RunnerHttpError && error.status === 409
      const sent = !(error instanceof DroppedCall)
      const preDispatchWritesBlocked = error instanceof WritesBlocked && !dispatchedBoundary
      if (
        !mine.ended &&
        action === 'start' &&
        sent &&
        !answered &&
        !isStartConflict &&
        !preDispatchWritesBlocked
      ) {
        startUnconfirmed.current = true
      }
      const { preDispatchBlocked } = finishTrackedOp(opId, mine, { ok: false, error })
      if (preDispatchBlocked) {
        // Refused before sending: nothing changed, so nothing is read again or left unconfirmed.
        if (!mine.ended && error instanceof WritesBlocked) {
          setMessage(blockedMessage(error.reason))
        }
        return
      }
      if (!mine.ended) {
        if (action !== 'status' && sent && !answered && !isStartConflict && !dispatchedBoundary) {
          // It may have applied before its answer was lost, so the card reads the VM again.
          void callbacks.current.onChanged()
        }
        setAccount(undefined)
        setMessage(FAILED)
      }
    } finally {
      if (!mine.ended) {
        setBusy(false)
      }
    }
  }

  /**
   * A new key ends the generation: its queued calls aren't sent, its poll stops, and a login it
   * started is finished or cancelled with the key that started it.
   */
  function editKey(value: string) {
    retire()
    syncPending()
    const next: Generation = { ended: false, key: value, transport }
    generation.current = next
    clearTimeout(pause.current)
    setEpoch((current) => current + 1)
    setAccount(undefined)
    setMessage('')
    setListNotMarked(false)
    setBusy(false)
    if (value) {
      pause.current = setTimeout(() => {
        if (generation.current === next) {
          void latestRequest.current('status')
        }
      }, KEY_PAUSE_MS)
    }
  }

  // The key's pause ends after later renders; it reads the protected status through the newest one.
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
    editKey,
  }
}
