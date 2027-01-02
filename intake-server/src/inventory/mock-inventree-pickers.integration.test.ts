import { useSystemClock } from '#test/support/clocks.ts'
import { assert, afterAll, beforeAll, test, describe } from 'vitest'
import type { CatalogueModelDto } from '@invimport/contracts'
import { catalogueReader } from '#/capture/catalogue.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { searchWords } from '#test/fixtures/mock-inventree/search.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#/dev/fake-tokens.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { recordingsOf } from '#test/support/inventree-recordings.ts'

useSystemClock()

type Json = Record<string, unknown>

const { caseNamed } = recordingsOf('1.7.8')

/** The counts the fake doesn't work out. */
const COUNTS = ['items', 'sublocations', 'parts_supplied', 'parts_manufactured']
const LOCATION_LISTS = [
  'location_list',
  'location_list_page',
  'location_list_past_end',
  ...['other_case', 'words', 'path', 'quoted', 'commas', 'none', 'percent'].map(
    (name) => `location_list_search_${name}`,
  ),
]

const page = 'limit=50&offset=0&ordering=name'
const missing = (name: string) => ({ status: 404, body: caseNamed(name).response.body as Json })
const NOT_FOUND = {
  location: missing('location_read_missing'),
  supplier: missing('company_read_missing'),
}

