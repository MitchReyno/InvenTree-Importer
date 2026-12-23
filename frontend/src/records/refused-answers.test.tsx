import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  forgetRefused,
  keepRefused,
  refusedKey,
  useRefusedAnswer,
  type RefusedAnswer,
} from './refused-answers'

const answer: RefusedAnswer = {
  answering: { basis: 'a'.repeat(64) },
  draft: { mpn: 'LTST-C191KRKT', manufacturer: 'Kingbright', name: 'Red LED', categoryId: '' },
}

describe('refused answers', () => {
  afterEach(() => forgetRefused(''))

  it('gives a lot’s refused answer to whatever is mounted, until it is forgotten', () => {
    const key = refusedKey('batch-1', 'lot-1')
    const { result } = renderHook(() => useRefusedAnswer(key))
    expect(result.current).toBeUndefined()
    act(() => keepRefused(key, answer))
    expect(result.current).toBe(answer)
    act(() => forgetRefused(key))
    expect(result.current).toBeUndefined()
  })

  it('forgets one batch’s answers and leaves another’s', () => {
    const [one, other] = [refusedKey('batch-1', 'lot-1'), refusedKey('batch-2', 'lot-1')]
    keepRefused(one, answer)
    keepRefused(other, answer)
    forgetRefused('batch-1')
    expect(renderHook(() => useRefusedAnswer(one)).result.current).toBeUndefined()
    expect(renderHook(() => useRefusedAnswer(other)).result.current).toBe(answer)
  })
})
