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

test('an answer is not kept once its text is cleared, so it never outranks a later list', async () => {
  const answers = [[category('1', 'Resistors/SMD')], [category('2', 'Resistors/SMD')]]
  const { now, ask } = matching(async () => ({ results: answers.shift()!, exact: null }))
  ask({ input: 'smd' })
  await settle()
  ask({ input: '' })
  const candidates = [category('1', 'Passives/SMD'), category('2', 'Resistors/SMD')]
  ask({ input: 'smd', candidates })
  expect(now().answered).toEqual(candidates)
  await settle()
  expect(now().answered).toEqual([...candidates, category('2', 'Resistors/SMD')])
})

test('records loaded again after an answer are the newer of the two', async () => {
  const before = category('1', 'Resistors/SMD')
  const { now, ask } = matching(async () => ({ results: [before], exact: null }))
  ask({ input: 'smd' })
  await settle()
  expect(now().answered).toEqual([before])
  const moved = category('1', 'Passives/SMD')
  ask({ input: 'smd', candidates: [moved, category('2', 'Resistors/SMD')] })
  expect(now().answered.at(-1)).toMatchObject({ pk: '2' })
  expect(now().matches.find(({ record }) => record.pk === '1')!.record).toEqual(moved)
})

test('records still loading when an answer comes are the older of the two', async () => {
  const renamed = category('1', 'Memory')
  const { now, ask } = matching(async () => ({ results: [renamed], exact: null }))
  ask({ input: 'memory', status: 'loading' })
  await settle()
  ask({ input: 'memory', candidates: [category('1', 'DRAM')] })
  expect(now().matches.map(({ record }) => record)).toEqual([renamed])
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
