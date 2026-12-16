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
  /** This profile runs agents on the host, where credentials live outside the app. */
  host: boolean
}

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
  // The sign-in method the open dialog was opened for. Only closing it, or using what it
  // checked, ends the dialog: a status read that changes the button leaves it open.
  const [opened, setOpened] = useState<AgentCredentialMethod | null>(null)
  const saved = inPlace[method] === true
  // What the page would leave in place if it saved now.
  const kept = draft ? draft.kind === 'hold' : saved
  const label = LABEL[`${provider}.${method}`][kept ? 'replace' : 'add']
  // A ChatGPT sign-in in place is signed out before another account signs in.
  const signsOut = provider === 'codex' && method === 'subscription' && saved && draft === null

  /** The version in use as this change is made, for the card to tell a later change elsewhere. */
  function seenNow(changed: AgentCredentialMethod) {
    const version = inPlace.version[changed]

    return version === undefined ? undefined : [version]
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

  function remove(changed: AgentCredentialMethod) {
    page.setCredential(provider, changed, { kind: 'remove', seen: seenNow(changed) })
    setOpened(null)
  }

  return (
    <>
      {host && (
        <Button onClick={() => setOpened(method)}>
          {method === 'api_key' ? 'API key…' : 'Sign-in…'}
        </Button>
      )}
      {!host && signsOut && <Button onClick={() => remove(method)}>Sign out</Button>}
      {!host && !signsOut && (
        <Button variant={kept ? 'secondary' : 'primary'} onClick={() => setOpened(method)}>
          {label}
        </Button>
      )}
      {opened && (
        <CardCredentialDialog
          // Its check belongs to one method.
          key={opened}
          client={client}
          provider={provider}
          method={opened}
          saved={inPlace[opened] === true}
          host={host}
          onUse={(hold) => use(opened, hold)}
          onRemove={() => remove(opened)}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  )
}
