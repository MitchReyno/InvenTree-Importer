import { assert, describe, test } from 'vitest'
import type { CatalogueReader } from '#/capture/catalogue.ts'
import type { CatalogueRecordLookup } from '#/capture/catalogue.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import type { LinkedTemplate, ListedTemplate, MatchCompany } from '#/inventory/match-reads.ts'
import { inventreeLookups, type LookupReaders } from './inventree.service.ts'
import type { FoundCompany, FoundRecord } from './lookup-model.ts'

const unused: LookupReaders = {
  catalogue: {} as CatalogueReader,
  match: {} as LookupReaders['match'],
  link: async () => 'not_found',
}

const company = (pk: number, name: string, manufacturer = true): MatchCompany => ({
  pk: String(pk),
  name,
  email: null,
  is_manufacturer: manufacturer,
  is_supplier: !manufacturer,
})

/** Match's company reads over `answers`, by the text searched for. */
function companies(answers: Record<string, { rows: MatchCompany[]; count?: number } | null>) {
  const asked: string[] = []
  const list = async ({ search, limit }: { search: string; limit: number }) => {
    asked.push(search)
    const answer = answers[search]
    return answer
      ? {
          kind: 'found',
          count: answer.count ?? answer.rows.length,
          rows: answer.rows.slice(0, limit),
        }
      : { kind: 'unavailable', reason: 'transport' }
  }
  const match = { list } as unknown as LookupReaders['match']
  const lookups = inventreeLookups({ ...unused, match })
  return { asked, search: (query: string) => lookups.search('company', query) }
}

const names = ({ matches }: { matches: FoundRecord[] }) =>
  matches.map((found) => (found as FoundCompany).name)

describe('searching InvenTree for a company', () => {
  test('a name with no ending to drop is searched once', async () => {
    const { asked, search } = companies({ Zilog: { rows: [company(1, 'Zilog')] } })
    assert.deepEqual(names(await search('Zilog')), ['Zilog'])
    assert.deepEqual(asked, ['Zilog'])
  })

  test('one with an ending is searched without it too, and each match is listed once', async () => {
    const { asked, search } = companies({
      'Texas Instruments Inc': { rows: [company(9, 'Texas Instruments Inc (old)')] },
      'texas instruments': {
        rows: [
          company(3, 'A Texas Instruments reseller', false),
          company(4, 'Texas Instruments'),
          company(9, 'Texas Instruments Inc (old)'),
        ],
      },
    })
    const found = await search('Texas Instruments Inc')
    assert.deepEqual(asked, ['Texas Instruments Inc', 'texas instruments'])
    assert.deepEqual(names(found), [
      'Texas Instruments Inc (old)',
      'Texas Instruments',
      'A Texas Instruments reseller',
    ])
    assert.strictEqual(found.total, 3)
  })

  test('a short name with many matches lists those that agree first, and is partial', async () => {
    const others = Array.from({ length: 99 }, (_, index) => company(100 + index, `Aeon ${index}`))
    const { search } = companies({
      'ON Semiconductor': { rows: [] },
      on: { rows: [...others, company(5, 'On Electronics')], count: 240 },
    })
    const found = await search('ON Semiconductor')
    assert.strictEqual(names(found)[0], 'On Electronics')
    assert.strictEqual(found.matches.length, 25)
    assert.strictEqual(found.total, 240)
  })

  test('a name longer than an answer holds makes the search unusable', async () => {
    const named = (length: number) =>
      companies({ Zilog: { rows: [company(1, 'Z'.repeat(length))] } })
    assert.strictEqual((await named(256).search('Zilog')).matches.length, 1)
    const failed = await named(257)
      .search('Zilog')
      .catch((error: Error) => error)
    assert.propertyVal(failed, 'message', 'company_search_unavailable')
  })

  test('either search failing is an error, never fewer matches', async () => {
    const { search } = companies({ 'Acme Ltd': { rows: [company(1, 'Acme Ltd')] }, acme: null })
    const failed = await search('Acme Ltd').catch((error: Error) => error)
    assert.propertyVal(failed, 'message', 'company_search_unavailable')
  })
})

