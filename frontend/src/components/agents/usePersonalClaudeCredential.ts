import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { agentsClient } from '@invimport/contracts/client'
import { useWriteGate } from '#/context'
import { useDraftHandle } from '#/lifecycle/useDraftHandle'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import {
  classifyCredentialFailure,
  notSentReason,
  refusalReason,
  type CredentialFailure,
} from './credential-failure'

type CredentialStatus = { configured: boolean; revision: string }

/** The token shape the VM accepts, checked here first so nothing malformed is sent. */
const SETUP_TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{10,2048}$/

/** Why a typed token can't be a Claude subscription token, or undefined when its shape fits. */
export function tokenShapeProblem(token: string) {
  if (!token) {
    return 'Paste the subscription token first.'
  }
  if (token.startsWith('sk-ant-api')) {
    return 'That looks like an API key, not a subscription token'
  }
  if (!SETUP_TOKEN.test(token)) {
    return 'That isn’t a subscription token. Run claude setup-token and paste the token it prints, starting sk-ant-oat01-.'
  }
  return undefined
}

/** A token read or change that failed, with what the VM may now hold. */
class CredentialRequestError extends Error {
  constructor(readonly failure: CredentialFailure) {
    super(`credential_request_${failure.kind}`)
  }
}

function failureOf(error: unknown): CredentialFailure {
  return error instanceof CredentialRequestError ? error.failure : { kind: 'unknown' }
}

function reasonFor(error: unknown) {
  const failure = failureOf(error)
  if (failure.kind === 'not_sent') {
    return notSentReason(failure.block, 'the token')
  }
  if (failure.kind === 'refused' && failure.code === 'invalid_request') {
    return 'The agent VM refused the token. The saved token is unchanged.'
  }
  if (failure.kind === 'refused') {
    return refusalReason(failure.code)
  }
  return 'Couldn’t reach the Claude token service in the agent VM. Check that it is running, then try again.'
}

/** The page's write gate refused the request, so it was never sent. */
function blockedHere(error: unknown) {
  return failureOf(error).kind === 'not_sent'
}

/** A refusal the intake API answered with, which changed nothing; anything else may have applied. */
function refused(error: unknown) {
  const kind = failureOf(error).kind
  return kind === 'refused' || kind === 'not_sent'
}

function staleRevision(error: unknown) {
  const failure = failureOf(error)
  return failure.kind === 'refused' && failure.code === 'credential_revision_conflict'
}

const UNCONFIRMED =
  'The agent VM didn’t confirm the change, so it may or may not have applied. Its status was read again.'

/** A token change the VM made whose model list the server couldn't mark as out of date. */
export function listNotMarked(action: 'save' | 'remove') {
  const done = action === 'save' ? 'Token saved.' : 'Token removed.'
  return `${done} Claude’s model list may be out of date for up to a minute.`
}

const TOKEN_CHANGED =
  'The token changed since this dialog read it, so nothing was saved. Its status was read again.'

type Options = {
  /** The intake API's agent routes, through the page's write gate. */
  client: ReturnType<typeof agentsClient>
  /**
   * The VM confirmed a change: true when a token is now saved; undefined when it may have. `late`
   * marks an answer to a dialog already closed or rekeyed, which a newer confirmation outranks.
   */
  onChanged: (configured: boolean | undefined, late?: boolean) => void | Promise<boolean | void>
  /** Closes the dialog. */
  onClose: () => void
}

/**
 * The Claude subscription token dialog's state. Opening the dialog reads the credential through
 * the intake API, which enables Save and Remove. Closing it ends its generation, ignoring any
 * late answer.
 */
