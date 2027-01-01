import { describe, expect, it } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  CatalogueRecordDto,
} from '@invimport/contracts'
import { identityBatch, identityId } from '#/test/identity-batch'
import { heldCategories, matchingGroups, unreadCategories } from './category-options'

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

type Category = Extract<CatalogueRecordDto, { kind: 'category' }>

const record = (pk: string, path: string, structural = false): Category => ({
  kind: 'category',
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

describe('matchingGroups', () => {
  const NAMES = [
    'Resistors',
    'Transistors',
    'Thyristors',
    'Inductors',
    'Connectors',
    'Capacitors',
    'Regulators',
    'Diodes',
  ]

  const path = (name: string) => `Electronics/${name}`

  const all = NAMES.map((name, index) => record(String(index + 100), path(name)))

  /**
   * What is listed for the typed text, with InvenTree answering `records`, near spellings too, and
   * `loaded` the categories the page had from it before.
   */
  function listed(
    typed: string,
    batch: CaptureSnapshotDto,
    records = all,
    loaded: typeof all = [],
  ) {
    return matchingGroups(
      heldCategories(batch, { ...forPart, records, answered: [...loaded, ...records] }),
      unreadCategories(batch, records, { forPart: true, answered: [...loaded, ...records] }),
      records,
      typed,
    ).flatMap(({ options }) => options)
  }

  it('a draft typed by its name leads a longer name in InvenTree', () => {
    const [first] = listed('sensors', holding(), [record('7', 'Sensors ICs')])
    expect(first.value).toBe(`draft:${DRAFT}`)
  })

  it('a typed name or path leads, however the batch read the others', () => {
    const tree = [
      record('1', 'Passives'),
      record('2', 'Passives/Resistors'),
      record('3', 'Passives/Resistors/SMD'),
      record('4', 'Passives/Resistors/Thin resistors'),
      record('5', 'Résistances'),
      record('6', 'Resistors passives'),
    ]
    // As read now, before paths were kept, before it moved, and before it was renamed.
    const reads = [
      (held: (typeof tree)[number]) => read(1, held.pk, held.name, { path: held.path }),
      (held: (typeof tree)[number]) => read(1, held.pk, held.name),
      (held: (typeof tree)[number]) => read(1, held.pk, held.name, { path: `Old/${held.name}` }),
      (held: (typeof tree)[number]) => read(1, held.pk, 'Earlier name', { path: 'Earlier name' }),
    ]
    for (const held of tree) {
      for (const [how, readAs] of reads.entries()) {
        const batch = holding(readAs(held))
        for (const wanted of tree) {
          for (const typed of [wanted.path, wanted.path.toUpperCase(), wanted.name]) {
            const [first] = listed(typed, batch, tree)
            expect(first.pk, `${held.path} held as ${how}, ${typed}`).toBe(wanted.pk)
          }
        }
      }
      const batch = holding(reads[0](held))
      expect(listed('smd passives', batch, tree)[0].pk).toBe('3')
      expect(listed('resistances', batch, tree)[0].pk).toBe('5')
    }
  })

  it('lists the same whether or not it knows the records that didn’t match, when none changed', () => {
    const tree = ['ICs', 'ICs/Memory', 'Modules', 'Modules/Memory', 'Memory'].map((path, at) => ({
      ...record(String(at + 1), path),
      parent_pk: path.startsWith('ICs/') ? '1' : path.startsWith('Modules/') ? '3' : null,
    }))
    // InvenTree sent no path for the second, so the server gives its name.
    const sent = tree.map((item) => (item.pk === '2' ? { ...item, path: item.name } : item))
    for (let held = 0; held < 2 ** tree.length; held += 1) {
      const reads = tree.flatMap((item, at) =>
        held & (2 ** at)
          ? [read(at + 1, item.pk, item.name, item.pk === '4' ? {} : { path: item.path })]
          : [],
      )
      for (const typed of ['ic', 'em', 'mod', 'memory', 'ics/memory', 'modules/memory']) {
        const records = sent.filter(({ path }) => path.toLowerCase().includes(typed)).slice(0, 1)
        expect(listed(typed, holding(...reads), records, sent), `${held}, ${typed}`).toEqual(
          listed(typed, holding(...reads), records, records),
        )
      }
    }
  })

  describe('a category made where the batch read another', () => {
    const SMD = 'Resistors/SMD'
    // InvenTree refuses two of one name under one parent (category_create_duplicate_under_parent.json).
    const there = record('2', SMD)
    const held = read(1, '1', 'SMD', { path: SMD })

    it.each([
      ['moved', SMD, [record('1', 'Passives/SMD')]],
      ['renamed', SMD, [record('1', 'Resistors/Surface mount')]],
      ['renamed', 'SMD', [record('1', 'Resistors/Surface mount')]],
      ['moved, the page having loaded it before that', SMD, [record('2', 'Old'), record('1', SMD)]],
      ['moved or renamed, InvenTree having more than the page loads', SMD, []],
      ['renamed, InvenTree having more than the page loads', 'SMD', []],
    ])('leads the one since %s, for “%s”', (_how, typed, loaded) => {
      const options = listed(typed, holding(held), [there], loaded)
      expect(options.map(({ pk }) => pk)).toEqual(['2', '1'])
    })

    it('leads one not read yet whose loaded record is from before the change', () => {
      const earlier = record('1', SMD)
      const options = listed(SMD, holding(), [earlier, there], [earlier])
      expect(options.map(({ pk }) => pk)).toEqual(['2', '1'])
    })

    it.each([
      // The server gives the name alone for a category InvenTree sends no path for.
      [
        'one below another sent without its path',
        'Memory',
        { ...record('2', 'Memory'), parent_pk: '9' },
      ],
      [
        'one whose name holds a “/”',
        'ICs/Memory',
        { ...record('2', 'ICs/Memory'), name: 'ICs/Memory' },
      ],
    ])('doesn’t lead %s', (_which, path, other) => {
      const batch = holding(read(1, '1', 'Memory', { path }))
      expect(listed(path, batch, [record('1', path), other])[0]!.value).toBe(identityId(1))
    })

    it('doesn’t lead one below a category, when the batch’s own name holds the “/”', () => {
      const own = read(1, '1', 'ICs/Memory', { path: 'ICs/Memory' })
      expect(listed('ics/memory', holding(own), [record('2', 'ICs/Memory')])[0]!.value).toBe(
        identityId(1),
      )
    })

    it.each([
      ['loaded first', ['1', '2']],
      ['loaded last', ['2', '1']],
    ])('doesn’t lead one InvenTree now sends without its path, %s', (_order, pks) => {
      const batch = holding(read(1, '1', 'Memory', { path: 'ICs/Memory' }))
      const sent = [{ ...record('1', 'Memory'), parent_pk: '9' }, record('2', 'Memory')]
      const records = pks.map((pk) => sent.find((item) => item.pk === pk)!)
      expect(listed('memory', batch, records)[0]!.value).toBe(identityId(1))
    })

    it('keeps its lead on its name, which it has after moving', () => {
      const batch = holding(
        read(1, '1', 'SMD', { path: SMD }),
        read(2, '2', 'SMD', { path: 'Capacitors/SMD' }),
      )
      const loaded = [record('1', 'Passives/SMD'), record('2', 'Capacitors/SMD')]
      expect(listed('md', batch, [], loaded).map(({ value }) => value)).toEqual([
        identityId(1),
        identityId(2),
      ])
    })

    it('loses its lead on a name it no longer has', () => {
      const batch = holding(
        read(1, '1', 'SMD', { path: SMD }),
        read(2, '2', 'SMD', { path: 'Capacitors/SMD' }),
      )
      const loaded = [record('1', 'Resistors/Chip'), record('2', 'Capacitors/SMD')]
      expect(listed('md', batch, [], loaded)[0]!.value).toBe(identityId(2))
    })

    it('leads it once the batch has read both', () => {
      const batch = holding(held, read(2, '2', 'SMD', { path: SMD }))
      const options = listed(SMD, batch, [there], [record('1', 'Passives/SMD')])
      expect(options.map(({ value }) => value)).toEqual([identityId(2), identityId(1)])
    })

    it('doesn’t lead one that was moved and still has the name typed', () => {
      const moved = record('1', 'Passives/SMD')
      expect(listed('smd', holding(held), [there, moved])[0]!.value).toBe(identityId(1))
    })

    it('doesn’t lead the one the batch read where it still is', () => {
      const memory = read(1, '1', 'SMD', { path: 'Passives/SMD' })
      const records = [record('1', 'Passives/SMD'), there]
      expect(listed('smd', holding(memory), records)[0]!.value).toBe(identityId(1))
    })
  })

  it('a held category is found by the path InvenTree has only when InvenTree matched it', () => {
    // Else its kind, which only a match corrects, would be out of date too.
    const memory = record('1', 'ICs/Memory', true)
    expect(listed('ic', holding(read(1, '1', 'Memory')), [], [memory])).toEqual([])
  })

  it('a typed name leads, whichever others the batch holds', () => {
    for (const held of all) {
      for (const wanted of all) {
        const batch = holding(read(1, held.pk, held.name, { path: held.path }))
        expect(listed(wanted.name, batch)[0].pk, `${held.name}, ${wanted.name}`).toBe(wanted.pk)
      }
    }
  })

  it('a name comes before a path that holds it, held or not', () => {
    const leds = read(1, '81', 'LEDs', { path: 'Diodes/LEDs' })
    const records = [record('82', 'Diodes'), record('81', 'Diodes/LEDs')]
    for (const typed of ['Diodes', 'diod']) {
      expect(listed(typed, holding(leds), records).map(({ known }) => known[0].name)).toEqual([
        'Diodes',
        'LEDs',
      ])
    }
    const both = holding(leds, read(2, '82', 'Diodes', { path: 'Diodes' }))
    expect(listed('diodes', both, records).map(({ known }) => known[0].name)).toEqual([
      'Diodes',
      'LEDs',
    ])
  })

  it('a name that can’t be chosen doesn’t bring its weaker neighbours forward', () => {
    const batch = holding(
      read(1, '81', 'Diodes', { path: 'Diodes', structural: true }),
      read(2, '82', 'LEDs', { path: 'Diodes/LEDs' }),
    )
    const records = [record('81', 'Diodes', true), record('83', 'Zener diodes')]
    const first = listed('diodes', batch, records).find(({ disabled }) => !disabled)
    expect(first?.known[0].name).toBe('Zener diodes')
  })

  it('a whole ID, or every word, matches; the batch’s own lead when nothing is typed', () => {
    const batch = holding(read(1, '81', 'Memory', { path: 'ICs/Memory' }))

    const names = (typed: string) => listed(typed, batch, []).map(({ known }) => known[0].name)

    expect(names('mem ics')).toEqual(['Memory'])
    expect(names('mem modules')).toEqual([])
    expect(names(' 81 ')).toEqual(['Memory'])
    expect(names('8')).toEqual([])
    expect(listed('', batch)[0].known[0].name).toBe('Memory')
  })
})
