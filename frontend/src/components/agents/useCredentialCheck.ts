import { useEffect, useRef, useState } from 'react'
import type { CredentialHoldDto } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { checkProblem, checkRequest, shapeProblem, type PastedKind } from './credential-check'
import { classifyCredentialFailure, keepsRequestKey } from './credential-failure'

type AgentsClient = ReturnType<typeof agentsClient>

/** One text sent for checking, under the key that makes a resend of it the same check. */
type Attempt = { pasted: string; idempotencyKey: string }

export type CheckState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'checked'; hold: CredentialHoldDto }
  | { phase: 'problem'; text: string; again: boolean }

type Options = {
  client: AgentsClient
  kind: PastedKind
  /** A hold the draft already uses, which this dialog never releases. */
  inDraft: string | null
}

/**
 * A token or key dialog's check. The agent VM checks the pasted text and holds it unsaved; the
 * dialog offers it only while the text is still the one checked, and releases a hold it doesn't
 * hand to the draft. The text is kept only while the dialog is open, to tell an edit from a resend.
 */
export function useCredentialCheck({ client, kind, inDraft }: Options) {
  const [state, setState] = useState<CheckState>({ phase: 'idle' })
  // The attempt whose answer the dialog still wants; an edit, a newer check or closing drops it.
  const wanted = useRef<Attempt | null>(null)
  // An attempt whose outcome isn't known: the same text is sent again as the same check, so a
  // credential it may have held comes back instead of a second one being held.
  // TODO(#974): other text, or closing, leaves a hold that attempt made until it expires.
  const unanswered = useRef<Attempt | null>(null)
  // The attempt whose request is out.
  const inFlight = useRef<Attempt | null>(null)
  // The hold the dialog offers and has not handed over.
  const offered = useRef<string | null>(null)
  const latest = useRef({ client, inDraft })
  useEffect(() => {
    latest.current = { client, inDraft }
  })

  function release(holdId: string) {
    if (holdId === latest.current.inDraft) {
      return
    }
    void latest.current.client
      .releaseCredential({ idempotency_key: crypto.randomUUID(), hold_id: holdId })
      // A hold that isn't released runs out by itself within the hour.
      .catch(() => undefined)
  }

  function dropOffered() {
    if (offered.current !== null) {
      release(offered.current)
      offered.current = null
    }
  }

  // Syncs the agent VM's hold with the dialog: one it still offers when it closes is released,
  // and an answer still out is released when it lands.
  useEffect(
    () => () => {
      wanted.current = null
      unanswered.current = null
      dropOffered()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, on close; reads refs only
    [],
  )

  /** The text changed: what was checked or is being checked is no longer what would be used. */
  function edited() {
    wanted.current = null
    dropOffered()
    setState({ phase: 'idle' })
  }

  async function check(pasted: string) {
    if (inFlight.current !== null && inFlight.current === wanted.current) {
      // A second press while the same check is out.
      return
    }
    dropOffered()
    const problem = shapeProblem(kind, pasted)
    if (problem) {
      wanted.current = null
      setState({ phase: 'problem', text: problem, again: false })

      return
    }
    const earlier = unanswered.current?.pasted === pasted ? unanswered.current : null
    const attempt: Attempt = earlier ?? { pasted, idempotencyKey: crypto.randomUUID() }
    unanswered.current = null
    wanted.current = attempt
    inFlight.current = attempt
    setState({ phase: 'checking' })
    try {
      const hold = await client.checkCredential(
        checkRequest(kind, attempt.pasted, attempt.idempotencyKey),
      )
      if (wanted.current !== attempt) {
        release(hold.hold_id)

        return
      }
      offered.current = hold.hold_id
      setState({ phase: 'checked', hold })
    } catch (error) {
      if (wanted.current !== attempt) {
        return
      }
      const failure = classifyCredentialFailure(error)
      const problem = checkProblem(kind, failure)
      if (keepsRequestKey(failure, earlier !== null)) {
        unanswered.current = attempt
      }
      setState({ phase: 'problem', text: problem.text, again: problem.again })
    } finally {
      if (inFlight.current === attempt) {
        inFlight.current = null
      }
    }
  }

  /** Hands the checked credential to the draft, which holds it from here on. */
  function take() {
    if (state.phase !== 'checked') {
      return null
    }
    offered.current = null
    wanted.current = null

    return state.hold
  }

  return { state, edited, check, take }
}
