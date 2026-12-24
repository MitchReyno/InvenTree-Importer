import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { chat, H, history, question } from '#/test/session-history'
import { useQuestionsWithDrafts } from './useQuestionsWithDrafts'

const [asked, first, last, newest] = [
  question(2, 20),
  chat(1, 10, 'First'),
  chat(3, 30, 'Last'),
  chat(4, 40, 'Newest'),
]

describe('useQuestionsWithDrafts', () => {
  const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id)

  const follow = (dirty: (id: string) => boolean) =>
    renderHook(({ held }) => useQuestionsWithDrafts(held, dirty).entries, {
      initialProps: { held: history([last, asked, first]) },
    })

  it('keeps a question whose answer is being written when a refresh drops it, in its place', () => {
    const { rerender, result } = follow((id) => id === H.question)
    expect(ids(result.current)).toEqual(ids([last, asked, first]))

    rerender({ held: history([newest, last, first]) })
    expect(ids(result.current)).toEqual(ids([newest, last, asked, first]))
    rerender({ held: history([newest, last]) })
    expect(ids(result.current)).toEqual(ids([newest, last, asked]))
    rerender({ held: history([newest, last, asked, first]) })
    expect(ids(result.current)).toEqual(ids([newest, last, asked, first]))
  })

  it('lets one go that has no draft, and any other entry', () => {
    const { rerender, result } = follow(() => false)
    rerender({ held: history([newest]) })

    expect(ids(result.current)).toEqual(ids([newest]))
  })

  it('has no entries before the history is read', () => {
    expect(renderHook(() => useQuestionsWithDrafts(undefined, () => true)).result.current).toEqual({
      entries: [],
    })
  })
})
