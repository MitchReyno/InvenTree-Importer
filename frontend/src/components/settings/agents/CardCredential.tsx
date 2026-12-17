import { useState } from 'react'
import type {
  AgentCredentialMethod,
  AgentProviderId,
  CredentialHoldDto,
} from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { Button } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import type { CredentialsInPlace } from '#/components/agents/useProviderStatus'
import { CardCredentialDialog } from './CardCredentialDialog'
import type { CredentialDraft } from './page-draft'

type Props = {
  client: ReturnType<typeof agentsClient>
  provider: AgentProviderId
  inPlace: CredentialsInPlace
  /**
   * This profile runs agents on the host, where credentials live outside the app. Undefined
   * until the status has said which kind of profile this is.
   */
  host: boolean | undefined
}

/** A dialog a card has open: its sign-in method, and the kind of profile it was opened on. */
type Opened = { method: AgentCredentialMethod; host: boolean }

/** The button's label when one is in place and stays, and when the card has none to keep. */
const LABEL = {
  'claude.subscription': { replace: 'Subscription token…', add: 'Add subscription token…' },
  'claude.api_key': { replace: 'Replace API key…', add: 'Add API key…' },
  'codex.subscription': { replace: 'Sign in to ChatGPT…', add: 'Sign in to ChatGPT…' },
  'codex.api_key': { replace: 'Replace API key…', add: 'Add API key…' },
} as const

/**
 * The credential button of one provider card, for the sign-in method the card shows, and the
 * dialog it opens. What a dialog checks is added to the page's draft; sign-out and removal are
 * draft changes too. Nothing is in place until the page saves.
 */
export function CardCredential({ client, provider, inPlace, host }: Props) {
  const page = useAgentsPageDraft()
  const method = page.form.watch(`providers.${provider}.authentication`)
  const draft: CredentialDraft | null = page.values.credentials[provider][method]
  // Only closing the open dialog, or using what it checked, ends it: a status read that changes
  // the button leaves it open, and it stays the kind of dialog it was opened as.
  const [opened, setOpened] = useState<Opened | null>(null)
  const saved = inPlace[method] === true
  // What the page would leave in place if it saved now.
  const kept = draft ? draft.kind === 'hold' : saved
  const label = LABEL[`${provider}.${method}`][kept ? 'replace' : 'add']
  // A ChatGPT sign-in in place is signed out before another account signs in.
  const signsOut =
    host === false && provider === 'codex' && method === 'subscription' && saved && draft === null
  const hostLabel = method === 'api_key' ? 'API key…' : 'Sign-in…'

  // What the button does follows what is in place, which a save just changed and no read shows yet.
  const waiting =
    host === undefined
      ? 'Waiting for the sign-in status.'
      : inPlace.reading
        ? 'Reading the sign-in status after the save.'
        : undefined

  function press() {
    if (host === undefined || waiting) {
      return
    }
    if (signsOut) {
      remove(method)

      return
    }
    setOpened({ method, host })
  }

  /** The version in use as this change is made, for the card to tell a later change elsewhere. */
  function seenNow(changed: AgentCredentialMethod) {
    const version = inPlace.version[changed]
    if (version !== undefined) {
      return [version]
    }

    // The server's records name no version and the status says none is in place: one that
    // appears later was put there since. One in place but not yet on record is left unknown.
    return inPlace.recorded && inPlace[changed] === false ? [null] : undefined
  }

  function use(changed: AgentCredentialMethod, hold: CredentialHoldDto) {
    const { hold_id, checked_at, expires_at, model_count } = hold
    page.setCredential(provider, changed, {
      kind: 'hold',
      hold: { hold_id, checked_at, expires_at, model_count },
      seen: seenNow(changed),
    })
    setOpened(null)
  }

  /** Removes what is in place, on save; with nothing in place, drops the drafted credential. */
  function remove(changed: AgentCredentialMethod) {
    const removal =
      inPlace[changed] === true ? ({ kind: 'remove', seen: seenNow(changed) } as const) : null
    page.setCredential(provider, changed, removal)
    setOpened(null)
  }

  return (
    <>
      {/* One button whatever it does, so a dialog that outlives its label returns focus to it. */}
      <Button
        variant={host === true || signsOut || kept ? 'secondary' : 'primary'}
        // Which dialog it opens isn't known until the status says what kind of profile this is.
        disabledReason={waiting}
        reasonDisplay="quiet"
        onClick={press}
      >
        {host === true && hostLabel}
        {host !== true && (signsOut ? 'Sign out' : label)}
      </Button>
      {opened && (
        <CardCredentialDialog
          // Its check belongs to one method.
          key={opened.method}
          client={client}
          provider={provider}
          method={opened.method}
          saved={inPlace[opened.method] === true}
          host={opened.host}
          onUse={(hold) => use(opened.method, hold)}
          onRemove={() => remove(opened.method)}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  )
}
