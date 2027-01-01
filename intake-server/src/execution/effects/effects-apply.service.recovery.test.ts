import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { LATER_RUN, newRecordsRun, recordsOf } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { deletedReply, onCreate, written, type Instead } from '#test/support/fake-inventory.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { selectSupportedRecovery } from './effects-recovery.service.ts'

useSystemClock()

describe('effects-apply.service', () => {
  describe('a write with no answer', () => {
    test('stops the run, and is not sent again', async () => {
      const lost = onCreate('create_part', 'drop')
      const { apply, inventory, keys, state, tables } = await newRecordsRun({ makes: 'part' }, lost)

      assert.strictEqual((await apply()).state, 'recovery_required')
      const sent = inventory.writes().length
      assert.strictEqual(tables.executor_guard![0]!.active_run, RUN.runId, 'it keeps its source')
      assert.strictEqual(written(inventory.writes().at(-1)!), 'create_part')
      assert.deepInclude(await state(keys.createPart), { certainty: 'unknown', remotePks: [] })

      await apply()
      assert.lengthOf(inventory.writes(), sent)
    })

    test('is settled by reading the record its reply named', async () => {
      const partial = onCreate('create_part', { status: 201, body: { pk: '8101' } })
      const { apply, inventory, keys, recover, state } = await newRecordsRun(
        { makes: 'part' },
        partial,
      )
      await apply()
      assert.deepInclude(await state(keys.createPart), {
        certainty: 'unknown',
        remotePks: ['8101'],
      })
      const sent = inventory.writes().length

      await apply([await recover(keys.createPart, 'verify_effect')])

      assert.deepInclude(await state(keys.createPart), {
        certainty: 'confirmed',
        verification: 'matches',
      })
      assert.lengthOf(inventory.writes(), sent)
      assert.deepEqual(inventory.calls.at(-1), ['readSupported', 'create_part', '8101'])
    })
  })

  describe('a write whose record was deleted before it was confirmed', () => {
    const KINDS = [
      ['create_location', 'createLocation', '12001'],
      ['create_company', 'createCompany', '12501'],
      ['create_part', 'createPart', '8101'],
      ['parameter', 'parameter', '9101'],
      ['manufacturer', 'manufacturer', '9102'],
      ['supplier', 'supplier', '9103'],
      ['create_stock', 'newStock', '7101'],
    ] as const

    /** Checks an unknown create of each kind whose record's read answers `reply`. */
    async function checked([kind, name, pk]: (typeof KINDS)[number], reply: ReturnType<Instead>) {
      const lost = onCreate(kind, { status: 201, body: { pk } })
      const run = await newRecordsRun({}, (call) =>
        call[0] === 'readSupported' && call[1] === kind && call[2] === pk ? reply : lost(call),
      )
      await run.apply()
      const sent = run.inventory.writes().length
      const settled = await run.apply([await run.recover(run.keys[name], 'verify_effect')])
      assert.lengthOf(run.inventory.writes(), sent, 'nothing is sent again')
      return { settled: settled.state, state: await run.state(run.keys[name]) }
    }

    test('settles, and frees the run', async () => {
      for (const each of KINDS) {
        const { settled, state } = await checked(each, deletedReply(each[0]))
        assert.deepInclude(
          state,
          { certainty: 'none', conflict: 'own_record_missing', remotePks: [each[2]] },
          each[0],
        )
        assert.strictEqual(settled, 'settled_incomplete')
      }
    })

    test('stays unknown while its read says anything else', async () => {
      const [location] = KINDS
      for (const reply of [
        { status: 404, body: {} },
        deletedReply('create_part'),
        { ...deletedReply('create_location'), status: 403 },
        { status: 200, body: { pk: location[2] } },
        'drop',
      ] as const) {
        const { settled, state } = await checked(location, reply)
        assert.deepInclude(state, { certainty: 'unknown', conflict: null })
        assert.strictEqual(settled, 'recovery_required')
      }
    })
  })

  test('a check says whether the record is as it was made', async () => {
    const read =
      (reply: ReturnType<Instead>): Instead =>
      ([method]) =>
        method === 'readSupported' ? reply : undefined
    for (const [reply, verification] of [
      [{ status: 200, body: { pk: '8101', name: 'Renamed' } }, 'missing_or_changed'],
      [{ status: 404, body: {} }, 'missing_or_changed'],
      [deletedReply('create_part'), 'missing_or_changed'],
      [{ status: 503, body: {} }, 'unavailable'],
      [{ status: 200, body: [] }, 'unavailable'],
    ] as const) {
      const { apply, keys, recover, state } = await newRecordsRun({ makes: 'part' }, read(reply))
      await apply()
      await apply([await recover(keys.createPart, 'verify_effect')])

      assert.deepInclude(await state(keys.createPart), { certainty: 'confirmed', verification })
    }
  })

  test('a check with no answer records nothing', async () => {
    const { apply, keys, recover, state } = await newRecordsRun({ makes: 'part' }, ([method]) =>
      method === 'readSupported' ? 'drop' : undefined,
    )
    await apply()
    await apply([await recover(keys.createPart, 'verify_effect')])

    assert.isNull((await state(keys.createPart)).verification)
  })

  test('a refused create settles, and the run sends what doesn’t need it', async () => {
    const refused = onCreate('create_location', { status: 400, body: { name: ['Taken'] } })
    const { apply, inventory, keys, recover, state } = await newRecordsRun({}, refused)

    assert.strictEqual((await apply()).state, 'settled_incomplete')

    assert.deepInclude(await state(keys.createLocation), { certainty: 'none', rejected: true })
    assert.deepInclude(await state(keys.newStock), { ruledOutBy: 'not_made' })
    assert.deepInclude(await state(keys.createPart), { certainty: 'confirmed' })
    assert.deepInclude(await state(keys.stock), { certainty: 'confirmed' })
    for (const key of [keys.createLocation, keys.newStock]) {
      await expect(recover(key, 'resume_effect')).rejects.toThrow('effect_create_not_recoverable')
    }
    const sent = inventory.writes().length
    await apply()
    assert.lengthOf(inventory.writes(), sent)
  })

  test('a refused upload may have kept its file, so the run waits', async () => {
    const refused: Instead = ([method]) =>
      method === 'sendPartAttachment'
        ? { status: 400, body: { attachment: ['Not allowed'] } }
        : undefined
    const { apply, keys, state } = await newRecordsRun({ makes: 'file' }, refused)

    assert.strictEqual((await apply()).state, 'recovery_required')
    assert.deepInclude(await state(keys.file), { certainty: 'unknown', rejected: false })
  })

  test('new stock is not put in a new location that was found missing', async () => {
    const { apply, inventory, keys, recover, state } = await newRecordsRun(
      {},
      ([method, asked]) => {
        const reads = method === 'read' && (asked as { kind: string }).kind
        // The parameter's template cannot be read once its Part is made, so the run stops there.
        if (reads === 'get_parameter_template' && inventory.records.has('create_part:8101')) {
          return { status: 503, body: {} }
        }
        return method === 'readSupported' ? { status: 404, body: {} } : undefined
      },
    )
    await apply()
    await apply([await recover(keys.createLocation, 'verify_effect')])
    assert.strictEqual((await state(keys.createLocation)).verification, 'missing_or_changed')
    const sent = inventory.writes().length

    await apply([await recover(keys.newStock, 'resume_effect')])
    assert.lengthOf(inventory.writes(), sent)

    // The other line names a location of its own.
    await apply([await recover(keys.stock, 'resume_effect')])
    assert.lengthOf(inventory.writes(), sent + 1)
  })

  describe('a later run of the source', () => {
    /** A settled first run, and an approved second one that uses its records. */
    async function later(instead?: Instead) {
      const first = await newRecordsRun({}, instead)
      await first.apply()
      const records = await recordsOf(first, first)
      const second = newRecordsPlan({ earlier: records, lines: 20 })
      await first.approveLater(second.plan)
      const sent = first.inventory.writes().length
      const apply = () => first.applyRun(LATER_RUN.runId, second.plan)
      return { ...first, second, apply, writes: () => first.inventory.writes().slice(sent) }
    }

    test('uses its records without making or uploading them again', async () => {
      const { apply, inventory, writes } = await later()

      assert.strictEqual((await apply()).state, 'settled_complete')
      assert.deepEqual(writes().map(written), [
        'create_stock',
        'sendStockLink',
        'sendStockAttachment',
        'create_stock',
        'sendStockLink',
      ])
      assert.deepInclude(inventory.records.get('create_stock:7103'), {
        part: '8101',
        location: '12001',
      })
    })

    test('writes no stock once one of them was found missing', async () => {
      const replies = { part: true }
      const { apply, applyRun, client, keys, plan, recover, second, writes } = await later(
        ([method, asked]) => {
          if (method === 'readSupported' && asked === 'create_location') {
            return { status: 404, body: {} }
          }
          const tagged = method === 'read' && (asked as { kind: string }).kind === 'get_tagged_part'
          return tagged && !replies.part ? { status: 503, body: {} } : undefined
        },
      )
      // The later run stops before its first line, and the location is then looked for.
      replies.part = false
      assert.strictEqual((await apply()).state, 'settled_incomplete')
      replies.part = true
      await applyRun(RUN.runId, plan, [await recover(keys.createLocation, 'verify_effect')])

      const resume = await selectSupportedRecovery(
        client,
        LATER_RUN.runId,
        second.keys.stock,
        RUN.actorId,
        'resume_effect',
      )
      await applyRun(LATER_RUN.runId, second.plan, [resume])

      assert.lengthOf(writes(), 0)
    })
  })
})
