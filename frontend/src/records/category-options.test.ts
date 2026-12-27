import { describe, expect, it } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { identityBatch, identityId } from '#/test/identity-batch'
import { categoryMatches, heldCategories, unreadCategories } from './category-options'

const base = identityBatch()
const DRAFT = identityId(950)

function read(
  n: number,
  pk: string,
  label: string,
  more: Partial<CaptureObservationDto> = {},
): CaptureObservationDto {
  return {
    id: identityId(n),
    model: 'category',
    pk,
    target_context_id: base.target_context_id,
    label,
    observed_at: '2026-12-01T00:00:00.000Z',
    mapping: { kind: 'category' },
    ...more,
  }
}

const holding = (...observations: CaptureObservationDto[]): CaptureSnapshotDto => ({
  ...base,
  observations,
  catalogue_drafts: [
    { draft_id: DRAFT, kind: 'category', value: { name: 'Sensors', parent: null } },
  ] as unknown as CaptureSnapshotDto['catalogue_drafts'],
})

const record = (pk: string, path: string, structural = false) => ({
  kind: 'category' as const,
  pk,
  name: path.split('/').at(-1)!,
  description: '',
  path,
  parent_pk: null,
  structural,
})

const forPart = { forPart: true, value: '' }

const labels = (options: { label: string }[]) => options.map(({ label }) => label)

describe('heldCategories', () => {
  it('tells categories of one name apart by path, or by ID when none was kept', () => {
    const batch = holding(
      read(1, '81', 'Memory', { path: 'ICs/Memory' }),
      read(2, '82', 'Memory', { path: 'Modules/Memory' }),
      read(3, '83', 'Diodes'),
      read(4, '84', 'Diodes'),
      read(5, '85', 'Passives', { path: 'Passives' }),
    )
    expect(labels(heldCategories(batch, forPart))).toEqual([
      'Memory · ICs/Memory',
      'Memory · Modules/Memory',
      'Diodes · #83',
      'Diodes · #84',
      'Passives',
      expect.stringContaining('Sensors'),
    ])
  })

  it('lists a category read twice once: the latest, or the one chosen', () => {
    const batch = holding(read(1, '81', 'Memory'), read(2, '81', 'Memory'))

    const values = (value: string) =>
      heldCategories(batch, { forPart: true, value }).map((option) => option.value)

    expect(values('')).toEqual([identityId(2), `draft:${DRAFT}`])
    expect(values(identityId(1))).toEqual([identityId(1), `draft:${DRAFT}`])
  })

  it('offers a parent-only category to a new category and not to a Part', () => {
    const batch = holding(read(1, '81', 'Semiconductors', { structural: true }))
    expect(heldCategories(batch, forPart)[0]).toMatchObject({
      label: 'Semiconductors · holds only subcategories',
      disabled: true,
    })
    expect(heldCategories(batch, { forPart: false, value: '' })[0]).toMatchObject({
      label: 'Semiconductors',
      disabled: false,
    })
  })

  it('leaves out the category or draft that can’t be the answer', () => {
    const batch = holding(read(1, '81', 'Memory'), read(2, '82', 'Diodes'))

    const without = (exclude: Parameters<typeof heldCategories>[1]['exclude']) =>
      heldCategories(batch, { ...forPart, exclude }).map((option) => option.value)

    expect(without({ draft_id: DRAFT, kind: 'category' })).toEqual([identityId(1), identityId(2)])
    const memory = {
      observation_id: identityId(9),
      target_context_id: base.target_context_id,
      model: 'category' as const,
      pk: '81',
    }
    expect(without(memory)).toEqual([identityId(2), `draft:${DRAFT}`])
    const found = [record('81', 'Memory'), record('90', 'Relays')]
    expect(labels(unreadCategories(batch, found, { forPart: true, exclude: memory }))).toEqual([
      'Relays · #90',
    ])
  })
})

describe('a held category whose kind changed in InvenTree', () => {
  const chosen = identityId(1)

  it.each([
    { was: true, now: false },
    { was: false, now: true },
    { was: undefined, now: true },
  ])('is offered to a Part as InvenTree has it: $was, now $now', ({ was, now }) => {
    const batch = holding(read(1, '81', 'ICs', { structural: was }))
    const records = [record('81', 'ICs', now)]

    const held = (value: string) =>
      heldCategories(batch, { forPart: true, value, records }).map((option) => option.value)

    expect(held('')).toEqual([`draft:${DRAFT}`])
    // The choice made stays shown until another replaces it.
    expect(held(chosen)).toEqual([chosen, `draft:${DRAFT}`])
    expect(unreadCategories(batch, records, { forPart: true })).toMatchObject([
      { value: 'inventree:81', disabled: now },
    ])
  })

  it('stays held for a new category’s parent, which any kind can be', () => {
    const batch = holding(read(1, '81', 'ICs', { structural: true }))
    const records = [record('81', 'ICs')]
    expect(heldCategories(batch, { forPart: false, value: '', records })[0]!.value).toBe(chosen)
    expect(unreadCategories(batch, records, { forPart: false })).toEqual([])
  })
})

describe('unreadCategories', () => {
  it('leaves out what the batch holds in its own target', () => {
    const batch = holding(
      read(1, '81', 'Memory'),
      read(2, '82', 'Diodes', { target_context_id: identityId(77) }),
    )
    const found = [record('81', 'ICs/Memory'), record('82', 'Diodes')]
    expect(labels(unreadCategories(batch, found, { forPart: true }))).toEqual(['Diodes · #82'])
  })

  it('marks one that holds only subcategories', () => {
    const [option] = unreadCategories(holding(), [record('7', 'ICs', true)], { forPart: true })
    expect(option).toMatchObject({ label: 'ICs · #7 · holds only subcategories', disabled: true })
  })
})

it('typed text matches every word of the label, or the whole ID', () => {
  const option = { label: 'Memory · ICs/Memory', pk: '81' }
  expect(categoryMatches(option, 'mem ics')).toBe(true)
  expect(categoryMatches(option, 'mem modules')).toBe(false)
  expect(categoryMatches(option, ' 81 ')).toBe(true)
  expect(categoryMatches(option, '8')).toBe(false)
  expect(categoryMatches(option, '')).toBe(true)
})
