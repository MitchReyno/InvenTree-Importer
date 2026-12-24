import type { ReactElement } from 'react'
import { expect, vi } from 'vitest'
import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { credentialView, type CredentialInputs } from '#/components/settings/agents/credential-view'
import type { AgentsPage } from '#/components/settings/agents/useAgentsPage'
import { AgentsPageContext } from '#/context'
import { hold } from './credential-api'
import { render } from './render'

/** A checked credential the draft holds, unsaved. */
export const drafted = { kind: 'hold', hold: hold(1) } as const

/** No credential client call is expected: nothing here gets as far as a check. */
export const noChecks = {} as ReturnType<typeof agentsClient>

type Shown = { provider: AgentProviderId; method: AgentCredentialMethod }

/** Renders over a page draft that knows this of one credential, and refuses to be asked of another. */
export function renderOnPage(ui: ReactElement, known: Partial<CredentialInputs>, shown: Shown) {
  const calls = { setCredential: vi.fn(), undoCredential: vi.fn() }
  const view = credentialView({
    draft: null,
    applied: undefined,
    sent: null,
    sending: false,
    status: false,
    failed: false,
    ...known,
  })
  const page = {
    form: {
      watch: (field: string) => {
        expect(field).toBe(`providers.${shown.provider}.authentication`)

        return shown.method
      },
    },
    credential: (provider: AgentProviderId, method: AgentCredentialMethod) => {
      expect({ provider, method }).toEqual(shown)

      return view
    },
    ...calls,
  } as unknown as AgentsPage
  render(<AgentsPageContext.Provider value={page}>{ui}</AgentsPageContext.Provider>)

  return calls
}
