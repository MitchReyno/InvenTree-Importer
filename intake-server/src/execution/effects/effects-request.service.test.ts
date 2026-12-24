import { assert, describe, expect, test } from 'vitest'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { LIST_BODY_MAX_BYTES } from '#/inventory/match-reads.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { EMPTY_PARAMETER, EXISTING_PART, existingPartPlan } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import type { EffectStep } from './effects-step.ts'
import { performListRead, performSupportedRequest } from './effects-request.service.ts'

useSystemClock()

const LOCATION = { name: 'Shelf C', description: 'Reels', parent: '12' }
const json = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status })
const lost = async (): Promise<Response> => {
  throw new Error('connection dropped')
}

/** One effect of a run and the request that sends it, whatever the reply. */
async function sending(version: 3 | 4 = 3, plan = newRecordsPlan({ version }).plan) {
  const { keys } = newRecordsPlan({ version })
  const run = await effectsRun(plan)
  const stepOf = (key: string): EffectStep =>
    [...plan.effects, ...plan.operations].find((step) => step.operationKey === key)!
  const request = (
    kind: 'read' | 'create' | 'verify',
    specification: unknown,
    send: () => Promise<Response>,
    {
      key = keys.createLocation,
      maxBytes,
      changes = {},
      health = run.context.health,
    }: {
      key?: string
      maxBytes?: number
      changes?: Partial<ApplyDependencies>
      health?: () => Promise<undefined>
    } = {},
  ) =>
    performSupportedRequest(
      { ...run.deps, ...changes },
      { ...run.context, health },
      stepOf(key),
      kind,
      specification,
      send,
      undefined,
      maxBytes,
    )
  /** What the journal keeps of the last request: its outcome, and its effect if it has one. */
  const kept = () => {
    const result = run.tables.executor_supported_result!.at(-1)!
    const effect = run.tables.executor_supported_effect!.find(
      (row) => row.intent_id === result.intent_id,
    )
    return [result.outcome, result.status, effect?.certainty ?? null]
  }
  return { ...run, keys, request, kept }
}

