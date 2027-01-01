import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CatalogueRecordDto } from '@invimport/contracts'
import { coverageText, useReferenceMatches, type PickerSearch } from './useReferenceMatches'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const category = (pk: string, path: string): CatalogueRecordDto => ({
  kind: 'category',
  pk,
  name: path.split('/').at(-1)!,
  description: '',
  path,
  parent_pk: null,
  structural: false,
})

type Asked = Parameters<typeof useReferenceMatches>[0]

function matching(search: PickerSearch, first: Partial<Asked> = {}) {
  const asked: Asked = { input: '', candidates: [], status: 'ready', search, ...first }
  const view = renderHook((next: Asked) => useReferenceMatches(next), { initialProps: asked })
  return {
    found: () => view.result.current.matches.map(({ record }) => record.pk),
    now: () => view.result.current,
    ask: (next: Partial<Asked>) => view.rerender({ ...asked, ...next }),
  }
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(300))

test('what InvenTree finds joins the loaded records, an exact ID first', async () => {
  const exact = category('7', 'Relays')
  const search = vi.fn<PickerSearch>(async () => ({ results: [category('2', 'Diodes')], exact }))
  const { found, ask } = matching(search, { candidates: [category('1', 'Diodes'), exact] })
  expect(found()).toEqual(['1', '7'])
  expect(search).not.toHaveBeenCalled()

  ask({ input: ' 7 ', candidates: [category('1', 'Diodes'), exact] })
  await settle()
  expect(search).toHaveBeenCalledExactlyOnceWith('7', expect.any(AbortSignal))
  expect(found()).toEqual(['7'])
})

test('a loaded record InvenTree no longer has under the ID typed is not offered', async () => {
  const candidates = [category('7', 'Relays'), category('70', 'Diodes')]
  const { found, ask } = matching(
    async () => ({ results: [category('7', 'Relays 7')], exact: null, absent: '7' }),
    { candidates },
  )
  ask({ input: '7', candidates })
  expect(found()).toContain('7')
  await settle()
  expect(found()).not.toContain('7')

  ask({ input: '', candidates })
  expect(found()).toEqual(['7', '70'])
})

test('a word of the path finds a record', async () => {
  const { found, ask } = matching(async () => ({
    results: [category('2', 'Modules/Memory')],
    exact: null,
  }))
  ask({ input: 'modules' })
  await settle()
  expect(found()).toEqual(['2'])
})

test('a failed search is told apart from one that found nothing', async () => {
  const failing = matching(async () => {
    throw new Error('catalogue_unavailable')
  })
  failing.ask({ input: 'relay' })
  await settle()
  expect(failing.now()).toMatchObject({ matches: [], searching: false, searchFailed: true })

  const empty = matching(async () => ({ results: [], exact: null }))
  empty.ask({ input: 'relay' })
  await settle()
  expect(empty.now()).toMatchObject({ matches: [], searchFailed: false })
})

test('nothing is asked while InvenTree is unavailable', async () => {
  const search = vi.fn<PickerSearch>()
  const { now, ask } = matching(search)
  ask({ input: 'relay', status: 'unavailable' })
  await settle()
  expect(search).not.toHaveBeenCalled()
  expect(now().searching).toBe(false)
})

test('partial records say how many of how many', () => {
  expect(coverageText({ loaded: 500, total: 1200, truncated: true }, 'categories')).toContain(
    '500 of 1,200 categories',
  )
  expect(coverageText({ loaded: 5, total: 5, truncated: false }, 'categories')).toBe('')
  expect(coverageText(null, 'categories')).toBe('')
})
