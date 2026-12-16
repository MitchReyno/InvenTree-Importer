import styled from 'styled-components'
import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import { Button, Dialog } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

type Props = {
  provider: AgentProviderId
  method: AgentCredentialMethod
  onClose: () => void
}

const TITLE: Record<AgentProviderId, Record<AgentCredentialMethod, string>> = {
  claude: { subscription: 'Claude subscription sign-in', api_key: 'Claude API key' },
  codex: { subscription: 'Codex subscription sign-in', api_key: 'Codex API key' },
}

/**
 * The credential dialog of a profile whose agents run on the host: it says where the credential
 * lives there. Nothing is entered, checked or stored.
 */
export function HostCredentialDialog({ provider, method, onClose }: Props) {
  return (
    <Dialog title={TITLE[provider][method]} onClose={onClose}>
      <Body>
        {method === 'api_key' && (
          <p>
            This profile reads the key from the worker environment. Set{' '}
            <code>{provider === 'codex' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'}</code> where the
            separately supervised worker starts. The key stays on the host: it is never entered,
            stored or returned here.
          </p>
        )}
        {method === 'subscription' && provider === 'codex' && (
          <p>
            This profile uses the host’s own sign-in. Sign in with <code>codex login</code> using{' '}
            <code>CODEX_HOME="$INTAKE_AGENT_STATE_ROOT/codex"</code>. That dedicated directory must
            have no custom configuration, plugins or skills.
          </p>
        )}
        {method === 'subscription' && provider === 'claude' && (
          <p>
            This profile uses the host’s own sign-in. Sign in with <code>claude auth login</code> on
            the host as the worker’s user. Nothing is copied or stored here.
          </p>
        )}
        <Actions>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </Actions>
      </Body>
    </Dialog>
  )
}

const Body = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[5]};
  p {
    margin: 0;
  }
`

const Actions = styled.div`
  display: flex;
  justify-content: flex-end;
`
