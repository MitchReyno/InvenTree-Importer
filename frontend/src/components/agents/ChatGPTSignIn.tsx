import { useRef, useState } from 'react'

import type { agentsClient } from '@invimport/contracts/client'

import { Button } from '#/components/ui'

import { ChatGPTSignInDialog } from './ChatGPTSignInDialog'

type Props = {
  client: ReturnType<typeof agentsClient>
  /**
   * The VM confirmed the ChatGPT account after a sign-in in the dialog; the dialog closes once
   * what it returns settles, or, answering false, stays open to say the model list may be out of
   * date.
   */
  onConfirmed: () => void | Promise<boolean | void>
  /**
   * The sign-in may have changed; the card reads its status again. After a confirmed disconnect,
   * answering false keeps the dialog saying the model list may be out of date.
   */
  onChanged: () => void | Promise<boolean | void>
}

/** "Sign in to ChatGPT…" on the Codex card, and the dialog it opens. */
export function ChatGPTSignIn({ client, onConfirmed, onChanged }: Props) {
  // Which opening of the dialog is shown, so a late confirmation closes only its own.
  const cleanupUnconfirmed = useRef(false)
  const [opening, setOpening] = useState<number | null>(null)
  const [openings, setOpenings] = useState(0)
  // A confirmation still settling holds the dialog's account controls, so no newer change starts.
  const [settling, setSettling] = useState<number | null>(null)
  // Openings whose confirmed account the server couldn't mark the model list for.
  const [unmarked, setUnmarked] = useState<ReadonlySet<number>>(new Set())

  function open() {
    setOpenings(openings + 1)
    setOpening(openings + 1)
  }

  function confirmed(of: number) {
    setSettling(of)
    void Promise.resolve(onConfirmed()).then(
      (marked) => settled(of, marked !== false),
      () => settled(of, true),
    )
  }

  function settled(of: number, marked: boolean) {
    setSettling((held) => (held === of ? null : held))
    if (marked) {
      setOpening((shown) => (shown === of ? null : shown))
    } else {
      setUnmarked((openings) => new Set(openings).add(of))
    }
  }

  return (
    <>
      <Button onClick={open}>Sign in to ChatGPT…</Button>
      {opening !== null && (
        <ChatGPTSignInDialog
          key={opening}
          client={client}
          cleanupUnconfirmed={cleanupUnconfirmed}
          settling={settling === opening}
          listNotMarked={unmarked.has(opening)}
          onChanged={onChanged}
          onConfirmed={() => confirmed(opening)}
          onClose={() => setOpening(null)}
        />
      )}
    </>
  )
}
