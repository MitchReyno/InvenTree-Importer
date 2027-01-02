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

test('a Part InvenTree finds by its part number is offered last, and a number still finds its ID first', async () => {
  const part = (pk: string, name: string): CatalogueRecordDto => ({
    kind: 'part',
    pk,
    name,
    description: '',
    ipn: '',
    active: true,
    virtual: false,
  })

  const byNumber = part('3', 'Fast diode')
  const { found, ask } = matching(async () => ({
    results: [byNumber, part('4', '2904 transistor'), category('5', 'Diodes')],
    exact: part('2904', 'Relay'),
  }))
  ask({ input: '2904' })
  await settle()
  expect(found()).toEqual(['2904', '4', '3'])
})

test('what InvenTree finds by something not shown comes before near spellings it did not find', async () => {
  const candidates = [category('8', 'Drawers'), category('9', 'Diodes')]
  const results = [category('5', 'Bin')]
  const { found, ask } = matching(async () => ({ results, exact: null }), { candidates })
  ask({ input: 'drawrs', candidates })
  await settle()
  expect(found()).toEqual(['5', '8'])
  // Too short to match within a name, which InvenTree did.
  ask({ input: 'in', candidates })
  await settle()
  expect(found()).toEqual(['5'])
})

test('a number or short IPN finds a loaded Part when the search fails', async () => {
  const part = { ...category('3', 'Relay'), kind: 'part' as const, active: true, virtual: false }
  const candidates = [
    { ...part, ipn: '100234' },
    category('4', '100234-A'),
    { ...part, pk: '5', ipn: 'R1' },
  ]
  const { found, ask } = matching(async () => Promise.reject(new Error('unavailable')), {
    candidates,
  })
  ask({ input: '100234', candidates })
  await settle()
  expect(found()).toEqual(['4', '3'])
  ask({ input: 'r1', candidates })
  await settle()
  expect(found()).toEqual(['5'])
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

test('a change under way keeps what was found but not what was missing, until asked again', async () => {
  const candidates = [category('7', 'Relays')]
  const search = vi.fn<PickerSearch>(async () => ({
    results: [category('70', 'Diodes 7')],
    exact: null,
    absent: '7',
  }))
  const { found, now, ask } = matching(search, { candidates })

  const known = (hint: number, more: Partial<Asked> = {}) =>
    ask({ input: '7', candidates, check: { at: 1, standing: 'current', hint }, ...more })

  known(1)
  await settle()
  expect(found()).toEqual(['70'])

  known(2, { status: 'unavailable' })
  expect(found()).toContain('7')
  expect(found()).toContain('70')
  expect(now()).toMatchObject({ searched: false, absent: undefined })
  await settle()
  expect(search).toHaveBeenCalledTimes(1)

  known(2)
  await settle()
  expect(search).toHaveBeenCalledTimes(2)
  expect(found()).toEqual(['70'])
})

test('changes that keep coming never starve a slow search', async () => {
  const search = vi.fn<PickerSearch>(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve({ results: [category('2', 'Relays')], exact: null }), 1_000)
      }),
  )
  const { found, now, ask } = matching(search)
  for (let hint = 1; hint <= 12; hint += 1) {
    ask({ input: 'relay', check: { at: 1, standing: 'updating', hint } })
    await act(() => vi.advanceTimersByTimeAsync(200))
  }
  expect(found()).toEqual(['2'])
  await act(() => vi.advanceTimersByTimeAsync(3_000))
  expect(now()).toMatchObject({ searching: false, searched: true })
})

test('partial records say how many of how many', () => {
  expect(coverageText({ loaded: 500, total: 1200, truncated: true }, 'categories')).toContain(
    '500 of 1,200 categories',
  )
  expect(coverageText({ loaded: 5, total: 5, truncated: false }, 'categories')).toBe('')
  expect(coverageText(null, 'categories')).toBe('')
})
