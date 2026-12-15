import { createContext, useContext } from 'react'
import type { AgentsPage } from '#/components/settings/agents/useAgentsPage'

/** The Settings › Agents draft: its changes, its problems and how a control reports an edit. */
export const AgentsPageContext = createContext<AgentsPage | undefined>(undefined)

export function useAgentsPageDraft() {
  const page = useContext(AgentsPageContext)
  if (!page) {
    throw new Error('agents_page_context_missing')
  }

  return page
}