describe('mock-inventree-pickers', () => {
  describe('on the fake', () => {
    let db: Awaited<ReturnType<typeof isolatedDatabase>>
    let fake: Awaited<ReturnType<typeof inventoryFake>>
    /** The fake's PK for each recorded one. */
    const locations = new Map<number, number>()
    const companies = new Map<number, number>()

    async function send(method: string, path: string, body?: Json) {
      const token = method === 'GET' ? FAKE_READER_TOKEN : FAKE_WRITER_TOKEN
      const response = await fetch(`${fake.origin}${path}`, {
        method,
        headers: { authorization: `Token ${token}`, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      return { status: response.status, body: (await response.json()) as Json }
    }

    async function create(path: string, body: Json) {
      const made = await send('POST', path, body)
      assert.strictEqual(made.status, 201, JSON.stringify(made.body))
      return Number(made.body.pk)
    }

    function reader() {
      const binding = { targetId: 'target-pickers', contextId: 'context-pickers' }
      const transport = inventoryTransport({
        kind: 'protected-read-only',
        origin: fake.origin,
        ...binding,
        protectedOrigins: [fake.origin],
        credential: FAKE_READER_TOKEN,
      })
      return catalogueReader({
        list: (operation, timeoutMs) => transport.list(binding, operation, timeoutMs),
        read: (operation) => transport.read(binding, operation),
        targetContextId: '3a9c1e7b-5d2f-4b8a-9c6e-0f1a2b3c4d5e',
      })
    }

    /** What the pickers show: each record's PK as text, name and path. */
    async function searched(model: CatalogueModelDto, query: string) {
      const { results } = await reader().search(model, query)
      return results.map((row) => [row.pk, row.kind === 'location' ? row.path : row.name])
    }

    /** A recorded row as the fake holds it. The app can't make the recorded structural location. */
    function row(recorded: Json, pks: Map<number, number>): Json {
      const kept = Object.fromEntries(
        Object.entries(recorded).filter(([name]) => !COUNTS.includes(name)),
      )
      return {
        ...kept,
        pk: pks.get(Number(recorded.pk)),
        ...('structural' in recorded ? { structural: false } : {}),
        ...(recorded.parent ? { parent: pks.get(Number(recorded.parent)) } : {}),
      }
    }

    /** Replays a recorded list, whose links name the fake's own origin. */
    async function replay(name: string, pks: Map<number, number>) {
      const { request, response } = caseNamed(name)
      const recorded = response.body as Json & { results: Json[] }
      const link = (value: unknown) =>
        typeof value === 'string' ? value.replace('http://inventree.test', fake.origin) : value
      assert.deepEqual(
        await send('GET', request.path),
        {
          status: response.status,
          body: {
            ...recorded,
            next: link(recorded.next),
            previous: link(recorded.previous),
            results: recorded.results.map((each) => row(each, pks)),
          },
        },
        name,
      )
    }

    beforeAll(async () => {
      db = await isolatedDatabase({ migrate: false })
      fake = await inventoryFake(db.pool, { behaviour: 'inventree-1.7.8' })
      const world = (name: string) =>
        [...(caseNamed(name).response.body as { results: Json[] }).results].sort(
          (left, right) => Number(left.pk) - Number(right.pk),
        )
      for (const { pk, name, description, parent } of world('location_list')) {
        const held = parent ? String(locations.get(Number(parent))) : null
        const body = { name, description, parent: held }
        locations.set(Number(pk), await create('/api/stock/location/', body))
      }
      for (const { pk, name, description, is_manufacturer } of world('supplier_list')) {
        const body = { name, description, is_supplier: true, is_manufacturer }
        companies.set(Number(pk), await create('/api/company/', body))
      }
      // No supplier list may hold this one.
      const maker = { name: 'Example Maker', is_manufacturer: true, is_supplier: false }
      await create('/api/company/', maker)
    })

    afterAll(async () => {
      await fake?.close()
      await db?.dispose()
    })

    test('a new mock has locations to pick, found by name or typed PK', async () => {
      assert.deepEqual(await searched('location', 'location'), [
        ['43', 'Location 43'],
        ['48', 'Location 48'],
      ])
      const typed = await reader().search('location', '43')
      assert.deepInclude(typed.exact_id, { status: 'found' })
      assert.deepEqual(
        await searched('supplier', 'company'),
        // The list holds only the companies a test seeds or a run makes.
        [],
      )
      const supplier = await reader().search('supplier', '602')
      assert.deepInclude(supplier.exact_id, { status: 'found' })
      // 601 is a manufacturer only.
      const maker = await reader().search('supplier', '601')
      assert.deepEqual(maker.exact_id, { status: 'not_found' })
    })

    test('the pickers search and list a run’s own records beside them', async () => {
      const drawer = String(locations.get(2))
      assert.deepEqual(await searched('location', 'resistors bench'), [[drawer, 'Bench/Drawer 2']])
      const found = await reader().record('location', drawer)
      assert.deepEqual(found, {
        status: 'found',
        record: {
          kind: 'location',
          pk: drawer,
          name: 'Drawer 2',
          description: 'Resistors',
          path: 'Bench/Drawer 2',
          parent_pk: String(locations.get(1)),
          structural: false,
        },
      })
      const suppliers = await reader().candidates('supplier')
      const names = suppliers.candidates.map((each) => each.name)
      const made = ['example components', 'Example Supply']
      assert.deepEqual(names, made)
      assert.strictEqual((await reader().candidates('location')).coverage.total, 7)
    })

    test('a location read replays, and a missing location or company is the recorded 404', async () => {
      const recorded = caseNamed('location_read').response
      const read = await send('GET', `/api/stock/location/${locations.get(2)}/`)
      assert.deepEqual(read, {
        status: recorded.status,
        body: row(recorded.body as Json, locations),
      })
      assert.deepEqual(await send('GET', '/api/stock/location/14999/'), NOT_FOUND.location)
      assert.deepEqual(await send('GET', '/api/company/14999/'), NOT_FOUND.supplier)
      const company = caseNamed('company_read').response.body as Json
      assert.deepEqual(await send('GET', `/api/company/${companies.get(3)}/`), {
        status: 200,
        body: row(company, companies),
      })
    })

    test('a location made in an unseeded one is listed with it, and a deleted one is gone', async () => {
      const inside = await create('/api/stock/location/', {
        name: 'Tray',
        description: '',
        parent: '77',
      })
      assert.deepEqual(await searched('location', '"location 77"'), [
        ['77', 'Location 77'],
        [String(inside), 'Location 77/Tray'],
      ])
      await fake.deleteOwnRecord('location', String(inside))
      assert.deepEqual(await searched('location', 'tray'), [])
      assert.deepEqual(await send('GET', `/api/stock/location/${inside}/`), NOT_FOUND.location)
    })

    test('the category picker searches the whole tree, by name, path or typed PK', async () => {
      await fake.seedMatch({
        categories: [
          { pk: 91, name: 'ICs' },
          { pk: 92, name: 'Memory', parent: 91 },
          { pk: 93, name: 'Modules' },
          { pk: 94, name: 'Memory', parent: 93 },
        ],
      })
      const paths = async (query: string) =>
        (await reader().search('category', query)).results.map((row) => [
          row.pk,
          row.kind === 'category' && row.path,
        ])
      assert.deepEqual(await paths('memory'), [
        ['92', 'ICs/Memory'],
        ['94', 'Modules/Memory'],
      ])
      assert.deepEqual(await paths('modules memory'), [['94', 'Modules/Memory']])
      const typed = await reader().search('category', '94')
      assert.deepEqual(typed.exact_id, {
        status: 'found',
        record: {
          kind: 'category',
          pk: '94',
          name: 'Memory',
          description: '',
          path: 'Modules/Memory',
          parent_pk: '93',
          structural: false,
        },
      })
      assert.strictEqual((await reader().candidates('category')).coverage.total, 4)
      for (const query of ['cascade=false&', 'ordering=level&']) {
        const path = `/api/part/category/?${query}limit=50&offset=0`
        assert.strictEqual((await send('GET', path)).status, 501, path)
      }
    })

    test('the location lists replay once only the recorded locations are left', async () => {
      for (const pk of ['43', '48']) {
        await fake.deleteOwnRecord('location', pk)
        assert.deepEqual(await send('GET', `/api/stock/location/${pk}/`), NOT_FOUND.location)
      }
      for (const name of LOCATION_LISTS) {
        await replay(name, locations)
      }
    })

    test('the supplier lists replay', async () => {
      await replay('supplier_list_search', companies)
      await replay('supplier_list_search_description', companies)
      await replay('supplier_list', companies)
      await replay('supplier_list_page', companies)
    })

    test('the manufacturer and template pickers search what InvenTree holds, by name or typed PK', async () => {
      const makers = `/api/company/?is_manufacturer=true&${page}`
      const templates = `/api/parameter/template/?enabled=true&for_model=part.part&${page}`
      await fake.seedCatalogue({
        companies: [
          { pk: 611, name: 'Nexperia', is_manufacturer: true, is_supplier: false },
          { pk: 612, name: 'Nexperia Direct', is_manufacturer: false, is_supplier: true },
        ],
        templates: [
          { pk: 211, name: 'Resistance', units: 'ohm' },
          { pk: 212, name: 'Tolerance', units: '%' },
        ],
      })
      assert.deepEqual(await searched('manufacturer', 'nexperia'), [['611', 'Nexperia']])
      const supplierOnly = await reader().search('manufacturer', '612')
      assert.deepEqual(supplierOnly.exact_id, { status: 'not_found' })
      const typed = await reader().search('parameter_template', '211')
      assert.deepEqual(typed.exact_id, {
        status: 'found',
        record: {
          kind: 'parameter_template',
          pk: '211',
          name: 'Resistance',
          description: '',
          units: 'ohm',
        },
      })
      assert.deepEqual(await searched('parameter_template', 'toler'), [['212', 'Tolerance']])
      assert.strictEqual((await reader().candidates('parameter_template')).coverage.total, 2)
      for (const path of [
        `/api/company/?is_manufacturer=false&${page}`,
        `/api/parameter/template/?enabled=false&for_model=part.part&${page}`,
        `/api/parameter/template/?enabled=true&for_model=company.company&${page}`,
      ]) {
        assert.strictEqual((await send('GET', path)).status, 501, path)
      }
      await fake.fault('read_unavailable')
      for (const path of [makers, templates]) {
        assert.strictEqual((await send('GET', path)).status, 503, path)
      }
      await fake.fault('none')
    })

    test('the Part picker searches by name, IPN or typed PK, inactive Parts too', async () => {
      await fake.seedMatch({
        parts: [
          { pk: 131, name: 'BC547', ipn: 'TR-9' },
          { pk: 132, name: 'BC547B', active: false },
        ],
      })
      assert.deepEqual(await searched('part', 'bc547'), [
        ['131', 'BC547'],
        ['132', 'BC547B'],
      ])
      assert.deepEqual(await searched('part', 'tr-9'), [['131', 'BC547']])
      assert.deepEqual(await searched('part', 'tr-9 bc5'), [['131', 'BC547']])
      const typed = await reader().search('part', '132')
      assert.deepEqual(typed.exact_id, {
        status: 'found',
        record: {
          kind: 'part',
          virtual: false,
          pk: '132',
          name: 'BC547B',
          description: '',
          ipn: '',
          active: false,
        },
      })
      assert.strictEqual((await reader().candidates('part')).coverage.total, 2)
    })

    test('a name search lists the company of exactly that name', async () => {
      const made = (caseNamed('supplier_list').response.body as { results: Json[] }).results[0]
      const named = async (name: string) => {
        const { body } = await send('GET', `/api/company/?${page}&name=${encodeURIComponent(name)}`)
        return [body.count, (body.results as Json[]).map(({ pk, email }) => [pk, email])]
      }
      const name = String(made!.name)
      assert.deepEqual(await named(name), [1, [[companies.get(Number(made!.pk)), '']]])
      assert.deepEqual(await named(name.toUpperCase()), [0, []])
    })

    test('a list or read the pickers don’t send is refused, and a failed read is not an empty list', async () => {
      for (const path of [
        '/api/stock/location/',
        `/api/stock/location/?${page}&parent=1`,
        `/api/stock/location/?${page}&search=`,
        '/api/stock/location/?limit=50&offset=0&ordering=-name',
        `/api/company/?${page}&is_supplier=false`,
        `/api/company/?${page}&is_customer=true`,
        '/api/stock/location/43/?path_detail=true',
      ]) {
        assert.strictEqual((await send('GET', path)).status, 501, path)
      }
      await fake.fault('read_unavailable')
      for (const path of [
        `/api/stock/location/?${page}`,
        `/api/company/?is_supplier=true&${page}`,
        `/api/part/category/?${page}`,
        '/api/stock/location/77/',
      ]) {
        assert.strictEqual((await send('GET', path)).status, 503, path)
      }
      await fake.fault('none')
    })
  })

  test('a search is split into words as DRF’s own `search_smart_split` splits it', () => {
    // The output of DRF 3.17.1's function on the recorded server, trimmed as InvenTree trims it.
    const split: [string, string[]][] = [
      ['a  b', ['a', 'b']],
      ['"a b" c', ['a b', 'c']],
      [',a,', ['a']],
      ['it\'s 2" x', ["it's", '2"', 'x']],
      ['"a', ['"a']],
      ['"', []],
      ['""', []],
      ["'x y',z", ["'x y'", 'z']],
      ['x"a b"y,c', ['x"a b"y', 'c']],
      ['"a \\"b\\" c"', ['a "b" c']],
      [' , ', []],
      ['a,"b c"', ['a', '"b c"']],
      ['"a b",c', ['"a b"', 'c']],
      ['\\', ['\\']],
      ['%_', ['%_']],
    ]
    for (const [search, words] of split) {
      assert.deepEqual(searchWords(search), words, search)
    }
  })
})
