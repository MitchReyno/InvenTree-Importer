import { renderHook } from '@testing-library/react'
import { createElement, type ComponentProps, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { AgentsPageContext, useAgentsPageDraft } from './AgentsPageContext'

describe('useAgentsPageDraft', () => {
  it('gives what its provider holds', () => {
    // Only its identity is read here.
    const value = {} as ComponentProps<typeof AgentsPageContext.Provider>['value']

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(AgentsPageContext.Provider, { value }, children)

    expect(renderHook(useAgentsPageDraft, { wrapper }).result.current).toBe(value)
  })

  it('refuses to go on without one', () => {
    expect(() => renderHook(useAgentsPageDraft)).toThrow('agents_page_context_missing')
  })
})