describe('listing InvenTree’s tags', () => {
  const listing = (rows: { pk: string; name: string }[], count = rows.length) => {
    const asked: object[] = []
    const list = async (operation: object) => {
      asked.push(operation)
      return { kind: 'found', count, rows }
    }
    const match = { list } as unknown as LookupReaders['match']
    return { asked, tags: inventreeLookups({ ...unused, match }).tags }
  }

  test('one page is asked for, with the words or for every tag, and says how many there are', async () => {
    const rows = Array.from({ length: 100 }, (_, n) => ({ pk: String(n + 1), name: `SMD ${n}` }))
    const { asked, tags } = listing(rows, 140)
    assert.deepEqual(await tags('smd'), { matches: rows, total: 140 })
    await tags(null)
    assert.deepEqual(asked, [
      { kind: 'list_tags', search: 'smd', limit: 100, offset: 0 },
      { kind: 'list_tags', limit: 100, offset: 0 },
    ])
  })

  test('a page that repeats a tag, or has one too long, is no answer', async () => {
    const failing = (rows: { pk: string; name: string }[]) =>
      listing(rows)
        .tags(null)
        .then(
          () => 'answered',
          (error: Error) => error.message,
        )
    const tag = { pk: '1', name: 'SMD' }
    assert.strictEqual(await failing([tag, tag]), 'lookup_list_repeats_a_record')
    assert.strictEqual(await failing([{ pk: '1', name: 'x'.repeat(257) }]), 'tag_list_unavailable')
  })
})

const template = (pk: string, more: Partial<ListedTemplate> = {}): ListedTemplate => ({
  pk,
  name: `Template ${pk}`,
  units: null,
  enabled: true,
  model_type: null,
  ...more,
})

const link = (pk: number, category: string, more?: Partial<ListedTemplate>): LinkedTemplate => ({
  pk: String(pk),
  category,
  template: template(String(1000 + pk), more),
})

describe('searching InvenTree for a parameter template', () => {
  const searching = (rows: ListedTemplate[]) =>
    inventreeLookups({
      ...unused,
      match: { templates: async () => ({ kind: 'found', count: rows.length, rows }) } as never,
    }).search('parameter_template', 'time')

  test('says which ones a Part can use', async () => {
    const found = await searching([
      template('1', { units: 'ns' }),
      template('2', { model_type: 'part.part' }),
      template('3', { enabled: false }),
      template('4', { model_type: 'build.build' }),
    ])
    assert.deepEqual(
      found.matches.map((match) => 'usable' in match && [match.pk, match.units, match.usable]),
      [
        ['1', 'ns', true],
        ['2', null, true],
        ['3', null, false],
        ['4', null, false],
      ],
    )
    assert.strictEqual(found.total, 4)
  })

  test('is unusable when it lists one record twice, as another is then missing', async () => {
    const failed = await searching([template('1'), template('1')]).catch((error: Error) => error)
    assert.propertyVal(failed, 'message', 'lookup_list_repeats_a_record')

    // In either of a company's two reads, though the first already has the one repeated.
    const acme = { rows: [company(1, 'Acme')] }
    const twice = { rows: [...acme.rows, ...acme.rows] }
    for (const reads of [
      { 'Acme Ltd': twice, acme },
      { 'Acme Ltd': acme, acme: twice },
    ]) {
      const refused = await companies(reads)
        .search('Acme Ltd')
        .catch((error: Error) => error)
      assert.propertyVal(refused, 'message', 'lookup_list_repeats_a_record')
    }
  })

  test('is unusable when a name or its units are longer than an answer holds', async () => {
    for (const more of [{ name: 'x'.repeat(257) }, { units: 'x'.repeat(257) }]) {
      const failed = await searching([template('1', more)]).catch((error: Error) => error)
      assert.propertyVal(failed, 'message', 'template_search_unavailable')
    }
  })
})

