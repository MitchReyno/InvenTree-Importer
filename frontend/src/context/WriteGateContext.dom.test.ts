import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { expect, it } from 'vitest'
import { createWriteGate } from '#/lifecycle/write-gate'
import { useWritesBlocked, WriteGateContext } from './WriteGateContext'

it('useWritesBlocked follows the latch, and allows writes where there is none', () => {
  const gate = createWriteGate()

  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(WriteGateContext.Provider, { value: gate }, children)

  const { result } = renderHook(useWritesBlocked, { wrapper })

  expect(result.current).toBeNull()
  act(() => gate.latch('update_required'))
  expect(result.current).toBe('update_required')
  expect(renderHook(useWritesBlocked).result.current).toBeNull()
})
