import { renderHook } from '@testing-library/react'
import { createElement, type ComponentProps, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { ServerScopeContext, useServerScope } from './ServerScopeContext'

describe('useServerScope', () => {
  it('gives what its provider holds', () => {
    // Only its identity is read here.
    const value = {} as ComponentProps<typeof ServerScopeContext.Provider>['value']

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ServerScopeContext.Provider, { value }, children)

    expect(renderHook(useServerScope, { wrapper }).result.current).toBe(value)
  })

  it('refuses to go on without one', () => {
    expect(() => renderHook(useServerScope)).toThrow('server_scope_required')
  })
})
