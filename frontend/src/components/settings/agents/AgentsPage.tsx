import { useEffect, useRef, type ReactNode } from 'react'
import styled from 'styled-components'
import type {
  AgentCredentialMethod,
  AgentProviderId,
  AgentSettingsDto,
  CredentialFacts,
} from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { PageStack, VisuallyHidden } from '#/components/ui'
import { AgentsPageContext } from '#/context'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { LeaveDialog } from './LeaveDialog'
import { credentialKey, credentialNoun, heldCredentials, type ChangeKey } from './page-draft'
import { PageSaveBar } from './PageSaveBar'
import { PROVIDER_LABEL } from './provider-form'
import { useAgentsPage, type AgentsPage as AgentsPageDraft } from './useAgentsPage'

type Props = {
  client: ReturnType<typeof agentsClient>
  /** The settings read this visit, which an untouched page follows. */
  loaded: AgentSettingsDto
  presence: CredentialFacts['presence']
  inPlace: (provider: AgentProviderId, method: AgentCredentialMethod) => boolean | undefined
  publish: (settings: AgentSettingsDto) => void
  onSaved: (changes: readonly ChangeKey[]) => void
  onCredentialConflict: () => Promise<unknown>
  onSavedAfterLeaving: () => void
  onDirtyChange: (dirty: boolean, beforeLeave?: BeforeLeave) => void
  /** The page's subsections, which read and write the draft through its context. */
  children: (page: AgentsPageDraft) => ReactNode
}

/**
 * Settings › Agents as one draft with one Save: provides the draft to the subsections, and shows
 * its Save bar and the prompt asked before leaving with unsaved changes.
 */
export function AgentsPage({ children, ...options }: Props) {
  const page = useAgentsPage(options)
  // A credential a sent save carries isn't dropped by leaving: that save may put it in use.
  const dropped = page.leaving?.dropped ?? []
  const held = heldCredentials(page.values)
    .filter(({ provider, method }) => dropped.includes(credentialKey(provider, method)))
    .map(
      ({ provider, method }) =>
        `${PROVIDER_LABEL[provider as AgentProviderId]}’s checked new ${credentialNoun(provider, method)}`,
    )

  const body = useRef<HTMLDivElement>(null)
  const { savedTimes } = page
  // Syncs DOM focus with a confirmed save: the bar that held it is gone, so it returns to the page.
  useEffect(() => {
    if (savedTimes > 0 && document.activeElement === document.body) {
      body.current?.focus()
    }
  }, [savedTimes])

  return (
    <AgentsPageContext.Provider value={page}>
      {/* A save locks the page; its edits are already in the request. */}
      <Body ref={body} tabIndex={-1} inert={page.busy}>
        {children(page)}
      </Body>
      <VisuallyHidden role="status">{page.announced ? 'Agent settings saved.' : ''}</VisuallyHidden>
      <PageSaveBar />
      {page.leaving && (
        <LeaveDialog
          sent={page.leaving.sent}
          count={page.leaving.count}
          held={held}
          onKeep={() => page.leaving?.answer(false)}
          onLeave={() => page.leaving?.answer(true)}
        />
      )}
    </AgentsPageContext.Provider>
  )
}

/** Stacks the subsections as the section does, so wrapping them changes no spacing. */
const Body = styled(PageStack)`
  &:focus {
    outline: none;
  }
`