describe('effects-request.service', () => {
  test('a create is confirmed only by a reply repeating every field sent', async () => {
    const spec = { kind: 'create_location', body: LOCATION }
    for (const [status, body, certainty] of [
      [201, { pk: 12001, ...LOCATION }, 'confirmed'],
      [201, { pk: 12001, ...LOCATION, name: 'Shelf D' }, 'unknown'],
      [200, { pk: 12001, ...LOCATION }, 'unknown'],
      [201, [{ pk: 1 }, { pk: 2 }], 'unknown'],
      [400, { name: ['Taken'] }, 'unknown'],
    ] as const) {
      const { request, kept, state, keys } = await sending()

      const reply = await request('create', spec, json(status, body))

      assert.strictEqual(reply!.status, status)
      assert.deepEqual(kept(), ['response', status, certainty])
      assert.strictEqual((await state(keys.createLocation)).certainty, certainty)
    }
  })

  test('a lost reply leaves a create unknown, and a read without an effect', async () => {
    const created = await sending()
    const read = await sending()

    assert.isNull(
      await created.request('create', { kind: 'create_location', body: LOCATION }, lost),
    )
    assert.isNull(await read.request('read', { kind: 'get_location', pk: '12' }, lost))

    assert.deepEqual(created.kept(), ['transport_loss', null, 'unknown'])
    assert.deepEqual(read.kept(), ['transport_loss', null, null])
  })

  test('a reply longer than allowed is lost, not cut short', async () => {
    const { request, kept } = await sending()

    const read = request('read', { kind: 'get_location', pk: '12' }, json(200, { pk: '12' }), {
      maxBytes: 4,
    })

    assert.isNull(await read)
    assert.deepEqual(kept(), ['transport_loss', null, null])
  })

  test('an update belongs to the record it was sent to, whatever came back', async () => {
    const { plan, steps, fills } = existingPartPlan()
    const key = steps.emptyParameter.operationKey
    const { template, value } = fills.emptyParameter
    // As `sendStageWrite` asks: the reply must name the row, its Part, its template and the value.
    const row = { pk: EMPTY_PARAMETER, template, model_type: 'part.part', model_id: EXISTING_PART }
    const body = { ...row, data: value }
    const spec = {
      kind: 'parameter_fill',
      updatedPk: EMPTY_PARAMETER,
      sent: { data: value },
      body,
    }
    for (const [send, certainty] of [
      [json(200, body), 'confirmed'],
      [json(200, { ...body, pk: '5502' }), 'unknown'],
      [json(200, { ...body, model_id: '145' }), 'unknown'],
      [json(200, { ...body, template: '203' }), 'unknown'],
      [json(200, { ...body, data: '' }), 'unknown'],
      [json(200, { pk: EMPTY_PARAMETER, data: value }), 'unknown'],
      [json(201, body), 'unknown'],
      [lost, 'unknown'],
    ] as const) {
      const { request, state } = await sending(3, plan)
      await request('create', spec, send, { key })

      assert.deepInclude(await state(key), { certainty, remotePks: [EMPTY_PARAMETER] })
    }
  })

  test('a file or a link is never confirmed by its own reply', async () => {
    const { request, keys, kept } = await sending(4)

    await request('create', { kind: 'part_attachment', body: {} }, json(201, { pk: '13001' }), {
      key: keys.file,
    })
    assert.deepEqual(kept(), ['response', 201, 'unknown'])

    const { response } = caseNamed('barcode_link_free')
    const body = { barcode: 'bi1:key', stockitem: '7101' }
    const link = { kind: 'link_stock_barcode', linkedPk: '7101', body }
    for (const [status, reply] of [
      [response.status, response.body],
      // No InvenTree sends this; it is the reply that would confirm any other create.
      [201, { pk: '7101', ...body }],
    ] as const) {
      const other = await sending(4)
      await other.request('create', link, json(status, reply), { key: keys.link })
      assert.deepEqual(other.kept(), ['response', status, 'unknown'])
      assert.deepEqual((await other.state(keys.link)).remotePks, ['7101'])
    }
  })

  test('a claim lost after the intent sends nothing, and says so', async () => {
    const { request, inventory, keys, kept, state } = await sending()
    let healthy = true
    const sent = { count: 0 }

    const reply = await request(
      'create',
      { kind: 'create_location', body: LOCATION },
      async () => {
        sent.count += 1
        return new Response('{}')
      },
      {
        changes: {
          checkpoint: async (phase) => {
            healthy &&= phase !== 'intent_committed'
          },
        },
        health: async () => {
          if (!healthy) {
            throw new Error('writer_connection_lost')
          }
          return undefined
        },
      },
    )

    assert.isNull(reply)
    assert.strictEqual(sent.count, 0)
    assert.lengthOf(inventory.calls, 0)
    assert.deepEqual(kept(), ['proven_not_sent', null, 'none'])
    assert.strictEqual((await state(keys.createLocation)).certainty, 'none')
  })

  test('a create that cannot be witnessed is not sent, and stays unexplained', async () => {
    const { request, deps, snapshot, tables } = await sending()
    const sent = { count: 0 }
    const gate = {
      ...deps.gate,
      witness: async () => {
        throw new Error('disk full')
      },
    }

    await expect(
      request(
        'create',
        { kind: 'create_location', body: LOCATION },
        async () => {
          sent.count += 1
          return new Response('{}')
        },
        { changes: { gate } },
      ),
    ).rejects.toThrow('disk full')
    assert.strictEqual(sent.count, 0)
    assert.lengthOf(tables.executor_supported_result!, 0)
    assert.strictEqual((await snapshot()).state, 'recovery_required')
  })

  test('a list is read up to the bound preparation reads it to, whatever the journal keeps', async () => {
    const operation = { kind: 'list_part_parameters', part: '9', limit: 100, offset: 0 } as const
    for (const [size, outcome] of [
      [LIST_BODY_MAX_BYTES, 'response'],
      [LIST_BODY_MAX_BYTES + 1, 'transport_loss'],
    ] as const) {
      const { deps, context, plan, keys, tables } = await sending()
      const step = plan.effects.find((item) => item.operationKey === keys.createLocation)!
      const transport = { matchList: async () => new Response(Buffer.alloc(size, ' ')) }

      const reply = await performListRead(deps, context, step, transport, operation, undefined)

      assert.strictEqual(reply?.bytes.length, outcome === 'response' ? size : undefined)
      const kept = tables.executor_supported_result!.at(-1)!
      assert.deepEqual([kept.outcome, kept.response_bytes], [outcome, null])
    }
  })
})
