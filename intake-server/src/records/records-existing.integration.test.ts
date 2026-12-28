import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import {
  MAX_EXISTING_RECORDS,
  UPDATE_REQUIRED_HEADER,
  validate,
  type BatchRecordDto,
  type BatchRecordsDto,
} from '@invimport/contracts'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { fail } from '#/capture/model.ts'
import { existingValuesReader } from '#/records/existing.ts'
import { registerRecords } from '#/records/routes.ts'
import type { ReadOperation } from '#/inventory/transport.ts'
import { clientLevel, outdatedLevels } from '#test/support/client-level.ts'

useSystemClock()

describe('records-existing', () => {
  const context = '00000000-0000-4000-8000-0000000000c1'
  const mappedRecord = (key: string, model: string, pk: string) =>
    ({ key, mapped: { model, pk } }) as unknown as BatchRecordDto

  function target(rows: Record<string, { status: number; body?: unknown }>) {
    const reads: ReadOperation[] = []
    return {
      reads,
      target: {
        targetContextId: context,
        read: async (operation: ReadOperation) => {
          reads.push(operation)
          const row = rows[`${operation.kind}:${operation.pk}`] ?? { status: 404 }
          return new Response(row.body === undefined ? null : JSON.stringify(row.body), {
            status: row.status,
            headers: { 'content-type': 'application/json' },
          })
        },
      },
    }
  }

  test('reads each mapped record’s current values, and says which could not be read', async () => {
    const { target: fake, reads } = target({
      'get_part:12': { status: 200, body: { pk: 12, name: 'RES 1k 0603', description: '' } },
      'get_company:7': { status: 200, body: { pk: 7, name: 'Yageo', description: 'Resistors' } },
      'get_parameter_template:3': { status: 200, body: { pk: 3, name: 'Resistance', units: 'Ω' } },
      'get_location:5': { status: 200, body: { pk: 5, name: 'Bin 4', pathstring: 'Shelf/Bin 4' } },
      'get_category:9': { status: 500 },
      'get_category:10': { status: 200, body: { pk: 11, name: 'Wrong record' } },
    })
    const read = existingValuesReader({ ...fake })
    const result = await read([
      mappedRecord('part:a', 'part', '12'),
      mappedRecord('company:manufacturer:7', 'company', '7'),
      mappedRecord('parameter_template:3', 'parameter_template', '3'),
      mappedRecord('location:5', 'location', '5'),
      mappedRecord('category:9', 'category', '9'),
      mappedRecord('category:10', 'category', '10'),
      mappedRecord('category:404', 'category', '404'),
      { key: 'tag:SMD' } as BatchRecordDto,
    ])
    validate('RecordExistingValues', result)
    assert.strictEqual(result.target_context_id, context)
    assert.strictEqual(result.truncated, false)
    assert.deepEqual(result.records, [
      {
        key: 'part:a',
        status: 'found',
        fields: [
          { name: 'name', value: 'RES 1k 0603' },
          { name: 'description', value: null },
        ],
      },
      {
        key: 'company:manufacturer:7',
        status: 'found',
        fields: [
          { name: 'name', value: 'Yageo' },
          { name: 'description', value: 'Resistors' },
        ],
      },
      {
        key: 'parameter_template:3',
        status: 'found',
        fields: [
          { name: 'name', value: 'Resistance' },
          { name: 'description', value: null },
          { name: 'units', value: 'Ω' },
        ],
      },
      {
        key: 'location:5',
        status: 'found',
        fields: [
          { name: 'name', value: 'Bin 4' },
          { name: 'description', value: null },
          { name: 'path', value: 'Shelf/Bin 4' },
        ],
      },
      { key: 'category:9', status: 'unavailable' },
      { key: 'category:10', status: 'unavailable' },
      { key: 'category:404', status: 'not_found' },
    ])
    assert.strictEqual(reads.length, 7)
  })

  test('reads at most the request limit and says the rest were left', async () => {
    const { target: fake, reads } = target({})
    const records = Array.from({ length: MAX_EXISTING_RECORDS + 3 }, (_, n) =>
      mappedRecord(`category:${n + 1}`, 'category', String(n + 1)),
    )
    const result = await existingValuesReader({ ...fake })(records)
    assert.strictEqual(result.records.length, MAX_EXISTING_RECORDS)
    assert.strictEqual(result.truncated, true)
    assert.strictEqual(reads.length, MAX_EXISTING_RECORDS)
  })

  test('records not reached within the request’s budget read as unavailable', async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const { target: fake, reads } = target({})
    const slow = {
      ...fake,
      read: async (operation: ReadOperation) => {
        clock += 20000
        return fake.read(operation)
      },
    }
    const result = await existingValuesReader(slow)(
      Array.from({ length: 6 }, (_, n) => mappedRecord(`category:${n}`, 'category', String(n))),
    )
    // The first read spends the whole budget, so no other read starts.
    assert.strictEqual(reads.length, 1)
    assert.ok(result.records.slice(1).every((item) => item.status === 'unavailable'))
  })

  test('a body without the record’s fields is unavailable, not an empty record', async () => {
    const { target: fake } = target({
      'get_part:12': { status: 200, body: { pk: 12, error: 'permission denied' } },
      'get_part:13': { status: 200, body: { pk: 13, name: 'RES', description: 7 } },
      'get_part:14': { status: 200, body: { pk: 14, name: 'RES', description: '' } },
      'get_parameter_template:3': {
        status: 200,
        body: { pk: 3, name: 'Resistance', units: ['Ω'] },
      },
    })
    const result = await existingValuesReader({ ...fake })([
      mappedRecord('part:a', 'part', '12'),
      mappedRecord('part:b', 'part', '13'),
      mappedRecord('part:c', 'part', '14'),
      mappedRecord('parameter_template:3', 'parameter_template', '3'),
    ])
    assert.deepEqual(
      result.records.map((item) => item.status),
      ['unavailable', 'unavailable', 'found', 'unavailable'],
    )
  })

  test('a read still in flight when the budget runs out is cut off as unavailable', async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const { target: fake } = target({})
    const hanging = {
      ...fake,
      // The first read never answers; the clock passes the budget meanwhile.
      read: (operation: ReadOperation) => {
        clock = 14990
        return operation.pk === '1' ? new Promise<Response>(() => {}) : fake.read(operation)
      },
    }
    const started = Date.now()
    const result = await existingValuesReader(hanging)([
      mappedRecord('category:1', 'category', '1'),
    ])
    assert.deepEqual(result.records, [{ key: 'category:1', status: 'unavailable' }])
    assert.ok(Date.now() - started < 5000)
  })

  const routeBatchId = '00000000-0000-4000-8000-0000000000b1'
  const routeConfig = devConfig({
    INTAKE_ORIGIN: 'http://127.0.0.1:4334',
    INTAKE_CREDENTIAL_REF: 'records-existing-fixture',
    INTAKE_DEV_API_KEY: 'synthetic-only',
  })

  async function createLookupApp(options: {
    projection: () => BatchRecordsDto
    rows: Record<string, { status: number; body?: unknown }>
    fence?: () => Promise<void>
  }) {
    const { target: fake, reads } = target(options.rows)
    const app = createServer(routeConfig)
    registerRecords(app, routeConfig, async () => options.projection(), {
      read: existingValuesReader({ ...fake }),
      part: async () => assert.fail('these tests read no Part’s holdings'),
      fence: options.fence ?? (async () => undefined),
    })
    const boot = await app.inject({
      method: 'GET',
      url: '/api/v1/bootstrap',
      headers: { host: '127.0.0.1:4334' },
    })
    const csrf = (boot.json() as { csrf_token: string }).csrf_token
    const postLookup = (body: unknown, level: Record<string, string> = clientLevel) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/batches/${routeBatchId}/records/existing/lookup`,
        headers: {
          host: '127.0.0.1:4334',
          origin: 'http://127.0.0.1:4334',
          'content-type': 'application/json',
          ...level,
          'x-intake-csrf': csrf,
        },
        payload: JSON.stringify(body),
      })
    const getLegacy = () =>
      app.inject({
        method: 'GET',
        url: `/api/v1/batches/${routeBatchId}/records/existing`,
        headers: { host: '127.0.0.1:4334' },
      })
    return { app, reads, postLookup, getLegacy }
  }

  function sixtyRecordProjection(revision = '7'): BatchRecordsDto {
    const records = Array.from({ length: 60 }, (_, index) =>
      mappedRecord(`company:supplier:${index + 1}`, 'company', String(index + 1)),
    )
    records.push({ key: 'tag:SMD' } as BatchRecordDto)
    return {
      batch_id: routeBatchId,
      revision,
      counts: [],
      records,
    }
  }

  test('targeted lookup reads only the sixtieth mapped record in requested order and skips foreign or unmapped keys', async () => {
    const { app, reads, postLookup, getLegacy } = await createLookupApp({
      projection: () => sixtyRecordProjection('7'),
      rows: {
        'get_company:60': {
          status: 200,
          body: { pk: 60, name: 'Sixtieth Co', description: 'Late' },
        },
        'get_company:2': { status: 404 },
        'get_company:3': { status: 500 },
      },
    })
    try {
      const single = await postLookup({ revision: '7', keys: ['company:supplier:60'] })
      assert.strictEqual(single.statusCode, 200, single.body)
      const singleBody = single.json()
      validate('RecordExistingValues', singleBody)
      assert.strictEqual(singleBody.truncated, false)
      assert.deepEqual(singleBody.records, [
        {
          key: 'company:supplier:60',
          status: 'found',
          fields: [
            { name: 'name', value: 'Sixtieth Co' },
            { name: 'description', value: 'Late' },
          ],
        },
      ])
      assert.strictEqual(reads.length, 1)
      assert.deepEqual(reads[0], { kind: 'get_company', pk: '60' })

      const foreign = await postLookup({
        revision: '7',
        keys: ['company:supplier:999', 'tag:SMD'],
      })
      assert.strictEqual(foreign.statusCode, 200, foreign.body)
      assert.deepEqual(foreign.json().records, [])
      assert.strictEqual(foreign.json().truncated, false)
      assert.strictEqual(reads.length, 1)

      const mixed = await postLookup({
        revision: '7',
        keys: ['company:supplier:3', 'company:supplier:60', 'company:supplier:2', 'tag:SMD'],
      })
      assert.strictEqual(mixed.statusCode, 200, mixed.body)
      assert.deepEqual(
        mixed
          .json()
          .records.map((item: { key: string; status: string }) => [item.key, item.status]),
        [
          ['company:supplier:3', 'unavailable'],
          ['company:supplier:60', 'found'],
          ['company:supplier:2', 'not_found'],
        ],
      )
      assert.strictEqual(reads.length, 4)

      const legacy = await getLegacy()
      assert.strictEqual(legacy.statusCode, 200)
      assert.strictEqual(legacy.json().records.length, MAX_EXISTING_RECORDS)
      assert.strictEqual(legacy.json().truncated, true)
    } finally {
      await app.close()
    }
  })

  test('targeted lookup only reads, so a browser of any client level may send it', async () => {
    const { app, reads, postLookup } = await createLookupApp({
      projection: () => sixtyRecordProjection('7'),
      rows: { 'get_company:60': { status: 200, body: { pk: 60, name: 'Sixtieth Co' } } },
    })
    try {
      for (const level of outdatedLevels) {
        const response = await postLookup({ revision: '7', keys: ['company:supplier:60'] }, level)
        assert.strictEqual(response.statusCode, 200, response.body)
        assert.strictEqual(response.headers[UPDATE_REQUIRED_HEADER], undefined)
      }
      assert.strictEqual(reads.length, 3)
    } finally {
      await app.close()
    }
  })

  test('targeted lookup rejects bad inputs with 400 and revision mismatches with 409 before target traffic', async () => {
    let current = sixtyRecordProjection('7')
    const { app, reads, postLookup } = await createLookupApp({
      projection: () => current,
      rows: {
        'get_company:1': { status: 200, body: { pk: 1, name: 'One', description: '' } },
      },
    })
    try {
      const emptyKeys = await postLookup({ revision: '7', keys: [] })
      assert.strictEqual(emptyKeys.statusCode, 400)

      const duplicateKeys = await postLookup({
        revision: '7',
        keys: ['company:supplier:1', 'company:supplier:1'],
      })
      assert.strictEqual(duplicateKeys.statusCode, 400)

      const tooManyKeys = await postLookup({
        revision: '7',
        keys: Array.from(
          { length: MAX_EXISTING_RECORDS + 1 },
          (_, i) => `company:supplier:${i + 1}`,
        ),
      })
      assert.strictEqual(tooManyKeys.statusCode, 400)

      const emptyKey = await postLookup({ revision: '7', keys: [''] })
      assert.strictEqual(emptyKey.statusCode, 400)

      const longKey = await postLookup({ revision: '7', keys: ['x'.repeat(257)] })
      assert.strictEqual(longKey.statusCode, 400)

      const staleBeforeRead = await postLookup({ revision: '6', keys: ['company:supplier:1'] })
      assert.strictEqual(staleBeforeRead.statusCode, 409)
      assert.strictEqual(staleBeforeRead.json().code, 'revision_conflict')
      assert.strictEqual(reads.length, 0)

      // Same-key remapping between chunks advances revision, refusing the second chunk before target reads.
      const firstChunk = await postLookup({ revision: '7', keys: ['company:supplier:1'] })
      assert.strictEqual(firstChunk.statusCode, 200)
      assert.strictEqual(reads.length, 1)

      current = {
        ...sixtyRecordProjection('8'),
        records: [mappedRecord('company:supplier:1', 'company', '999')],
      }
      const secondChunk = await postLookup({ revision: '7', keys: ['company:supplier:1'] })
      assert.strictEqual(secondChunk.statusCode, 409)
      assert.strictEqual(secondChunk.json().code, 'revision_conflict')
      assert.strictEqual(reads.length, 1)
    } finally {
      await app.close()
    }
  })

  test('targeted lookup enforces target rotation fence before and after reads', async () => {
    let fenceCalls = 0
    const { app, reads, postLookup } = await createLookupApp({
      projection: () => sixtyRecordProjection('7'),
      rows: {
        'get_company:1': { status: 200, body: { pk: 1, name: 'One', description: '' } },
      },
      fence: async () => {
        fenceCalls += 1
        if (fenceCalls === 2) {
          fail('target_context_changed', 409)
        }
      },
    })
    try {
      const response = await postLookup({ revision: '7', keys: ['company:supplier:1'] })
      assert.strictEqual(response.statusCode, 409)
      assert.strictEqual(response.json().code, 'target_context_changed')
      assert.strictEqual(reads.length, 1)
    } finally {
      await app.close()
    }
  })
})
