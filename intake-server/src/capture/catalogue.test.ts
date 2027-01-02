import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { validate } from '@invimport/contracts'
import { catalogueReader, type ListOperation } from '#/capture/catalogue.ts'
import { inventoryTransport, type ReadOperation } from '#/inventory/transport.ts'
import { captureLogs } from '#test/support/logs.ts'
import type { ErrorRecord } from '#/events/error-record.ts'

useSystemClock()

describe('catalogue', () => {
  const CONTEXT = '6c1f4a2e-9b3d-4e5f-8a7b-0c1d2e3f4a5b'

  function page(results: unknown[], count = results.length, next: string | null = null) {
    return new Response(JSON.stringify({ count, next, previous: null, results }), {
      headers: { 'content-type': 'application/json' },
    })
  }

  function location(pk: number, name: string, path = name, parent: number | null = null) {
    return { pk, name, description: null, pathstring: path, parent, structural: false, items: 3 }
  }

  function company(pk: number, name: string, supplier = true) {
    return {
      pk,
      name,
      description: '',
      is_supplier: supplier,
      is_manufacturer: !supplier,
      website: '',
    }
  }

  function reader(
    list: (operation: ListOperation) => Promise<Response>,
    read: (operation: ReadOperation) => Promise<Response> = async () =>
      new Response('{}', { status: 404 }),
  ) {
    return catalogueReader({
      list,
      read,
      targetContextId: CONTEXT,
    })
  }

  test('search sends one bounded strict query and keeps exact identity, path and coverage', async () => {
    const lists: ListOperation[] = []
    const reads: ReadOperation[] = []
    const catalogue = reader(
      async (operation) => {
        lists.push(operation)
        return page(
          [
            location(41, 'Drawer 4', 'Bench/Drawer 4', 40),
            location(42, 'Drawer 4', 'Store/Drawer 4', 39),
          ],
          73,
        )
      },
      async (operation) => {
        reads.push(operation)
        return new Response('{}', { status: 404 })
      },
    )
    const result = await catalogue.search('location', 'Drawer 4')
    validate('CatalogueSearch', result)
    assert.deepEqual(lists, [{ kind: 'list_locations', limit: 50, offset: 0, search: 'Drawer 4' }])
    assert.deepEqual(reads, [], 'non-numeric text never triggers an ID read')
    assert.deepEqual(
      result.results.map((record) => [record.pk, record.kind === 'location' ? record.path : '']),
      [
        ['41', 'Bench/Drawer 4'],
        ['42', 'Store/Drawer 4'],
      ],
      'ambiguous names stay distinct by exact PK and path',
    )
    assert.deepEqual(result.coverage, { loaded: 2, total: 73, truncated: true })
    assert.deepEqual(result.exact_id, { status: 'not_requested' })
  })

  test('numeric search adds an exact detail read without fuzzy substitution', async () => {
    const reads: ReadOperation[] = []
    const catalogue = reader(
      async () => page([company(19, 'Supplier 9007199254740991 Pty')]),
      async (operation) => {
        reads.push(operation)
        return new Response(JSON.stringify(company(Number.MAX_SAFE_INTEGER, 'Exact supplier')))
      },
    )
    const found = await catalogue.search('supplier', '9007199254740991')
    assert.deepEqual(reads, [{ kind: 'get_company', pk: '9007199254740991' }])
    assert.deepEqual(found.exact_id, {
      status: 'found',
      record: {
        kind: 'supplier',
        pk: '9007199254740991',
        name: 'Exact supplier',
        description: '',
        manufacturer: false,
      },
    })
    const missing = await reader(async () => page([])).search('location', '77')
    assert.deepEqual(missing.exact_id, { status: 'not_found' })
    assert.deepEqual(missing.results, [], 'no matches in the searched set is not unavailability')
    const nonSupplier = await reader(
      async () => page([]),
      async () => new Response(JSON.stringify(company(77, 'Manufacturer only', false))),
    ).search('supplier', '77')
    assert.deepEqual(
      nonSupplier.exact_id,
      { status: 'not_found' },
      'missing supplier role is not offered',
    )
  })

  /** A row of `/api/part/category/` (`category_list_for_parent.json`), as far as it is read. */
  function category(pk: number, pathstring: string, more: object = {}) {
    const name = pathstring.split('/').at(-1)!
    return { pk, name, description: '', pathstring, parent: null, structural: false, ...more }
  }

  test('a category search keeps each match’s path and kind, and a typed ID is read exactly', async () => {
    const lists: ListOperation[] = []
    const reads: ReadOperation[] = []
    const rows = [
      category(12, 'ICs/Memory', { parent: 5 }),
      category(5, 'ICs', { structural: true, description: null }),
    ]
    const catalogue = reader(
      async (operation) => {
        lists.push(operation)
        return page(rows)
      },
      async (operation) => {
        reads.push(operation)
        return new Response(JSON.stringify(rows[0]))
      },
    )
    const found = await catalogue.search('category', '12')
    validate('CatalogueSearch', found)
    assert.deepEqual(lists, [{ kind: 'list_categories', limit: 50, offset: 0, search: '12' }])
    assert.deepEqual(reads, [{ kind: 'get_category', pk: '12' }])
    const memory = {
      kind: 'category' as const,
      pk: '12',
      name: 'Memory',
      description: '',
      path: 'ICs/Memory',
      parent_pk: '5',
      structural: false,
    }
    assert.deepEqual(found.results, [
      memory,
      { ...memory, pk: '5', name: 'ICs', path: 'ICs', parent_pk: null, structural: true },
    ])
    assert.deepEqual(found.exact_id, { status: 'found', record: memory })
    assert.strictEqual((await catalogue.candidates('category')).candidates.length, 2)
  })

  test('a category row without its path or kind makes the search unavailable', async () => {
    for (const more of [
      { pathstring: undefined },
      { pathstring: 'x'.repeat(251) },
      { structural: undefined },
      { parent: 'root' },
    ]) {
      const rows = [category(12, 'Memory', more)]
      await expect(
        reader(async () => page(rows)).search('category', 'Memory'),
        JSON.stringify(more),
      ).rejects.toThrow(/catalogue_unavailable/)
    }
    const longest = [category(12, 'Memory', { pathstring: 'x'.repeat(250) })]
    const kept = await reader(async () => page(longest)).search('category', 'Memory')
    assert.strictEqual(kept.results.length, 1)
    // One blank path doesn't refuse the page; the name places it.
    const blank = [category(12, 'Memory', { pathstring: '' })]
    const named = await reader(async () => page(blank)).search('category', 'Memory')
    assert.strictEqual((named.results[0] as { path: string }).path, 'Memory')
  })

  /** A row of `/api/parameter/template/` (`template_list_by_name.json`), as far as it is read. */
  function template(pk: number, name: string, more: object = {}) {
    return { pk, name, description: '', units: 'ohm', model_type: null, enabled: true, ...more }
  }

  const answer = (body: unknown) => async () =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

  test('a manufacturer search keeps each company’s other role, and a typed ID is read exactly', async () => {
    const lists: ListOperation[] = []
    const reads: ReadOperation[] = []
    const both = { ...company(12, 'Nexperia 12', false), is_supplier: true }
    const catalogue = reader(
      async (operation) => {
        lists.push(operation)
        return page([both, company(13, 'Nexperia 1200', false)])
      },
      async (operation) => {
        reads.push(operation)
        return answer(both)()
      },
    )
    const found = await catalogue.search('manufacturer', '12')
    validate('CatalogueSearch', found)
    assert.deepEqual(lists, [
      { kind: 'list_manufacturer_companies', limit: 50, offset: 0, search: '12' },
    ])
    assert.deepEqual(reads, [{ kind: 'get_company', pk: '12' }])
    const nexperia = {
      kind: 'manufacturer' as const,
      pk: '12',
      name: 'Nexperia 12',
      description: '',
      supplier: true,
    }
    assert.deepEqual(found.results, [
      nexperia,
      { ...nexperia, pk: '13', name: 'Nexperia 1200', supplier: false },
    ])
    assert.deepEqual(found.exact_id, { status: 'found', record: nexperia })
    validate('CatalogueCandidates', await catalogue.candidates('manufacturer'))
  })

  test('a template search keeps its units, and a typed ID is read exactly', async () => {
    const lists: ListOperation[] = []
    const reads: ReadOperation[] = []
    const catalogue = reader(
      async (operation) => {
        lists.push(operation)
        // Names and descriptions are searched, not IDs (`ParameterTemplateList.search_fields`).
        const rows = [template(166, 'Fitted', { units: '' }), template(165, 'Resistance')]
        return page(operation.search === '165' ? [] : rows)
      },
      async (operation) => {
        reads.push(operation)
        return answer(template(165, 'Resistance', { model_type: 'part.part' }))()
      },
    )
    const named = await catalogue.search('parameter_template', 't')
    validate('CatalogueSearch', named)
    const found = await catalogue.search('parameter_template', '165')
    validate('CatalogueSearch', found)
    assert.deepEqual(lists, [
      { kind: 'list_parameter_templates', limit: 50, offset: 0, search: 't' },
      { kind: 'list_parameter_templates', limit: 50, offset: 0, search: '165' },
    ])
    assert.deepEqual(reads, [{ kind: 'get_parameter_template', pk: '165' }])
    const resistance = {
      kind: 'parameter_template' as const,
      pk: '165',
      name: 'Resistance',
      description: '',
      units: 'ohm',
    }
    assert.deepEqual(named.results, [
      { ...resistance, pk: '166', name: 'Fitted', units: '' },
      resistance,
    ])
    assert.deepEqual(found.exact_id, { status: 'found', record: resistance })
    validate('CatalogueCandidates', await catalogue.candidates('parameter_template'))
  })

  test('a Part search keeps its IPN, and whether it is in use or virtual, and a typed ID is read exactly', async () => {
    const lists: ListOperation[] = []
    const reads: ReadOperation[] = []
    // A list row and a read hold these fields alike (`part_search.json`, `part_read.json`).
    const flags = { active: true, virtual: false }
    const part = { pk: 29, name: 'BC547', description: 'NPN', IPN: 'TR-9', ...flags }
    const catalogue = reader(
      async (operation) => {
        lists.push(operation)
        return page([part, { ...part, pk: 30, IPN: null, active: false }])
      },
      async (operation) => {
        reads.push(operation)
        return answer(part)()
      },
    )
    const found = await catalogue.search('part', '29')
    validate('CatalogueSearch', found)
    assert.deepEqual(lists, [{ kind: 'list_parts', limit: 50, offset: 0, search: '29' }])
    assert.deepEqual(reads, [{ kind: 'get_part', pk: '29' }])
    const record = {
      kind: 'part' as const,
      pk: '29',
      name: 'BC547',
      description: 'NPN',
      ipn: 'TR-9',
      ...flags,
    }
    assert.deepEqual(found.results, [record, { ...record, pk: '30', ipn: '', active: false }])
    assert.deepEqual(found.exact_id, { status: 'found', record })
    validate('CatalogueCandidates', await catalogue.candidates('part'))
    for (const missing of ['active', 'virtual']) {
      await expect(
        reader(async () => page([{ ...part, [missing]: undefined }])).search('part', 'x'),
      ).rejects.toThrow(/catalogue_unavailable/)
    }
  })

  test('a record the picker can’t use is not found by ID, and makes a list that holds it unavailable', async () => {
    for (const [model, row] of [
      ['manufacturer', company(7, 'Supplier only')],
      ['parameter_template', template(7, 'Tolerance', { enabled: false })],
      ['parameter_template', template(7, 'Lead time', { model_type: 'company.company' })],
    ] as const) {
      const label = `${model} ${row.name}`
      const catalogue = reader(async () => page([]), answer(row))
      assert.deepEqual(
        (await catalogue.search(model, '7')).exact_id,
        { status: 'not_found' },
        label,
      )
      await expect(reader(async () => page([row])).search(model, 'x'), label).rejects.toThrow(
        /catalogue_unavailable/,
      )
    }
  })

  test('a template row without its units, model or state makes the search unavailable', async () => {
    for (const more of [
      { units: undefined },
      { units: 5 },
      { units: 'x'.repeat(2049) },
      { model_type: undefined },
      { model_type: 7 },
      { enabled: undefined },
      { name: '' },
    ]) {
      const rows = [template(165, 'Resistance', more)]
      await expect(
        reader(async () => page(rows)).search('parameter_template', 'Resistance'),
        JSON.stringify(more),
      ).rejects.toThrow(/catalogue_unavailable/)
    }
  })

  test('candidate snapshot is independent of strict search and bounded with visible truncation', async () => {
    const lists: ListOperation[] = []
    const names = Array.from({ length: 620 }, (_, index) => `Location ${index}`)
    names[437] = 'Incoming inspection drawer'
    const catalogue = reader(async (operation) => {
      lists.push(operation)
      if (operation.search !== undefined) {
        // Strict upstream filtering omits the misspelled query entirely.
        return page([], 0)
      }
      const slice = names.slice(operation.offset, operation.offset + operation.limit)
      return page(
        slice.map((name, index) => location(operation.offset + index + 1, name)),
        names.length,
        'http://attacker.invalid/api/stock/location/?limit=100&offset=100',
      )
    })
    const strict = await catalogue.search('location', 'Incomming')
    assert.deepEqual(strict.results, [])
    const snapshot = await catalogue.candidates('location')
    validate('CatalogueCandidates', snapshot)
    assert.deepEqual(
      lists.slice(1).map((operation) => [operation.offset, operation.limit, operation.search]),
      [
        [0, 100, undefined],
        [100, 100, undefined],
        [200, 100, undefined],
        [300, 100, undefined],
        [400, 100, undefined],
      ],
      'pages are rebuilt from validated offsets; upstream next URLs are never followed',
    )
    assert.strictEqual(snapshot.candidates.length, 500)
    assert.ok(snapshot.candidates.some((record) => record.name === 'Incoming inspection drawer'))
    assert.deepEqual(snapshot.coverage, { loaded: 500, total: 620, truncated: true })

    const small = await reader(async (operation) =>
      page(operation.offset === 0 ? [company(5, 'Mouser Electronics')] : [], 1),
    ).candidates('supplier')
    assert.deepEqual(small.coverage, { loaded: 1, total: 1, truncated: false })
  })

  test('HTTP 200 bodies that do not match the admitted shape are unavailable, never results', async () => {
    const invalid: Array<[string, () => Response]> = [
      ['not json', () => new Response('<html>')],
      ['bare array (unpaginated)', () => new Response(JSON.stringify([location(1, 'A')]))],
      ['missing results', () => new Response(JSON.stringify({ count: 1 }))],
      ['negative count', () => page([], -1)],
      ['count below results', () => page([location(1, 'A'), location(2, 'B')], 1)],
      ['string pk', () => page([{ ...location(1, 'A'), pk: '1' }])],
      ['unsafe pk', () => page([{ ...location(1, 'A'), pk: 9007199254740993 }])],
      ['empty name', () => page([location(1, '')])],
      ['bad parent', () => page([{ ...location(1, 'A'), parent: 'root' }])],
      [
        'duplicate key',
        () => new Response('{"count":0,"count":0,"next":null,"previous":null,"results":[]}'),
      ],
      ['oversized', () => page([{ ...location(1, 'A'), description: 'x'.repeat(600 * 1024) }])],
      ['denied', () => new Response('{"detail":"no"}', { status: 403 })],
    ]
    for (const [label, response] of invalid) {
      await expect(reader(async () => response()).search('location', 'A'), label).rejects.toThrow(
        /catalogue_unavailable/,
      )
    }
    await expect(
      reader(async () => page([company(3, 'Not a supplier', false)])).search('supplier', 'Not'),
      'a company without the supplier role means the target ignored the filter',
    ).rejects.toThrow(/catalogue_unavailable/)
    await expect(
      reader(async () => {
        throw new Error('socket hang up')
      }).candidates('supplier'),
    ).rejects.toThrow(/catalogue_unavailable/)
  })

  test('query bounds and concurrency are enforced before any target traffic', async () => {
    let calls = 0
    const catalogue = reader(async () => {
      calls++
      return page([])
    })
    for (const query of ['', 'x'.repeat(101), 'line\nbreak', 'tab\tseparated']) {
      await expect(catalogue.search('location', query)).rejects.toThrow(/invalid_catalogue_query/)
    }
    assert.strictEqual(calls, 0)

    const releases: Array<() => void> = []
    const slow = reader(
      () =>
        new Promise<Response>((resolve) => {
          releases.push(() => resolve(page([])))
        }),
    )
    const first = slow.search('location', 'a')
    const second = slow.search('location', 'b')
    await expect(slow.search('location', 'c')).rejects.toThrow(/catalogue_busy/)
    releases.forEach((release) => release())
    await Promise.all([first, second])
    // Slots are released after settlement, so a later search is admitted again.
    const later = slow.search('location', 'd')
    releases.at(-1)?.()
    await later
  })

  test('transport list builds fixed paginated paths and refuses unbounded or foreign requests', async () => {
    const urls: string[] = []
    const transport = inventoryTransport(
      {
        kind: 'protected-read-only',
        origin: 'http://127.0.0.1:9',
        targetId: 'target',
        contextId: 'context',
        protectedOrigins: ['http://127.0.0.1:9'],
        credential: 'fake-only',
      },
      async (input) => {
        urls.push(String(input))
        return page([])
      },
    )
    const binding = { targetId: 'target', contextId: 'context' }
    await transport.list(binding, {
      kind: 'list_locations',
      limit: 100,
      offset: 200,
      search: 'a&b=c',
    })
    await transport.list(binding, { kind: 'list_supplier_companies', limit: 50, offset: 0 })
    await transport.list(binding, {
      kind: 'list_categories',
      limit: 50,
      offset: 0,
      search: 'ICs memory',
    })
    await transport.list(binding, {
      kind: 'list_manufacturer_companies',
      limit: 50,
      offset: 0,
      search: 'nexp',
    })
    await transport.list(binding, { kind: 'list_parameter_templates', limit: 50, offset: 0 })
    await transport.list(binding, { kind: 'list_parts', limit: 50, offset: 0 })
    assert.deepEqual(urls, [
      'http://127.0.0.1:9/api/stock/location/?limit=100&offset=200&ordering=name&search=a%26b%3Dc',
      'http://127.0.0.1:9/api/company/?is_supplier=true&limit=50&offset=0&ordering=name',
      'http://127.0.0.1:9/api/part/category/?limit=50&offset=0&ordering=name&search=ICs+memory',
      'http://127.0.0.1:9/api/company/?is_manufacturer=true&limit=50&offset=0&ordering=name&search=nexp',
      'http://127.0.0.1:9/api/parameter/template/?enabled=true&for_model=part.part&limit=50&offset=0&ordering=name',
      'http://127.0.0.1:9/api/part/?limit=50&offset=0&ordering=name',
    ])
    for (const operation of [
      { kind: 'list_locations', limit: 0, offset: 0 },
      { kind: 'list_locations', limit: 101, offset: 0 },
      { kind: 'list_locations', limit: 10, offset: 10001 },
      { kind: 'list_locations', limit: 10, offset: -1 },
      { kind: 'list_locations', limit: 10.5, offset: 0 },
      { kind: 'list_stock', limit: 10, offset: 0 },
      { kind: 'list_locations', limit: 10, offset: 0, search: 'x'.repeat(101) },
      { kind: 'list_manufacturer_companies', offset: 0 },
      { kind: 'list_parameter_templates', limit: 10, offset: 0, search: 'line\nbreak' },
    ]) {
      await expect(transport.list(binding, operation as ListOperation)).rejects.toThrow(
        /list_operation_refused/,
      )
    }
    for (const timeoutMs of [0, 5001, 1.5]) {
      await expect(
        transport.list(binding, { kind: 'list_locations', limit: 1, offset: 0 }, timeoutMs),
      ).rejects.toThrow(/list_operation_refused/)
    }
    await expect(
      transport.list(
        { targetId: 'other', contextId: 'context' },
        { kind: 'list_locations', limit: 1, offset: 0 },
      ),
    ).rejects.toThrow(/target_binding_mismatch/)
    assert.strictEqual(urls.length, 6)
  })

  test('bounded body reader cancels a stalled or oversized target body', async () => {
    const { readBoundedBody, BoundedBodyError } = await import('#/capture/bounded-body.ts')
    let cancelled = 0
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"count":'))
      },
      cancel() {
        cancelled++
      },
    })
    await expect(readBoundedBody(stalled, 1024, 25)).rejects.toSatisfy(
      (value) =>
        ((error: unknown) => {
          return error instanceof BoundedBodyError && error.reason === 'timeout'
        })(value) === true,
    )
    assert.strictEqual(cancelled, 1)
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4096))
      },
      cancel() {
        cancelled++
      },
    })
    await expect(readBoundedBody(endless, 10000, 1000)).rejects.toSatisfy(
      (value) =>
        ((error: unknown) => {
          return error instanceof BoundedBodyError && error.reason === 'too_large'
        })(value) === true,
    )
    assert.strictEqual(cancelled, 2)
  })

  test('valid pages up to the page limit parse; the snapshot budget covers every page read', async (t) => {
    const large = Array.from({ length: 100 }, (_, index) => ({
      ...location(index + 1, `Location ${index}`),
      description: 'é'.repeat(2000),
    }))
    const big = await reader(async () => page(large, 100)).candidates('location')
    assert.strictEqual(
      big.candidates.length,
      100,
      'a ~400 KB page between the 256 KiB default and the 512 KiB limit is valid',
    )

    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const timeouts: number[] = []
    const slow = catalogueReader({
      targetContextId: CONTEXT,
      read: async () => new Response('{}', { status: 404 }),
      list: async (operation, timeoutMs) => {
        timeouts.push(timeoutMs)
        // A slow target uses almost all of whatever request deadline it is given.
        clock += Math.min(4999, timeoutMs)
        const rows = Array.from({ length: operation.limit }, (_, index) =>
          location(operation.offset + index + 1, `Location ${operation.offset + index}`),
        )
        return page(rows, 500)
      },
    })
    await expect(slow.candidates('location')).rejects.toThrow(/catalogue_unavailable/)
    assert.ok(clock <= 15000, `snapshot work stops within its 15 s budget (stopped at ${clock} ms)`)
    assert.deepEqual(
      timeouts,
      [5000, 5000, 5000, 3],
      'later requests receive only the remaining budget',
    )
  })

  test('a record whose name cannot be stored is unavailable, never found', async () => {
    for (const name of ['Drawer\u00004', 'Drawer \ud800']) {
      const catalogue = reader(
        async () => page([]),
        async () =>
          new Response(JSON.stringify(location(41, name)), {
            headers: { 'content-type': 'application/json' },
          }),
      )
      assert.deepEqual(await catalogue.record('location', '41'), { status: 'unavailable' })
    }
  })

  test('a lookup answered with another company is unavailable; a company no longer a supplier is not found', async () => {
    const other = reader(async () => page([]), answer(company(43, 'Other', false)))
    assert.deepEqual(await other.record('supplier', '42'), { status: 'unavailable' })
    const lapsed = reader(async () => page([]), answer(company(42, 'Lapsed', false)))
    assert.deepEqual(await lapsed.record('supplier', '42'), { status: 'not_found' })
  })

  test('a refused catalogue read logs its cause with the target’s status, never the body', async (t) => {
    const log = captureLogs(t)
    const limited = catalogueReader({
      list: async () => new Response('{"detail":"slow down please"}', { status: 429 }),
      read: async () => new Response('{}', { status: 404 }),
      targetContextId: CONTEXT,
    })
    await expect(limited.search('location', 'A')).rejects.toMatchObject({
      code: 'catalogue_unavailable',
    })
    const [record] = log.records.filter((entry) => entry.event === 'catalogue_read_failed')
    assert.strictEqual(record!.refusal_code, 'catalogue_unavailable')
    const error = record!.error as ErrorRecord
    assert.strictEqual(error.code, 'catalogue_response_invalid')
    assert.deepEqual(error.context, { status: 429, body: true })
    assert.strictEqual(JSON.stringify(record).includes('slow down'), false)
  })
})
