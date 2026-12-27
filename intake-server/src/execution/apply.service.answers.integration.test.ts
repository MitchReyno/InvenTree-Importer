import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { resumable } from '#/execution/effects/state-rules.ts'
import { catalogueRunFixture, CREATE_FAULTS, draftedRun } from '#test/support/catalogue-run.ts'
import { DRAFTS, SMALL } from '#test/support/catalogue-plan.ts'
import { answerEffect, onceWaited } from '#test/support/create-answers.ts'
import { fifthEffectsFixture, fourthEffectsFixture } from '#test/support/fourth-effects.ts'
import { assertModelled } from '#test/support/part-effects.ts'

useSystemClock()

describe('apply.service', () => {
  describe('a create whose reply holds what InvenTree made of it', () => {
    test('stock sent with no location is confirmed in its Part’s default one', async (t) => {
      for (const fixture of [fourthEffectsFixture, fifthEffectsFixture]) {
        const f = await fixture()
        testCleanup(t).after(() => f.dispose())
        await f.fixture.fake.setDefaultLocation('144', '55')
        const { runId } = await f.reserve({ operations: [f.stock('a', { location: null })] })

        assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

        assert.deepEqual(
          (await f.fixture.fake.items()).map(({ location }) => location),
          ['55'],
        )
      }
    })

    test('a new Part keeps a tag’s known spelling and a checkbox’s own words, and is confirmed', async (t) => {
      const f = await catalogueRunFixture()
      testCleanup(t).after(() => f.dispose())
      // Greek mu is held; the Part asks for the micro sign.
      await f.fixture.fake.holdTag('10\u03bcF')
      const { resistance } = SMALL
      const flag = { name: 'RoHS', units: null, choices: [], checkbox: true }
      const { fields } = await draftedRun(f, {
        spec: {
          ...resistance.spec,
          tags: ['10\u00b5F'],
          parameters: [{ ...resistance.spec!.parameters![0]!, value: 'Yes' }],
        },
        drafts: { ...resistance.drafts, resistance: { ...DRAFTS.resistance, spec: flag } },
      })
      const { runId } = await f.reserve(fields)

      assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

      const parameters = await f.fixture.db.pool.query(
        "SELECT body->>'data' AS data FROM fake_supported WHERE family = 'parameter'",
      )
      assert.deepEqual(parameters.rows, [{ data: 'True' }])
      const parts = await f.fixture.db.pool.query("SELECT body->'tags' AS tags FROM fake_part")
      assert.deepEqual(parts.rows, [{ tags: ['10\u03bcF'] }])
      await assertModelled(f, runId)
    })
  })

  describe('an answer for a create whose record nothing names', () => {
    /** One stock line whose create reached InvenTree and whose reply was lost. */
    async function lostStock(
      t: TestContext,
      { fixture = fifthEffectsFixture, unplaced = false } = {},
    ) {
      const f = await fixture()
      testCleanup(t).after(() => f.dispose())
      const line = unplaced ? { location: null } : {}
      const { runId } = await f.reserve({ operations: [f.stock('a', line)] })
      await f.fixture.fake.setDefaultLocation('144', '55')
      await f.fixture.fake.fault('drop_response')
      assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
      await f.fixture.fake.fault('none')
      const key = f.capture.a.id
      const own = async () => (await f.states(runId)).find((state) => state.operationKey === key)!
      assert.deepInclude(await own(), { certainty: 'unknown', remotePks: [] })
      const [made] = await f.fixture.fake.items()
      const posts = async () => (await f.requests('POST', '/api/stock/')).length
      return { f, runId, key, own, made: made!, posts }
    }

    test('the item it made is found by its ID, and its line then finishes', async (t) => {
      const { f, runId, key, own, made, posts } = await lostStock(t)

      await answerEffect(f, runId, key, { kind: 'name_record', remotePk: made.pk })

      assert.deepInclude(await own(), { certainty: 'confirmed', remotePks: [made.pk] })
      const [link] = (await f.states(runId)).filter((state) => state.kind === 'link_stock_barcode')
      if (link!.certainty !== 'confirmed') {
        const resume = await f.recover(runId, link!.operationKey, 'resume_effect')
        await f.apply(runId, { recoveryIds: [resume] })
      }
      assert.strictEqual((await f.snapshot(runId)).state, 'settled_complete')
      assert.strictEqual(await posts(), 1)
      await assertModelled(f, runId)
    })

    test('"nothing was made" is contradicted by the item, then accepted once that is ruled out', async (t) => {
      const { f, runId, key, own, made, posts } = await lostStock(t)
      const none = { kind: 'settle_not_made', shownPks: [] } as const
      await expect(f.recover(runId, key, none)).rejects.toThrow('effect_answer_not_offered')

      await answerEffect(f, runId, key, none)

      const contradicted = await own()
      assert.strictEqual(contradicted.certainty, 'unknown')
      const [shown, ...others] = contradicted.answerFacts!.matchingStock
      assert.deepInclude(shown, { pk: made.pk, quantity: '17', location: '43' })
      assert.lengthOf(others, 0)
      await onceWaited(() =>
        expect(f.recover(runId, key, none)).rejects.toThrow('matching_stock_changed'),
      )

      await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [made.pk] })

      assert.deepInclude(await own(), { certainty: 'none', conflict: 'create_not_made' })
      assert.strictEqual((await f.snapshot(runId)).state, 'settled_incomplete')
      assert.strictEqual(await posts(), 1)
      const { rows } = await f.fixture.db.pool.query(
        `SELECT ruled_out_pks FROM executor_supported_recovery
         WHERE run_id=$1 AND kind='settle_not_made' ORDER BY cardinality(ruled_out_pks)`,
        [runId],
      )
      assert.deepEqual(rows, [{ ruled_out_pks: [] }, { ruled_out_pks: [made.pk] }])
      await f.reserve({ operations: [f.stock('b')] })
    })

    test('"nothing was made" settles once the Part is deleted, whose stock list InvenTree refuses', async (t) => {
      for (const fixture of [fourthEffectsFixture, fifthEffectsFixture]) {
        const { f, runId, key, own, posts } = await lostStock(t, { fixture })
        await f.fixture.fake.deletePart('144')

        await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [] })

        assert.deepInclude(await own(), { certainty: 'none', conflict: 'create_not_made' })
        assert.strictEqual((await f.snapshot(runId)).state, 'settled_incomplete')
        assert.strictEqual(await posts(), 1)
        await assertModelled(f, runId)
      }
    })

    test('an item sent with no location is found where its Part keeps its stock', async (t) => {
      for (const fixture of [fourthEffectsFixture, fifthEffectsFixture]) {
        const { f, runId, key, own, made } = await lostStock(t, { fixture, unplaced: true })
        assert.strictEqual(made.location, '55')

        await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [] })
        assert.deepEqual(
          (await own()).answerFacts!.matchingStock.map(({ pk, location }) => [pk, location]),
          [[made.pk, '55']],
        )
        await answerEffect(f, runId, key, { kind: 'name_record', remotePk: made.pk })

        assert.deepInclude(await own(), { certainty: 'confirmed', remotePks: [made.pk] })
      }
    })

    test('an item another lot’s create already made can’t be named as this one’s', async (t) => {
      const f = await fifthEffectsFixture()
      testCleanup(t).after(() => f.dispose())
      const line = { quantity: '17' }
      const { runId } = await f.reserve({ operations: [f.stock('a', line), f.stock('b', line)] })
      let creates = 0
      await f.apply(runId, {
        checkpoint: async (phase, request) => {
          if (phase === 'intent_committed' && request === 'create') {
            creates += 1
            // The second line's create, whose item goes before anyone looks for it.
            await f.fixture.fake.fault(creates === 1 ? 'none' : 'drop_response')
          }
        },
      })
      await f.fixture.fake.fault('none')
      const lines = (await f.states(runId)).filter((state) => state.kind === 'create_stock')
      const made = lines.find((state) => state.certainty === 'confirmed')!
      const lost = lines.find((state) => state.certainty === 'unknown')!
      const [theirs] = made.remotePks
      for (const item of await f.fixture.fake.items()) {
        if (item.pk !== theirs) {
          await f.fixture.fake.deleteItem(item.pk)
        }
      }

      await expect(
        f.recover(runId, lost.operationKey, { kind: 'name_record', remotePk: theirs! }),
      ).rejects.toThrow('record_already_attributed')
      await answerEffect(f, runId, lost.operationKey, { kind: 'settle_not_made', shownPks: [] })

      const after = (await f.states(runId)).find(
        (state) => state.operationKey === lost.operationKey,
      )
      assert.deepInclude(after, { certainty: 'none', conflict: 'create_not_made' })
    })

    test('each catalogue record it made is found by its ID, and its Part is then made on it', async (t) => {
      for (const [name, records, table] of [
        ['memory', SMALL.memory, 'fake_match_category'],
        ['resistance', SMALL.resistance, 'fake_template'],
        ['resistanceLink', SMALL.resistance, 'fake_match_category_parameter'],
        ['acme', SMALL.acme, 'fake_company'],
      ] as const) {
        const f = await catalogueRunFixture()
        testCleanup(t).after(() => f.dispose())
        const { fields, keys } = await draftedRun(f, records)
        const { runId } = await f.reserve(fields)
        await f.fixture.fake.fault(CREATE_FAULTS[name].lost)
        await f.apply(runId)
        await f.fixture.fake.fault('none')
        const own = async () =>
          (await f.states(runId)).find((state) => state.operationKey === keys[name])!
        assert.deepInclude(await own(), { certainty: 'unknown', remotePks: [] }, name)
        const made = await f.fixture.db.pool.query<{ pk: string }>(
          `SELECT max(pk)::text AS pk FROM ${table}`,
        )
        const pk = made.rows[0]!.pk

        await answerEffect(f, runId, keys[name], { kind: 'name_record', remotePk: pk })

        assert.deepInclude(await own(), { certainty: 'confirmed', remotePks: [pk] }, name)
        for (;;) {
          const next = (await f.states(runId)).find(resumable)
          if (!next) {
            break
          }
          const resume = await f.recover(runId, next.operationKey, 'resume_effect')
          await f.apply(runId, { recoveryIds: [resume] })
        }
        assert.strictEqual((await f.snapshot(runId)).state, 'settled_complete', name)
        assert.lengthOf(await f.requests('POST', CREATE_FAULTS[name].path), 1, name)
        await assertModelled(f, runId)
      }
    })

    test('a catalogue record never made rules out what needs it, and frees the batch', async (t) => {
      const f = await catalogueRunFixture()
      testCleanup(t).after(() => f.dispose())
      const { fields, keys } = await draftedRun(f, SMALL.memory)
      const { runId } = await f.reserve(fields)
      await f.fixture.fake.fault(CREATE_FAULTS.memory.lost)
      await f.apply(runId)
      await f.fixture.fake.fault('none')
      const received = (await f.requests()).length

      await answerEffect(f, runId, keys.memory, { kind: 'settle_not_made', shownPks: [] })

      assert.strictEqual((await f.requests()).length, received, 'nothing is read or sent')
      for (const state of await f.states(runId)) {
        assert.deepInclude(
          state,
          state.operationKey === keys.memory
            ? { certainty: 'none', conflict: 'create_not_made' }
            : { certainty: 'none', ruledOutBy: 'not_made' },
          state.kind,
        )
      }
      await f.reserve({ operations: [f.stock('b')] })
    })
  })
})
