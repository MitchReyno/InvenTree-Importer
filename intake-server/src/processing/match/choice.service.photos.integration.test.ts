import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'

import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { ledLot, type Led } from '#test/support/lead-facts.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { revisionOf } from '#test/support/records-proposed.ts'
import { snapshotOf, matchOf, edit, openQuestion } from '#test/support/batch-routes.ts'
import { fakeReader } from '#test/support/identify-lots.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { answer, existingPart } from '#test/support/match-lots.ts'

useSystemClock()

describe('a lot the operator added that Examine identified and its photos then left', () => {
  /** That lot, with InvenTree holding the Part Examine's reading names as `records`. */
  async function examinedOwnLot(t: TestHooks, records?: MatchFakeRecords) {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const first = await ledLot(batch)
    const reader = await fakeReader(t, fixture, records)
    const observation = first.reading.evidence_observation_id
    await edit(fixture, batchId, {
      kind: 'add_lot',
      label: 'Red LEDs',
      note: '',
      part_subject_id: null,
    })
    const added = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.label === 'Red LEDs')!
    /** Moves the observation to a lot, and gives what an identity of the operator's lot rests on. */
    const moveTo = async (lotId: string) => {
      await edit(fixture, batchId, {
        kind: 'observation_move',
        observation_id: observation,
        lot_id: lotId,
      })
      const after = await snapshotOf(fixture, batchId)
      const lot = after.lots.find((item) => item.id === added.id)!
      const moved = after.evidence_observations.find((item) => item.id === observation)!
      return {
        ...first,
        lot,
        sources: [
          first.note,
          { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
          { ...first.reading, revision: moved.revision },
        ],
      } as Led
    }
    const examined = async (mpn: string) =>
      publishIdentity(batch, await moveTo(added.id), { mpn, manufacturer: 'Lite-On' })
    const now = async () => revisionOf(await matchOf(fixture, batchId), added.id)
    const settled = async () => {
      await requestDriftedSearches(fixture.api.pool, fixture.config)
      await settleMatch(fixture, reader)
      return now()
    }
    const open = async () => openQuestion(await matchOf(fixture, batchId), added.id)
    const refs = await catalogue(batch)
    /** Answers the open question, or holds the lot with "Something else". */
    const answered = async (option: string) => {
      const question = (await open())!
      const path = `/batches/${batchId}/match/questions/${question.id}/answers`
      const body = answer(question, option)
      const hold = { step_id: 'decision', value: { kind: 'choice', other: 'Ask the supplier.' } }
      return fixture.http(path, option === 'hold' ? { ...body, steps: [hold] } : body)
    }
    const ask = () => fixture.http(`/batches/${batchId}/match/lots/${added.id}/question`, {})
    await examined('LTST-C191KRKT')
    return {
      ...{ batch, fixture, batchId, added, examined, now, settled, open, answered, ask },
      photosLeave: () => moveTo(first.lot.id),
      photosReturn: () => moveTo(added.id),
      ...{ moveTo, category: refs.category },
      settledWithoutInvenTree: async () => {
        await requestDriftedSearches(fixture.api.pool, fixture.config)
        await settleMatch(fixture, undefined)
        return now()
      },
      decide: async (option: string) => {
        const { status, value } = await answered(option)
        assert.strictEqual(status, 200, JSON.stringify(value))
      },
      decideAgain: async () => {
        const { status, value } = await ask()
        assert.strictEqual(status, 200, JSON.stringify(value))
      },
      /** Moves the lot to another new Part, with this MPN. */
      correct: async (mpn: string) => {
        const label = `${mpn} ${randomUUID()}`
        await edit(fixture, batchId, { kind: 'add_part', label })
        const { parts } = await snapshotOf(fixture, batchId)
        const { id } = parts.find((part) => part.label === label)!
        const manufacturer = { company: refs.company, mpn }
        const spec = {
          ...{ name: mpn, category: refs.category, parameters: [] },
          ...{ manufacturer, supplier: null, tags: [] },
        }
        await edit(fixture, batchId, { kind: 'part', id, choice: { mode: 'create', spec } })
        await edit(fixture, batchId, { kind: 'lot', id: added.id, part_subject_id: id })
      },
      /** The MPNs its latest search used. */
      mpns: async () => (await now()).keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : [])),
    }
  }

  const maker = { manufacturer: 61, manufacturer_name: 'Lite-On' }
  const LEDS = {
    parts: [
      { pk: 3104, name: 'Red LED' },
      { pk: 3105, name: 'Green LED' },
    ],
    manufacturerParts: [
      { pk: 5104, part: 3104, ...maker, mpn: 'LTST-C191KRKT' },
      { pk: 5105, part: 3105, ...maker, mpn: 'LTST-C191KGKT' },
    ],
  }

  test('keeps add stock on its Part, and none of Examine’s keys', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.decide('add_stock_1')
    await lot.photosLeave()
    const alone = await lot.settled()
    assert.strictEqual(alone.identity.kind, 'operator')
    assert.deepEqual(alone.keys, [])
    assert.deepEqual(alone.outcome!.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(alone.outcome!.images.mode, 'stock')
    assert.isUndefined(await lot.open())

    const { fixture, batchId, added } = lot
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [added.id] })
    assert.strictEqual(check.status, 202, JSON.stringify(check.value))
    assert.deepEqual((await lot.settled()).outcome, alone.outcome)

    // Its photos come back, and Examine now reads another MPN.
    await lot.examined('LTST-C191KGKT')
    const again = await lot.settled()
    assert.strictEqual(again.identity.kind, 'examine')
    assert.include(JSON.stringify(again.keys), 'LTST-C191KGKT')
    assert.notInclude(JSON.stringify(again.keys), 'LTST-C191KRKT')
  })

  for (const swept of [true, false]) {
    test(`is asked again about a fill, which can’t be prepared, until its Part is chosen again ${swept ? 'after' : 'before'} the sweep`, async (t) => {
      const lot = await examinedOwnLot(t, LEDS)
      await lot.settled()
      await lot.decide('fill_gaps_1')
      await lot.photosLeave()
      const asked = await lot.settled()
      assert.strictEqual(asked.state, 'question')
      assert.deepEqual(asked.keys, [])
      const question = (await lot.open())!
      assert.strictEqual(question.kind, 'target_lost')
      assert.include(question.reason, 'no identifiers to search')

      const { fixture, batchId, added } = lot
      const { lots } = await snapshotOf(fixture, batchId)
      const on = lots.find(({ id }) => id === added.id)!.part_subject_id
      await edit(fixture, batchId, { kind: 'lot', id: added.id, part_subject_id: null })
      if (swept) {
        assert.strictEqual((await lot.settled()).state, 'question')
      }
      await edit(fixture, batchId, { kind: 'lot', id: added.id, part_subject_id: on })
      const chosen = await lot.settled()
      assert.deepEqual(chosen.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
      assert.isUndefined(await lot.open())
    })
  }

  test('stays asked about when another lot is added', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.decide('fill_gaps_1')
    await lot.photosLeave()
    await lot.settled()
    const question = await lot.open()
    const other = { kind: 'add_lot', label: 'Resistors', note: '', part_subject_id: null } as const
    await edit(lot.fixture, lot.batchId, other)
    assert.strictEqual((await lot.settled()).state, 'question')
    assert.deepEqual(await lot.open(), question)
  })

  test('has its chosen Part read once its photos come back, when InvenTree was away', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.decide('add_stock_1')
    await lot.photosLeave()
    assert.strictEqual((await lot.settledWithoutInvenTree()).state, 'unavailable')
    await lot.photosReturn()
    const back = await lot.settled()
    assert.deepEqual(back.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(back.outcome?.images.mode, 'stock')
  })

  test('keeps the operator’s choice when a lot they only named first gets photos', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    const { fixture, batchId } = lot
    const named = { kind: 'add_lot', label: 'Named', note: '', part_subject_id: null } as const
    await edit(fixture, batchId, named)
    await edit(fixture, batchId, { kind: 'add_part', label: 'Only a name' })
    const shown = await snapshotOf(fixture, batchId)
    const { id } = shown.lots.find(({ label }) => label === 'Named')!
    const draft = shown.parts.find(({ label }) => label === 'Only a name')!
    const spec = {
      ...{ name: 'Red LED', category: lot.category, parameters: [] },
      ...{ manufacturer: null, supplier: null, tags: [] },
    }
    await edit(fixture, batchId, { kind: 'part', id: draft.id, choice: { mode: 'create', spec } })
    await edit(fixture, batchId, { kind: 'lot', id, part_subject_id: draft.id })
    await lot.settled()
    const { part } = await existingPart(fixture, batchId, '3104')
    await edit(fixture, batchId, { kind: 'lot', id, part_subject_id: part.id })
    await lot.settled()
    const before = revisionOf(await matchOf(fixture, batchId), id)
    assert.deepEqual(before.outcome?.basis, { kind: 'decision', decision: 'add_stock' })

    await lot.moveTo(id)
    await lot.settled()
    const after = revisionOf(await matchOf(fixture, batchId), id)
    assert.deepEqual(after.identity, before.identity)
    assert.deepEqual(after.outcome?.basis, before.outcome?.basis)
    assert.isUndefined(openQuestion(await matchOf(fixture, batchId), id))
  })

  test('takes New Part as the answer about a fill', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.decide('fill_gaps_1')
    await lot.photosLeave()
    await lot.settled()
    await lot.decide('new_part')
    const decided = await lot.settled()
    assert.deepEqual(decided.outcome?.basis, { kind: 'decision', decision: 'new_part' })
    assert.deepEqual(decided.keys, [])
  })

  test('is asked about when the operator had left it out', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.decide('add_stock_1')
    await lot.decideAgain()
    await lot.decide('already_imported')
    await lot.photosLeave()
    assert.strictEqual((await lot.settled()).state, 'question')
    assert.isDefined(await lot.open())
  })

  test('is asked about when the operator held it, without ever deciding, and reopened it', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    const { fixture, batchId, added } = lot
    const { part } = await existingPart(fixture, batchId, '3104')
    await edit(fixture, batchId, { kind: 'lot', id: added.id, part_subject_id: part.id })
    await lot.examined('LTST-C191KRKT')
    await lot.settled()
    await lot.decide('hold')
    await lot.decideAgain()
    await lot.photosLeave()
    const now = await lot.settled()
    assert.strictEqual(now.state, 'question')
    assert.notExists(now.outcome)
  })

  for (const [when, hold] of [
    ['was deciding again', false],
    ['held it after Decide again', true],
  ] as const) {
    test(`is asked about when the operator ${when}`, async (t) => {
      const lot = await examinedOwnLot(t, LEDS)
      await lot.settled()
      await lot.decide('fill_gaps_1')
      await lot.decideAgain()
      if (hold) {
        await lot.decide('hold')
        assert.strictEqual((await lot.now()).state, 'held')
      }
      await lot.photosLeave()
      assert.strictEqual((await lot.settled()).state, 'question')
      assert.notExists((await lot.now()).outcome)
    })
  }

  test('is asked about when Examine read something else before they left', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.decide('fill_gaps_1')
    // Its search is still pending when the photos leave.
    await lot.examined('LTST-C190KRKT')
    await lot.photosLeave()
    assert.strictEqual((await lot.settled()).state, 'question')
  })

  test('keeps the operator’s correction and decision while its photos leave and come back', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.correct('LTST-C191KGKT')
    await lot.settled()
    await lot.decide('add_stock_1')
    const stands = async () => {
      const now = await lot.settled()
      assert.strictEqual(now.identity.kind, 'operator')
      assert.deepEqual(await lot.mpns(), ['LTST-C191KGKT'])
      assert.deepEqual(now.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    }
    await lot.photosLeave()
    await stands()
    await lot.examined('LTST-C190KRKT')
    await stands()
  })

  test('keeps the operator’s correction when decided again as New Part without its photos', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    await lot.settled()
    await lot.correct('LTST-C191KGKT')
    await lot.settled()
    await lot.decide('add_stock_1')
    await lot.photosLeave()
    await lot.settled()
    await lot.decideAgain()
    await lot.decide('new_part')
    await edit(lot.fixture, lot.batchId, { kind: 'add_part', label: 'Unrelated' })
    const now = await lot.settled()
    assert.deepEqual(await lot.mpns(), ['LTST-C191KGKT'])
    assert.deepEqual(now.outcome?.basis, { kind: 'decision', decision: 'new_part' })
  })
})