describe('listing a category’s template links', () => {
  const MEMORY: CatalogueRecordLookup = {
    status: 'found',
    record: {
      kind: 'category',
      pk: '12',
      name: 'Memory',
      description: '',
      path: 'ICs/Memory',
      parent_pk: '5',
      structural: false,
    },
  }

  /** The lists answer in turn with what is read of the category, and record the order. */
  function listing(rows: LinkedTemplate[] | null, category: CatalogueRecordLookup = MEMORY) {
    const asked: string[] = []
    const lookups = inventreeLookups({
      ...unused,
      catalogue: {
        record: async () => {
          asked.push('category')
          return category
        },
      } as never,
      match: {
        linkedTemplates: async () => {
          asked.push('links')
          return rows
            ? { kind: 'found', count: rows.length, rows }
            : { kind: 'unavailable', reason: 'over_bound' }
        },
      } as never,
    })
    return { asked, links: () => lookups.links('12') }
  }

  test('puts the category’s own first and marks those of the categories above', async () => {
    const { asked, links } = listing([link(1, '5'), link(2, '12'), link(3, '12')])
    const found = await links()
    assert.notStrictEqual(found, 'not_found')
    assert.deepEqual(
      typeof found !== 'string' &&
        found.matches.map((match) => 'inherited' in match && [match.pk, match.inherited]),
      [
        ['2', false],
        ['3', false],
        ['1', true],
      ],
    )
    // InvenTree lists every link for a category deleted meanwhile, so the category is read last.
    assert.deepEqual(asked, ['links', 'category'])
  })

  test('is complete at 26 and at 100 links', async () => {
    for (const length of [26, 100]) {
      const rows = Array.from({ length }, (_, index) => link(index + 1, '12'))
      const found = await listing(rows).links()
      assert.include(found, { total: length })
      assert.strictEqual(typeof found !== 'string' && found.matches.length, length)
    }
  })

  test('says a category is missing, whether or not its list could be read', async () => {
    const missing = { status: 'not_found' } as const
    assert.strictEqual(await listing([link(1, '40')], missing).links(), 'not_found')
    assert.strictEqual(await listing(null, missing).links(), 'not_found')
  })

  test('is not made when the list or the category can’t be read', async () => {
    const failure = (outcome: Promise<unknown>) => outcome.catch((error: Error) => error.message)
    assert.strictEqual(await failure(listing(null).links()), 'link_list_unavailable')
    const unread = listing([link(1, '12')], { status: 'unavailable' })
    assert.strictEqual(await failure(unread.links()), 'category_read_unavailable')
  })
})

describe('reading a link into the batch', () => {
  const found = (value: ListedTemplate) => ({ kind: 'found', value }) as const

  const reading = (answer: MatchRecordResult<ListedTemplate>) =>
    inventreeLookups({
      ...unused,
      match: {
        listedTemplate: async () => answer,
      } as never,
      link: async () => ({
        label: 'Category 12 / template 71',
        mapping: { kind: 'category_parameter', category_id: '12', template_id: '71' },
      }),
    }).read('category_parameter', '81')

  test('brings its template with it', async () => {
    const read = await reading(found(template('71')))
    assert.deepEqual(typeof read !== 'string' && read.map(({ model, pk }) => [model, pk]), [
      ['category_parameter', '81'],
      ['parameter_template', '71'],
    ])
  })

  test('is refused when no Part can use the template, or it is gone', async () => {
    assert.strictEqual(await reading(found(template('71', { enabled: false }))), 'unusable')
    assert.strictEqual(
      await reading(found(template('71', { model_type: 'build.build' }))),
      'unusable',
    )
    assert.strictEqual(await reading(found(template('71', { model_type: '' }))), 'unusable')
    assert.strictEqual(await reading({ kind: 'not_found' }), 'not_found')
  })

  test('is not made when its template can’t be read', async () => {
    const failed = await reading({ kind: 'unavailable', reason: 'malformed' }).catch(
      (error: Error) => error,
    )
    assert.propertyVal(failed, 'message', 'template_read_unavailable')
  })
})