export function usePersonalClaudeCredential({ client, onChanged, onClose }: Options) {
  const gate = useWriteGate()
  const ownerEpoch = useMemo(() => gate?.epoch(), [gate])
  const draft = useDraftHandle()
  const token = useRef<HTMLInputElement>(null)
  const tokenPresent = useRef(false)
  const nextOpId = useRef(0)
  const inFlightOps = useRef(new Set<number>())
  const unconfirmedOps = useRef(new Set<number>())
  const [hasUnsaved, setHasUnsaved] = useState(false)
  const [hasUnconfirmed, setHasUnconfirmed] = useState(false)
  const generation = useRef(0)
  // A save or remove that was sent, whose answer a closing dialog won't wait for.
  const changing = useRef(false)

  const updateDraft = () => {
    const present =
      tokenPresent.current || inFlightOps.current.size > 0 || unconfirmedOps.current.size > 0
    draft.set(present)
    setHasUnsaved(present)
    setHasUnconfirmed(unconfirmedOps.current.size > 0)
  }

  const notify = useRef(onChanged)
  useLayoutEffect(() => {
    notify.current = onChanged
  })
  const [status, setStatus] = useState<CredentialStatus>()
  const [phase, setPhase] = useState<'idle' | 'checking' | 'saving' | 'removing'>('checking')
  // A command's outcome, and apart from it why the status couldn't be read after it.
  const [message, setMessage] = useState('')
  // The change is done, but its model list may be out of date for a minute; not a failure.
  const [notice, setNotice] = useState('')
  const [readError, setReadError] = useState('')

  // The dialog is open while mounted: it reads the credential, and closing ends its generation.
  // A change still unanswered is the VM's to report, so the card reads it again.
  useEffect(() => {
    const generations = generation
    const sent = changing
    void latestRead.current(generations.current)
    return () => {
      generations.current += 1
      if (sent.current) {
        sent.current = false
        if (!gate || (gate.epoch() === ownerEpoch && !gate.boundary())) {
          void notify.current(undefined)
        }
      }
    }
  }, [gate, ownerEpoch])

  /** Whether a token is saved, and the revision a change must name; never the token. */
  async function readCredential(): Promise<CredentialStatus> {
    try {
      const read = await client.claudeCredential()
      return { configured: read.saved, revision: read.revision }
    } catch (error) {
      throw new CredentialRequestError(classifyCredentialFailure(error))
    }
  }

  /** Saves or removes the token at `revision`; each call has its own idempotency key. */
  async function changeCredential(
    action: 'save' | 'remove',
    revision: string,
    value: string | undefined,
  ): Promise<CredentialStatus> {
    const idempotencyKey = crypto.randomUUID()
    try {
      const result = await client.changeClaudeCredential(
        action === 'save'
          ? { idempotency_key: idempotencyKey, action, revision, token: value ?? '' }
          : { idempotency_key: idempotencyKey, action, revision },
      )
      return { configured: result.outcome === 'saved', revision: result.revision }
    } catch (error) {
      throw new CredentialRequestError(classifyCredentialFailure(error, true))
    }
  }

  /** The fresh credential read that enables Save and Remove for this generation. */
  async function readStatus(mine: number) {
    setPhase('checking')
    const eligibleToClear =
      inFlightOps.current.size === 0 ? new Set(unconfirmedOps.current) : undefined
    try {
      const next = await readCredential()
      if (mine === generation.current) {
        if (!isBoundaryBlock(gate?.blocked() ?? null) && eligibleToClear) {
          for (const opId of eligibleToClear) {
            unconfirmedOps.current.delete(opId)
          }
        }
        updateDraft()
        setStatus(next)
        setReadError('')
      }
    } catch (error) {
      if (mine === generation.current) {
        setReadError(reasonFor(error))
      }
    } finally {
      if (mine === generation.current) {
        setPhase('idle')
      }
    }
  }

  function editToken(value: string) {
    tokenPresent.current = value.trim() !== ''
    updateDraft()
  }

  async function change(action: 'save' | 'remove') {
    const value = action === 'save' ? (token.current?.value ?? '') : undefined
    const shape = value === undefined ? undefined : tokenShapeProblem(value)
    if (shape) {
      setMessage(shape)
      return
    }
    if (!status || phase !== 'idle') {
      return
    }
    const mine = generation.current
    const opId = ++nextOpId.current
    const eligibleToClear =
      inFlightOps.current.size === 0 ? new Set(unconfirmedOps.current) : undefined
    const opDraft = draft.capture()
    setPhase(action === 'save' ? 'saving' : 'removing')
    setMessage('')
    setNotice('')
    changing.current = true
    inFlightOps.current.add(opId)
    updateDraft()
    try {
      const next = await changeCredential(action, status.revision, value)
      if (opDraft?.isRetired()) {
        if (!gate || (gate.epoch() === ownerEpoch && !gate.boundary())) {
          void notify.current(undefined, true)
        }
        return
      }
      inFlightOps.current.delete(opId)
      if (mine !== generation.current) {
        if (
          isBoundaryBlock(gate?.blocked() ?? null) ||
          (gate !== undefined && gate.epoch() !== ownerEpoch)
        ) {
          unconfirmedOps.current.add(opId)
        }
        updateDraft()
        // Closed meanwhile: the change is done now, so the card reads the VM again.
        if (!gate || (gate.epoch() === ownerEpoch && !gate.boundary())) {
          void notify.current(undefined, true)
        }
        return
      }
      changing.current = false
      // The VM stored it: the token sent is cleared so it can't be sent twice, keeping any newer edit.
      if (token.current && token.current.value === value) {
        token.current.value = ''
        tokenPresent.current = false
      }
      if (!isBoundaryBlock(gate?.blocked() ?? null)) {
        unconfirmedOps.current.delete(opId)
        if (eligibleToClear) {
          for (const prevOpId of eligibleToClear) {
            unconfirmedOps.current.delete(prevOpId)
          }
        }
      }
      // Confirmed once the change's effects are recorded, such as the model list marked stale.
      const marked = await onChanged(next.configured)
      if (opDraft?.isRetired()) {
        return
      }
      // A dialog closed meanwhile has moved on; this confirmation doesn't close it.
      if (mine !== generation.current) {
        updateDraft()
        return
      }
      updateDraft()
      if (marked === false) {
        // The change is done, but the server couldn't mark the model list; the dialog says so.
        setStatus(next)
        setPhase('idle')
        setNotice(listNotMarked(action))
        return
      }
      onClose()
    } catch (error) {
      if (opDraft?.isRetired()) {
        if (!gate || (gate.epoch() === ownerEpoch && !gate.boundary())) {
          void notify.current(undefined, true)
        }
        return
      }
      inFlightOps.current.delete(opId)
      if (mine !== generation.current) {
        if (!blockedHere(error) && !refused(error)) {
          unconfirmedOps.current.add(opId)
        }
        updateDraft()
        if (!gate || (gate.epoch() === ownerEpoch && !gate.boundary())) {
          void notify.current(undefined, true)
        }
        return
      }
      if (blockedHere(error)) {
        updateDraft()
        // Refused before sending: nothing changed, so the status stands and isn't read again.
        changing.current = false
        setPhase('idle')
        setMessage(reasonFor(error))
        return
      }
      changing.current = false
      // Whatever happened, the stored token is read again before another change can be sent.
      setStatus(undefined)
      if (failureOf(error).kind === 'boundary') {
        unconfirmedOps.current.add(opId)
        updateDraft()
        setPhase('idle')
        setMessage(UNCONFIRMED)
        return
      }
      if (!refused(error)) {
        unconfirmedOps.current.add(opId)
        // It may have applied, so the card reads the VM again too.
        void onChanged(undefined)
        setMessage(UNCONFIRMED)
      } else if (staleRevision(error)) {
        setMessage(TOKEN_CHANGED)
      } else {
        setMessage(reasonFor(error))
      }
      updateDraft()
      await readStatus(mine)
    }
  }

  // The open Effect reads through the newest render's client and callbacks.
  const latestRead = useRef(readStatus)
  useLayoutEffect(() => {
    latestRead.current = readStatus
  })

  return {
    token,
    status,
    phase,
    hasUnsaved,
    hasUnconfirmed,
    message,
    notice,
    readError,
    editToken,
    checkAgain: () => {
      if (phase === 'idle') {
        void readStatus(generation.current)
      }
    },
    save: () => void change('save'),
    remove: () => void change('remove'),
  }
}
