import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useKeptFields } from './useKeptFields'

describe('useKeptFields', () => {
  it('lists the fields with an unsaved answer, and is unchanged by news it has', () => {
    const { result } = renderHook(() => useKeptFields())
    const empty = result.current.kept
    act(() => result.current.onKept('quantity', false))
    expect(result.current.kept).toBe(empty)
    act(() => result.current.onKept('quantity', true))
    act(() => result.current.onKept('mpn', true))
    expect([...result.current.kept]).toEqual(['quantity', 'mpn'])
    act(() => result.current.onKept('quantity', false))
    expect([...result.current.kept]).toEqual(['mpn'])
  })
})
