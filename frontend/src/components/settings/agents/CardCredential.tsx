import { useState } from 'react'
import type {
  AgentCredentialMethod,
  AgentProviderId,
  CredentialHoldDto,
} from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { Button } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { ChatGPTSignInDialog } from '#/components/agents/ChatGPTSignInDialog'
import { CredentialCheckDialog } from '#/components/agents/CredentialCheckDialog'
import { HostCredentialDialog } from '#/components/agents/HostCredentialDialog'
import type { PastedKind } from '#/components/agents/credential-check'
import type { CredentialsInPlace } from '#/components/agents/useProviderStatus'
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

function pastedKind(provider: AgentProviderId, method: AgentCredentialMethod): PastedKind | null {
  if (method === 'api_key') {
    return { provider, method }
  }

  return provider === 'claude' ? { provider, method } : null
}

/**
 * The credential button of one provider card, for the sign-in method the card shows, and the
 * dialog it opens. What a dialog checks is added to the page's draft; sign-out and removal are
 * draft changes too. Nothing is in place until the page saves.
 */
export function CardCredential({ client, provider, inPlace, host }: Props) {
  const page = useAgentsPageDraft()
  const method = page.form.watch(`providers.${provider}.authentication`)
  const draft: CredentialDraft | null = page.values.credentials[provider][method]
  const [open, setOpen] = useState(false)
  const saved = inPlace[method] === true
  // What the page would leave in place if it saved now.
  const kept = draft ? draft.kind === 'hold' : saved
  const label = LABEL[`${provider}.${method}`][kept ? 'replace' : 'add']
  const inDraft = draft?.kind === 'hold' ? draft.hold.hold_id : null
  const pasted = pastedKind(provider, method)

  /** The version in use as this change is made, for the card to tell a later change elsewhere. */
  function seenNow() {
    const version = inPlace.version[method]

    return version === undefined ? undefined : [version]
  }

  function use(hold: CredentialHoldDto) {
    const { hold_id, checked_at, expires_at, model_count } = hold
    page.setCredential(provider, method, {
      kind: 'hold',
      hold: { hold_id, checked_at, expires_at, model_count },
      seen: seenNow(),
    })
    setOpen(false)
  }

  function remove() {
    page.setCredential(provider, method, { kind: 'remove', seen: seenNow() })
    setOpen(false)
  }

  if (host) {
    return (
      <>
        <Button onClick={() => setOpen(true)}>
          {method === 'api_key' ? 'API key…' : 'Sign-in…'}
        </Button>
        {open && (
          <HostCredentialDialog
            provider={provider}
            method={method}
            onClose={() => setOpen(false)}
          />
        )}
      </>
    )
  }

  // A ChatGPT sign-in in place is signed out before another account signs in.
  if (!pasted && saved && draft === null) {
    return <Button onClick={remove}>Sign out</Button>
  }

  return (
    <>
      <Button variant={kept ? 'secondary' : 'primary'} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && pasted && (
        <CredentialCheckDialog
          // Its check belongs to one method; switching the card's method starts over.
          key={method}
          client={client}
          kind={pasted}
          saved={saved}
          removable={saved && draft?.kind !== 'remove'}
          inDraft={inDraft}
          onUse={use}
          onRemove={remove}
          onClose={() => setOpen(false)}
        />
      )}
      {open && !pasted && (
        <ChatGPTSignInDialog
          client={client}
          saved={saved}
          inDraft={inDraft}
          onUse={use}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
