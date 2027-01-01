import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { useRefusals } from './useRefusals'

const renderRefusals = () => renderHook(() => useRefusals<'claude' | 'codex'>()).result

test('a refusal is said for its own action until that action’s next press', () => {
  const refusals = renderRefusals()
  act(() => refusals.current.press('claude')('Busy.'))
  expect(refusals.current.said('claude')).toBe('Busy.')
  expect(refusals.current.said('codex')).toBeNull()

  act(() => void refusals.current.press('codex'))
  expect(refusals.current.said('claude')).toBe('Busy.')
  act(() => void refusals.current.press('claude'))
  expect(refusals.current.said('claude')).toBeNull()
})

test('only the last press’s refusal is said', () => {
  const refusals = renderRefusals()
  let first!: (text: string) => void
  let second!: (text: string) => void
  act(() => {
    first = refusals.current.press('claude')
    second = refusals.current.press('claude')
  })
  act(() => first('First.'))
  expect(refusals.current.said('claude')).toBeNull()
  act(() => second('Second.'))
  expect(refusals.current.said('claude')).toBe('Second.')
})

test('ending an action drops what is said and the answer still out', () => {
  const refusals = renderRefusals()
  let refused!: (text: string) => void
  act(() => {
    refusals.current.press('codex')('Busy.')
    refused = refusals.current.press('claude')
  })
  act(() => refusals.current.end('claude', 'codex'))
  act(() => refused('Late.'))
  expect(refusals.current.said('claude')).toBeNull()
  expect(refusals.current.said('codex')).toBeNull()
})
