import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  forgetSent,
  keepSent,
  refuseSent,
  sentKey,
  useSentAnswer,
  useSentLots,
  type SentAnswer,
} from './sent-answers'

const answer: SentAnswer = {
  answering: { basis: 'a'.repeat(64) },
  edits: { mpn: 'LTST-C191KRKT', manufacturer: 'Kingbright' },
  makerSet: true,
  sending: true,
}

describe('sent answers', () => {
  afterEach(() => forgetSent(''))

  it('gives a lot’s sent answer to whatever is mounted, until it is forgotten', () => {
    const key = sentKey('batch-1', 'lot-1')
    const { result } = renderHook(() => useSentAnswer(key))
    expect(result.current).toBeUndefined()
    act(() => keepSent(key, answer))
    expect(result.current).toBe(answer)
    act(() => forgetSent(key))
    expect(result.current).toBeUndefined()
  })

  it('reopens a refused answer, but not one discarded while it was out', () => {
    const key = sentKey('batch-1', 'lot-1')
    keepSent(key, answer)
    refuseSent(key)
    const { result } = renderHook(() => useSentAnswer(key))
    expect(result.current).toEqual({ ...answer, sending: false })
    act(() => forgetSent(key))
    act(() => refuseSent(key))
    expect(result.current).toBeUndefined()
  })

  it('lists a batch’s lots with a sent answer', () => {
    keepSent(sentKey('batch-1', 'lot-1'), answer)
    keepSent(sentKey('batch-2', 'lot-2'), answer)
    const { result } = renderHook(() => useSentLots('batch-1'))
    expect([...result.current]).toEqual(['lot-1'])
  })

  it('forgets one batch’s answers and leaves another’s', () => {
    const [one, other] = [sentKey('batch-1', 'lot-1'), sentKey('batch-2', 'lot-1')]
    keepSent(one, answer)
    keepSent(other, answer)
    forgetSent('batch-1')
    expect(renderHook(() => useSentAnswer(one)).result.current).toBeUndefined()
    expect(renderHook(() => useSentAnswer(other)).result.current).toBe(answer)
  })
})
