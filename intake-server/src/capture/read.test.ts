import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { captureRead } from '#/capture/read.ts'
import { captureLogs } from '#test/support/logs.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'

useSystemClock()

describe('capture-read', () => {
  test('capture read accepts only exact identity and bounded complete data; no absence from failed reads', async () => {
    const operations: unknown[] = []
    const read = captureRead(async (op) => {
      operations.push(op)
      return new Response('{"pk":"9007199254740993","name":"100 Ω"}')
    })
    assert.deepEqual(await read({ model: 'part', pk: '9007199254740993' }), { label: '100 Ω' })
    assert.deepEqual(operations, [{ kind: 'get_part', pk: '9007199254740993' }])
    for (const [body, status] of [
      ['{"pk":1,"name":"wrong identity"}', 200],
      ['{"pk":9007199254740993,"name":"unsafe"}', 200],
      ['{"pk":"93","pk":"93","name":"duplicate"}', 200],
      ['x'.repeat(65537), 200],
      ['{"detail":"not authorized"}', 403],
      ['{}', 404],
    ] as const) {
      await expect(
        captureRead(async () => new Response(body, { status }))({ model: 'part', pk: '93' }),
      ).rejects.toThrow(/inventory_read_unavailable/)
    }
    assert.deepEqual(
      await captureRead(async () => new Response('{"pk":104,"name":"Drawer 4"}'))({
        model: 'location',
        pk: '104',
      }),
      { label: 'Drawer 4' },
    )
  })

  test('a Part InvenTree has no category for is read as one without, and only null says so', async () => {
    const recorded = caseNamed('part_read_without_category').response.body as Record<
      string,
      unknown
    >
    const read = (change: object, includeTags?: true) =>
      captureRead(async () => new Response(JSON.stringify({ ...recorded, ...change })))({
        model: 'part',
        pk: '2',
        ...(includeTags ? { includeTags } : {}),
      })

    assert.strictEqual(recorded.category, null)
    assert.deepEqual(await read({}), {
      label: 'Loose part',
      partIdentity: { category_id: null },
    })
    assert.deepEqual(await read({ tags: ['smd'] }, true), {
      label: 'Loose part',
      partIdentity: { category_id: null, tags: ['smd'] },
    })
    assert.deepEqual((await read({ category: 81 })).partIdentity, { category_id: '81' })
    for (const category of [0, -1, 1.5, '', 'null', false, {}, [], '9223372036854775808']) {
      await expect(read({ category }), JSON.stringify(category)).rejects.toThrow(
        /inventory_read_unavailable/,
      )
    }
    await expect(read({ tags: 'smd' }, true)).rejects.toThrow(/inventory_read_unavailable/)
  })

  test('a category read keeps its path and kind, and a location read its path', async () => {
    const read = (row: object) =>
      captureRead(async () => new Response(JSON.stringify({ pk: 12, name: 'Memory', ...row })))({
        model: 'category',
        pk: '12',
      })
    const base = { label: 'Memory', mapping: { kind: 'category' as const } }
    assert.deepEqual(await read({ pathstring: 'ICs/Memory', structural: false }), {
      ...base,
      path: 'ICs/Memory',
      structural: false,
    })
    assert.deepEqual(await read({}), base)
    assert.deepEqual(await read({ pathstring: '' }), base)
    for (const row of [
      { pathstring: 7 },
      { pathstring: 'x'.repeat(251) },
      { pathstring: 'ICs\u0000/Memory' },
      { structural: 'no' },
    ]) {
      await expect(read(row), JSON.stringify(row)).rejects.toThrow(/inventory_read_unavailable/)
    }
    const location = captureRead(
      async () => new Response('{"pk":12,"name":"Drawer","pathstring":"Bench/Drawer"}'),
    )
    assert.deepEqual(await location({ model: 'location', pk: '12' }), {
      label: 'Drawer',
      path: 'Bench/Drawer',
    })
  })

  test('a parameter template is read with the values it takes, when InvenTree says', async () => {
    const read = (rules: object) => {
      const row = { pk: 2, name: 'Resistance', model_type: null, enabled: true, ...rules }
      const reader = captureRead(async () => new Response(JSON.stringify(row)))
      return reader({ model: 'parameter_template', pk: '2' })
    }
    const base = {
      label: 'Resistance',
      mapping: { kind: 'parameter_template' as const, model_type: null, enabled: true },
    }
    const rules = { checkbox: false, choices: '', units: 'ohm', selectionlist: null }
    assert.deepEqual(await read(rules), {
      ...base,
      templateValues: {
        checkbox: false,
        choices: [],
        units: 'ohm',
        selectionList: null,
        unique: 'none',
      },
    })
    assert.deepEqual(await read({}), base)
  })

  test('a refused answer whose body has already failed keeps the upstream status in its log record', async (t) => {
    const log = captureLogs(t)
    const body = new ReadableStream({
      start(controller) {
        controller.error(new Error('connection reset'))
      },
    })
    await expect(
      captureRead(async () => new Response(body, { status: 502 }))({ model: 'part', pk: '93' }),
    ).rejects.toThrow(/inventory_read_unavailable/)
    const failed = log.records.filter((record) => record.event === 'inventory_read_failed')
    assert.strictEqual(failed.length, 1)
    assert.deepEqual((failed[0]!.error as { context?: unknown }).context, { status: 502 })
  })
})
