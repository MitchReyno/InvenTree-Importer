import type {
  AgentCredentialMethod,
  AgentProviderId,
  CredentialHoldDto,
} from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { useAgentsPageDraft } from '#/context'
import { ChatGPTSignInDialog } from '#/components/agents/ChatGPTSignInDialog'
import { CredentialCheckDialog } from '#/components/agents/CredentialCheckDialog'
import { HostCredentialDialog } from '#/components/agents/HostCredentialDialog'
import type { PastedKind } from '#/components/agents/credential-check'
import { removable } from './credential-view'

type Props = {
  client: ReturnType<typeof agentsClient>
  provider: AgentProviderId
  /** The sign-in method the dialog was opened for. */
  method: AgentCredentialMethod
  /** The profile ran agents on the host, where credentials live outside the app, when it opened. */
  host: boolean
  onUse: (hold: CredentialHoldDto) => void
  onRemove: () => void
  onClose: () => void
}

function pastedKind(provider: AgentProviderId, method: AgentCredentialMethod): PastedKind | null {
  if (method === 'api_key') {
    return { provider, method }
  }

  return provider === 'claude' ? { provider, method } : null
}

/** The dialog one provider card has open, for the sign-in method it was opened for. */
export function CardCredentialDialog({
  client,
  provider,
  method,
  host,
  onUse,
  onRemove,
  onClose,
}: Props) {
  const page = useAgentsPageDraft()
  const view = page.credential(provider, method)
  const saved = view.inPlace === 'yes'
  const pasted = pastedKind(provider, method)

  if (host) {
    return <HostCredentialDialog provider={provider} method={method} onClose={onClose} />
  }

  if (pasted) {
    return (
      <CredentialCheckDialog
        client={client}
        kind={pasted}
        saved={saved}
        // What is in place can be removed, and so can a credential only drafted.
        removable={removable(view)}
        inDraft={view.drafted}
        onUse={onUse}
        onRemove={onRemove}
        onClose={onClose}
      />
    )
  }

  return (
    <ChatGPTSignInDialog
      client={client}
      saved={saved}
      inDraft={view.drafted}
      onUse={onUse}
      // The card's button signs out only while no change is drafted; over a drafted sign-in the
      // dialog offers it, or with none in place offers to drop the drafted one.
      onSignOut={view.hold && removable(view) ? onRemove : undefined}
      onClose={onClose}
    />
  )
}
