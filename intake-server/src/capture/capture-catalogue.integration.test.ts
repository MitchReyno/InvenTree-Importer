import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { validate } from '@invimport/contracts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { database } from '#/db/database.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { grantCapture } from '#/capture/grants.ts'
import { createServer } from '#/api/server.ts'
import { registerCapture } from '#/capture/routes.ts'
import { captureRead } from '#/capture/read.ts'
import { catalogueReader } from '#/capture/catalogue.ts'
import { categoryMappings } from '#/capture/category-mappings.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { clientLevel } from '#test/support/client-level.ts'

useSystemClock()

describe('capture-catalogue', () => {
  type Handler = (url: URL, response: ServerResponse) => void | Promise<void>

  /** Controlled loopback HTTP endpoint recording every request it receives. */
  async function controlled(handler: Handler) {
    const hits: string[] = []
    const server = createHttpServer(async (request: IncomingMessage, response: ServerResponse) => {
      const url = new URL(request.url ?? '/', 'http://fixture.invalid')
      hits.push(`${url.pathname}${url.search}`)
      await handler(url, response)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return {
      origin,
      hits,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    }
  }

  function json(response: ServerResponse, value: unknown, status = 200) {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(value))
  }

  const locations = [
    {
      pk: 11,
      name: 'Incoming inspection drawer',
      description: '',
      pathstring: 'Bench/Incoming inspection drawer',
      parent: 10,
      structural: false,
    },
    {
      pk: 12,
      name: 'Drawer 4',
      description: 'Resistors',
      pathstring: 'Bench/Drawer 4',
      parent: 10,
      structural: false,
    },
    {
      pk: 13,
      name: 'Drawer 4',
      description: null,
      pathstring: 'Store/Drawer 4',
      parent: 20,
      structural: false,
    },
  ]
  const companies = [
    {
      pk: 7,
      name: 'Mouser Electronics',
      description: '',
      is_supplier: true,
      is_manufacturer: false,
    },
    { pk: 8, name: 'Nexperia', description: '', is_supplier: true, is_manufacturer: true },
  ]

  /** A template for every model (`template_list_by_name.json`). */
  const templates = [
    {
      pk: 165,
      name: 'Resistance',
      units: 'ohm',
      description: '',
      model_type: null,
      checkbox: false,
      choices: '',
      selectionlist: null,
      enabled: true,
      unique: 0,
    },
  ]

  const categories = [
    {
      pk: 5,
      name: 'ICs',
      description: '',
      pathstring: 'ICs',
      parent: null,
      structural: true,
    },
    {
      pk: 12,
      name: 'Memory',
      description: '',
      pathstring: 'ICs/Memory',
      parent: 5,
      structural: false,
    },
  ]

  test('catalogue HTTP reads authorize before traffic, fence context and never follow target links', async () => {
    const sink = await controlled((_url, response) =>
      json(response, { count: 0, next: null, previous: null, results: [] }),
    )
    let mode: 'normal' | 'redirect' | 'error' | 'invalid' | 'rotate' = 'normal'
    let rotate: (() => Promise<void>) | undefined
    const target = await controlled(async (url, response) => {
      if (mode === 'redirect') {
        response.writeHead(302, { location: `${sink.origin}/api/stock/location/` })
        response.end()
        return
      }
      if (mode === 'error') {
        json(response, { detail: 'boom' }, 500)
        return
      }
      if (mode === 'invalid') {
        json(response, locations)
        return
      }
      if (mode === 'rotate') {
        await rotate?.()
      }
      const search = url.searchParams.get('search')
      if (url.pathname === '/api/company/7/') {
        json(response, { ...companies[0], website: '' })
        return
      }
      if (url.pathname === '/api/company/8/' || url.pathname === '/api/parameter/template/165/') {
        json(response, url.pathname === '/api/company/8/' ? companies[1] : templates[0])
        return
      }
      const category = categories.find(({ pk }) => url.pathname === `/api/part/category/${pk}/`)
      if (category) {
        json(response, category)
        return
      }
      const location = locations.find(({ pk }) => url.pathname === `/api/stock/location/${pk}/`)
      if (location) {
        json(response, location)
        return
      }
      if (url.pathname === '/api/part/category/parameters/') {
        // InvenTree adds the parents' mappings to the category's own (`CategoryParameterList`,
        // part/api.py). `category_parameter_list.json` recorded the rows, whose details are left out.
        const results = [
          { pk: 311, category: 12, template: 165, default_value: '' },
          { pk: 300, category: 5, template: 165, default_value: '' },
        ]
        json(response, { count: 2, next: null, previous: null, results })
        return
      }
      const listed: Record<string, { name: string }[]> = {
        '/api/company/': companies.filter((company) =>
          url.searchParams.has('is_manufacturer') ? company.is_manufacturer : company.is_supplier,
        ),
        '/api/parameter/template/': templates,
        '/api/part/category/': categories,
      }
      const rows = listed[url.pathname] ?? locations
      const filtered = search === null ? rows : rows.filter((row) => row.name.includes(search))
      json(response, {
        count: filtered.length,
        next: `${sink.origin}${url.pathname}?limit=100&offset=100`,
        previous: null,
        results: filtered,
      })
    })

    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool, { profile: 'protected-read-only' })
    const role = `intake_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    await db.pool.query(
      `CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 4`,
    )
    await grantFoundation(db.pool, role)
    await grantCapture(db.pool, role)
    const runtimeUrl = new URL(db.url)
    runtimeUrl.username = role
    runtimeUrl.password = password
    const runtime = database(runtimeUrl.toString())
    const config = {
      origin: 'http://127.0.0.1:1',
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
      credentialRef: 'catalogue_fixture',
      apiKey: 'fake-only',
    }
    const transport = inventoryTransport({
      kind: 'protected-read-only',
      origin: target.origin,
      targetId: identity.target,
      contextId: identity.context,
      protectedOrigins: [target.origin],
      credential: 'fake-only',
    })
    const binding = { targetId: identity.target, contextId: identity.context }
    const app = createServer(config)
    await registerCapture(
      app,
      runtime.pool,
      config,
      captureRead((operation) => transport.read(binding, operation)),
      catalogueReader({
        list: (operation, timeoutMs) => transport.list(binding, operation, timeoutMs),
        read: (operation) => transport.read(binding, operation),
        targetContextId: identity.context,
      }),
      undefined,
      categoryMappings(
        matchReader({
          matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
          read: (operation) => transport.read(binding, operation),
          targetContextId: identity.context,
        }),
      ),
    )
    config.origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const token = (await (await fetch(`${config.origin}/api/v1/bootstrap`)).json())
      .csrf_token as string
    const http = async (path: string, body?: unknown) => {
      const response = await fetch(`${config.origin}/api/v1${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          origin: config.origin,
          ...clientLevel,
          'x-intake-csrf': token,
          'idempotency-key': randomUUID(),
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, value: await response.json() }
    }

    try {
      const batch = (await http('/batches', { title: 'Catalogue', note: '' })).value
      const searched = await http(`/batches/${batch.id}/catalogue/location?q=Drawer%204`)
      assert.strictEqual(searched.status, 200)
      validate('CatalogueSearch', searched.value)
      assert.deepEqual(
        searched.value.results.map((record: { pk: string; path: string }) => [
          record.pk,
          record.path,
        ]),
        [
          ['12', 'Bench/Drawer 4'],
          ['13', 'Store/Drawer 4'],
        ],
      )
      assert.deepEqual(target.hits, [
        '/api/stock/location/?limit=50&offset=0&ordering=name&search=Drawer+4',
      ])

      const typo = await http(`/batches/${batch.id}/catalogue/location?q=Incomming`)
      assert.deepEqual(typo.value.results, [], 'strict upstream search omits the typo')
      const snapshot = await http(`/batches/${batch.id}/catalogue/location/candidates`)
      assert.strictEqual(snapshot.status, 200)
      validate('CatalogueCandidates', snapshot.value)
      assert.ok(
        snapshot.value.candidates.some(
          (record: { name: string }) => record.name === 'Incoming inspection drawer',
        ),
        'the admitted snapshot still contains the intended record for fuzzy ranking',
      )
      assert.deepEqual(snapshot.value.coverage, { loaded: 3, total: 3, truncated: false })

      const exact = await http(`/batches/${batch.id}/catalogue/supplier?q=7`)
      assert.strictEqual(exact.value.exact_id.status, 'found')
      assert.strictEqual(exact.value.exact_id.record.pk, '7')
      // Selection binds only through the existing observation command.
      const observed = await http(`/batches/${batch.id}/observations`, {
        model: 'company',
        pk: '7',
      })
      assert.strictEqual(observed.status, 201)
      assert.deepEqual(observed.value.mapping, {
        kind: 'company',
        manufacturer: false,
        supplier: true,
      })
      const category = await http(`/batches/${batch.id}/catalogue/category?q=Memory`)
      validate('CatalogueSearch', category.value)
      assert.deepEqual(
        category.value.results.map((record: { pk: string; path: string }) => [
          record.pk,
          record.path,
        ]),
        [['12', 'ICs/Memory']],
      )
      assert.include(
        target.hits,
        '/api/part/category/?limit=50&offset=0&ordering=name&search=Memory',
      )
      const read = await http(`/batches/${batch.id}/observations`, { model: 'category', pk: '5' })
      assert.strictEqual(read.status, 201)
      assert.deepInclude(read.value, {
        label: 'ICs',
        mapping: { kind: 'category' },
        path: 'ICs',
        structural: true,
      })
      for (const [model, query, pk, path] of [
        ['manufacturer', 'Nexp', '8', '/api/company/?is_manufacturer=true'],
        [
          'parameter_template',
          'Resis',
          '165',
          '/api/parameter/template/?enabled=true&for_model=part.part',
        ],
      ]) {
        const answer = await http(`/batches/${batch.id}/catalogue/${model}?q=${query}`)
        assert.strictEqual(answer.status, 200, model)
        validate('CatalogueSearch', answer.value)
        assert.deepEqual(
          answer.value.results.map((record: { pk: string }) => record.pk),
          [pk],
        )
        const listed = await http(`/batches/${batch.id}/catalogue/${model}/candidates`)
        validate('CatalogueCandidates', listed.value)
        assert.include(target.hits, `${path}&limit=50&offset=0&ordering=name&search=${query}`)
        assert.include(target.hits, `${path}&limit=100&offset=0&ordering=name`)
      }
      const mapped = await http(`/batches/${batch.id}/categories/12/mappings`)
      assert.strictEqual(mapped.status, 200)
      assert.deepEqual(mapped.value, {
        target_context_id: identity.context,
        category_pk: '12',
        mappings: [{ pk: '311', template_pk: '165' }],
      })
      const maker = await http(`/batches/${batch.id}/observations`, { model: 'company', pk: '8' })
      assert.deepEqual(maker.value.mapping, { kind: 'company', manufacturer: true, supplier: true })
      const template = await http(`/batches/${batch.id}/observations`, {
        model: 'parameter_template',
        pk: '165',
      })
      assert.deepEqual(template.value.mapping, {
        kind: 'parameter_template',
        model_type: null,
        enabled: true,
      })
      const shelf = await http(`/batches/${batch.id}/observations`, { model: 'location', pk: '12' })
      assert.strictEqual(shelf.value.path, 'Bench/Drawer 4')
      const { observations } = (await http(`/batches/${batch.id}`)).value
      assert.deepEqual(
        observations.find((item: { id: string }) => item.id === shelf.value.id),
        shelf.value,
      )
      assert.deepEqual(
        observations.find((item: { id: string }) => item.id === read.value.id),
        read.value,
        'the batch keeps the path and kind as read',
      )
      assert.notProperty(
        observations.find((item: { pk: string }) => item.pk === '7'),
        'structural',
      )
      assert.strictEqual(sink.hits.length, 0, 'upstream next links are never followed')

      const hitsBefore = target.hits.length
      const refusedBeforeTraffic: Array<[string, number]> = [
        [`/batches/${randomUUID()}/catalogue/location?q=Drawer`, 404],
        [`/batches/${batch.id}/catalogue/stock?q=Drawer`, 400],
        [`/batches/${batch.id}/catalogue/location?q=${'x'.repeat(101)}`, 400],
        [`/batches/${batch.id}/catalogue/location?q=a%0Ab`, 400],
        [`/batches/${batch.id}/catalogue/location`, 400],
        [`/batches/${randomUUID()}/categories/12/mappings`, 404],
        [`/batches/${batch.id}/categories/0/mappings`, 400],
      ]
      for (const [path, status] of refusedBeforeTraffic) {
        assert.strictEqual((await http(path)).status, status, path)
      }
      assert.strictEqual(target.hits.length, hitsBefore, 'refusals send no target request')

      for (const [failure, code] of [
        ['redirect', 'catalogue_unavailable'],
        ['error', 'catalogue_unavailable'],
        ['invalid', 'catalogue_unavailable'],
      ] as const) {
        mode = failure
        const refused = await http(`/batches/${batch.id}/catalogue/location?q=Drawer`)
        assert.strictEqual(refused.status, 503, failure)
        assert.strictEqual(refused.value.code, code)
        const unmapped = await http(`/batches/${batch.id}/categories/12/mappings`)
        assert.deepEqual([unmapped.status, unmapped.value.code], [503, code], failure)
      }
      assert.strictEqual(sink.hits.length, 0, 'the redirect sink was never reached')

      // A target-context rotation while the read is in flight makes its result unusable.
      mode = 'rotate'
      rotate = async () => {
        const next = randomUUID()
        await db.pool.query('INSERT INTO target_context VALUES ($1,$2,2,$3)', [
          next,
          identity.target,
          Buffer.alloc(32, 1),
        ])
        await db.pool.query('UPDATE target SET current_context_id=$1 WHERE id=$2', [
          next,
          identity.target,
        ])
        rotate = undefined
      }
      const rotated = await http(`/batches/${batch.id}/catalogue/location?q=Drawer`)
      assert.strictEqual(rotated.status, 409)
      assert.strictEqual(rotated.value.code, 'target_context_changed')
      mode = 'normal'
      const rotatedHits = target.hits.length
      assert.strictEqual(
        (await http(`/batches/${batch.id}/catalogue/location?q=Drawer`)).status,
        409,
      )
      assert.strictEqual(
        target.hits.length,
        rotatedHits,
        'a stale context is refused before traffic',
      )
    } finally {
      await app.close()
      await runtime.close()
      await target.close()
      await sink.close()
      await db.pool.query(`DROP OWNED BY ${role}`)
      await db.pool.query(`DROP ROLE ${role}`)
      await db.dispose()
    }
  })

  test('archived batches and unconfigured targets refuse catalogue reads without traffic', async () => {
    const target = await controlled((_url, response) =>
      json(response, { count: 0, next: null, previous: null, results: [] }),
    )
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const config = {
      origin: 'http://127.0.0.1:1',
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
      credentialRef: 'catalogue_fixture',
      apiKey: 'fake-only',
    }
    const app = createServer(config)
    await registerCapture(app, db.pool, config)
    config.origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const token = (await (await fetch(`${config.origin}/api/v1/bootstrap`)).json())
      .csrf_token as string
    const post = (path: string, body: unknown) =>
      fetch(`${config.origin}/api/v1${path}`, {
        method: 'POST',
        headers: {
          origin: config.origin,
          ...clientLevel,
          'x-intake-csrf': token,
          'idempotency-key': randomUUID(),
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }).then((response) => response.json())
    try {
      const batch = await post('/batches', { title: 'Unconfigured', note: '' })
      const unconfigured = await fetch(
        `${config.origin}/api/v1/batches/${batch.id}/catalogue/supplier?q=Mouser`,
      )
      assert.strictEqual(unconfigured.status, 503)
      assert.strictEqual((await unconfigured.json()).code, 'catalogue_unavailable')
      await post(`/batches/${batch.id}/edits`, {
        expected_revision: batch.revision,
        change: { kind: 'batch', archived: true },
      })
      const archived = await fetch(
        `${config.origin}/api/v1/batches/${batch.id}/catalogue/supplier/candidates`,
      )
      assert.strictEqual(archived.status, 409)
      const mappings = await fetch(
        `${config.origin}/api/v1/batches/${batch.id}/categories/12/mappings`,
      )
      assert.strictEqual(mappings.status, 409)
      assert.strictEqual(target.hits.length, 0)
    } finally {
      await app.close()
      await target.close()
      await db.dispose()
    }
  })
})
