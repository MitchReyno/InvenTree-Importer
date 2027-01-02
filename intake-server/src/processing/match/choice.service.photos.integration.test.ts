import type { MatchReader } from '#/inventory/match-reads.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import { clock } from '#/time/clock.ts'
import { transaction } from '#/db/database.ts'
import {
  validationFindings,
  validationSearch,
  validationStanding,
} from '#/processing/match/validation.service.ts'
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
    const inventree = await fakeReader(t, fixture, records)
    /** What InvenTree says of a Part since it was listed. */
    const since = new Map<string, 'gone' | 'inactive' | 'unread' | 'pictured'>()
    /** What the operator does while a search reads a Part, once. */
    const during = new Map<string, () => Promise<unknown>>()
    const reader: MatchReader = {
      ...inventree,
      part: async (pk) => {
        const read = await inventree.part(pk)
        const act = during.get(pk)
        during.delete(pk)
        await act?.()
        const now = since.get(pk)
        if (now === 'gone') {
          return { kind: 'not_found' }
        }
        if (now === 'unread') {
          return { kind: 'unavailable', reason: 'transport' }
        }
        if (!now || read.kind !== 'found') {
          return read
        }
        const changed = now === 'pictured' ? { has_image: true } : { active: false }
        return { ...read, value: { ...read.value, ...changed } }
      },
    }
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
      const lot = after.lots.find(
        (item) => item.id === (lotId === first.lot.id ? added.id : lotId),
      )!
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
      ...{ moveTo, category: refs.category, reader, since, during },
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

  /** A lot the operator named and put on Part 3104, whose photos Examine then reads as `read`. */
  async function chosenLot(
    t: TestHooks,
    read: { mpn: string } | { description: string },
    records: MatchFakeRecords = LEDS,
  ) {
    const lot = await examinedOwnLot(t, records)
    const { fixture, batchId, batch } = lot
    await edit(fixture, batchId, {
      kind: 'add_lot',
      label: 'Mine',
      note: '',
      part_subject_id: null,
    })
    await edit(fixture, batchId, { kind: 'add_part', label: 'My draft' })
    const shown = await snapshotOf(fixture, batchId)
    const mine = shown.lots.find(({ label }) => label === 'Mine')!
    const draft = shown.parts.find(({ label }) => label === 'My draft')!
    const named = { category: lot.category, parameters: [], manufacturer: null, supplier: null }
    const choice = { mode: 'create', spec: { name: 'Red LED', ...named, tags: [] } }
    await edit(fixture, batchId, { kind: 'part', id: draft.id, choice })
    await edit(fixture, batchId, { kind: 'lot', id: mine.id, part_subject_id: draft.id })
    await lot.settled()
    const { part } = await existingPart(fixture, batchId, '3104')
    await edit(fixture, batchId, { kind: 'lot', id: mine.id, part_subject_id: part.id })
    await lot.settled()
    const led = await lot.moveTo(mine.id)
    const names = 'mpn' in read ? { ...read, manufacturer: 'Lite-On' } : read
    await publishIdentity(batch, led, names as { mpn?: string })

    const now = async () => {
      const match = await matchOf(fixture, batchId)
      return { ...revisionOf(match, mine.id), question: openQuestion(match, mine.id) }
    }
    return {
      ...{ lot, mine, part, led, now },
      settled: async () => {
        await lot.settled()
        return now()
      },
      /** The options of its open question, without those every one has. */
      offered: async () => {
        const { answer: asks } = (await now()).question!.steps[0]!
        const labels = asks.kind === 'choice' ? asks.options.map(({ label }) => label) : []
        return labels.filter((label) => label.startsWith('Add stock') && !label.includes('fill'))
      },
      reply: async (option: string) => {
        const { question } = await now()
        const path = `/batches/${batchId}/match/questions/${question!.id}/answers`
        return fixture.http(path, answer(question!, option))
      },
      check: async () => {
        const body = { lot_ids: [mine.id] }
        const checked = await fixture.http(`/batches/${batchId}/match/checks`, body)
        assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
      },
      /** What pass 3 finds wrong with adding its stock. */
      findings: async () => {
        const { pool } = fixture.api
        const seen = await transaction(pool, (client) =>
          validationStanding(client, mine.id, { kind: 'existing', pk: '3104' }),
        )
        if ('refusal' in seen) {
          return [seen.refusal.code]
        }
        const deadline = clock.now() + 30_000
        const found = await validationSearch(
          pool,
          fixture.config,
          lot.reader,
          seen.standing,
          deadline,
        )
        return validationFindings(seen.standing, found).map(({ kind }) => kind)
      },
    }
  }

  for (const [name, read, kind, offers] of [
    ['only a description', { description: 'Red LED' }, 'target_lost', ['Add stock to Red LED']],
    ['an MPN InvenTree has not', { mpn: 'ZZ-999' }, 'target_lost', ['Add stock to Red LED']],
    [
      'another Part’s MPN',
      { mpn: 'LTST-C191KGKT' },
      'candidates',
      ['Add stock to Red LED', 'Add stock to Green LED'],
    ],
  ] as const) {
    test(`is offered the Part it is on when Examine reads ${name}, and keeps that answer`, async (t) => {
      const chosen = await chosenLot(t, read)
      const asked = await chosen.settled()
      assert.strictEqual(asked.question!.kind, kind)
      assert.include(asked.question!.reason, 'This lot is on Red LED in Capture')
      assert.deepEqual(await chosen.offered(), [...offers])

      const replied = await chosen.reply('add_stock_own')
      assert.strictEqual(replied.status, 200, JSON.stringify(replied.value))
      const decided = await chosen.settled()
      assert.deepEqual(decided.outcome!.basis, { kind: 'decision', decision: 'add_stock' })
      assert.deepEqual(decided.target, { part_pk: '3104', name: 'Red LED' })
      const images = { stage: 'images', mode: 'stock', part_image: true } as const
      assert.deepEqual(decided.outcome!.images, images)
      const { lots } = await snapshotOf(chosen.lot.fixture, chosen.lot.batchId)
      const on = lots.find(({ id }) => id === chosen.mine.id)!.part_subject_id
      assert.strictEqual(on, chosen.part.id, 'it stays on the Part the operator made')

      await chosen.check()
      const checked = await chosen.settled()
      assert.deepEqual(checked.outcome, decided.outcome)
      assert.isUndefined(checked.question)
      assert.isEmpty(await chosen.findings())
    })
  }

  test('is offered an existing Part it is put on once Examine has read only a description', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    const { fixture, batchId, batch } = chosen.lot
    const { part } = await existingPart(fixture, batchId, '3105')
    await edit(fixture, batchId, { kind: 'lot', id: chosen.mine.id, part_subject_id: part.id })
    await chosen.settled()
    // Its Part is among what Examine is asked to look at again.
    await publishIdentity(batch, chosen.led, { description: 'Red LED' } as { mpn?: string })
    await chosen.settled()
    assert.deepEqual(await chosen.offered(), ['Add stock to Green LED'])
  })

  test('isn’t offered its Part once that is gone', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    await chosen.settled()
    assert.strictEqual((await chosen.reply('add_stock_own')).status, 200)
    chosen.lot.since.set('3104', 'gone')
    assert.deepEqual(await chosen.findings(), ['target_not_found'])

    await chosen.check()
    const asked = await chosen.settled()
    assert.strictEqual(asked.question!.kind, 'target_lost')
    assert.include(asked.question!.reason, 'no longer in InvenTree')
    assert.isEmpty(await chosen.offered())
    assert.strictEqual((await chosen.reply('add_stock_own')).status, 422)
  })

  for (const [found, read, option, again] of [
    ['didn’t find', { description: 'Red LED' }, 'add_stock_own', 'add_stock_own'],
    ['found', { mpn: 'LTST-C191KRKT' }, 'add_stock_1', 'add_stock_inactive_1'],
  ] as const) {
    test(`is asked about once when the Part Match ${found} becomes inactive after the answer`, async (t) => {
      const chosen = await chosenLot(t, read)
      const first = await chosen.settled()
      assert.notInclude(JSON.stringify(first.question!), 'nactive')
      assert.strictEqual((await chosen.reply(option)).status, 200)
      await chosen.check()
      assert.isUndefined((await chosen.settled()).question)
      chosen.lot.since.set('3104', 'inactive')
      assert.deepEqual(await chosen.findings(), ['target_inactive'])

      await chosen.check()
      const asked = await chosen.settled()
      assert.include(asked.question!.reason.split('\n')[0], 'marks that Part as inactive')
      const replied = await chosen.reply(again)
      assert.strictEqual(replied.status, 200, JSON.stringify(replied.value))
      assert.isEmpty(await chosen.findings(), 'they knew when they answered')
      await chosen.check()
      assert.isUndefined((await chosen.settled()).question)

      // In use again, and then not: they have answered for that already.
      chosen.lot.since.clear()
      await chosen.check()
      assert.isUndefined((await chosen.settled()).question)
    })
  }

  test('is asked about once when its Part becomes inactive after its photos left with the answer', async (t) => {
    const chosen = await chosenLot(t, { mpn: 'LTST-C191KRKT' })
    await chosen.settled()
    assert.strictEqual((await chosen.reply('add_stock_1')).status, 200)
    await chosen.lot.photosLeave()
    assert.isUndefined((await chosen.settled()).question)
    assert.isEmpty(await chosen.findings())
    chosen.lot.since.set('3104', 'inactive')
    assert.deepEqual(await chosen.findings(), ['target_inactive'])

    await chosen.check()
    const asked = await chosen.settled()
    assert.include(asked.question!.reason.split('\n')[0], 'marks that Part as inactive')
    assert.strictEqual((await chosen.reply('add_stock_own')).status, 200)
    assert.isEmpty(await chosen.findings(), 'they knew when they answered')
    await chosen.check()
    assert.isUndefined((await chosen.settled()).question)
  })

  test('is told that a found Part is inactive before its stock goes there, and only then', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    lot.since.set('3104', 'inactive')
    await lot.settled()
    const { steps } = (await lot.open())!
    assert.include(JSON.stringify(steps), 'Inactive in InvenTree · No research')
    await lot.decide('add_stock_inactive_1')
    const { fixture, batchId, added } = lot
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [added.id] })
    assert.strictEqual((await lot.settled()).state, 'decided')
  })

  test('has Images start once its Part is read, when it was chosen with InvenTree away', async (t) => {
    const lot = await examinedOwnLot(t, LEDS)
    const { fixture, batchId, batch } = lot
    await edit(fixture, batchId, {
      kind: 'add_lot',
      label: 'Bare',
      note: '',
      part_subject_id: null,
    })
    const { part } = await existingPart(fixture, batchId, '3104')
    const bare = (await snapshotOf(fixture, batchId)).lots.find(({ label }) => label === 'Bare')!
    await edit(fixture, batchId, { kind: 'lot', id: bare.id, part_subject_id: part.id })
    await lot.settledWithoutInvenTree()
    const read = { description: 'Red LED' } as { mpn?: string }
    await publishIdentity(batch, await lot.moveTo(bare.id), read)
    await lot.settled()
    const now = revisionOf(await matchOf(fixture, batchId), bare.id)
    assert.strictEqual(now.identity.kind, 'examine')
    assert.strictEqual(now.state, 'decided')
    assert.deepEqual(now.outcome!.images, { stage: 'images', mode: 'stock', part_image: true })
  })

  test('has Images follow its Part’s picture, and still knows what it was asked', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    chosen.lot.since.set('3104', 'pictured')
    await chosen.settled()
    assert.strictEqual((await chosen.reply('add_stock_own')).status, 200)
    const images = async () => (await chosen.settled()).outcome!.images
    const stock = { stage: 'images', mode: 'stock' } as const
    assert.deepEqual(await images(), { ...stock, part_image: false })

    chosen.lot.since.clear()
    await chosen.check()
    assert.deepEqual(await images(), { ...stock, part_image: true })
    chosen.lot.since.set('3104', 'inactive')
    assert.deepEqual(await chosen.findings(), ['target_inactive'])
  })

  test('is offered its Part after leaving it and coming back while Match searched', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    await chosen.settled()
    const { fixture, batchId, during } = chosen.lot
    const other = await existingPart(fixture, batchId, '3105')
    const put = (part_subject_id: string) =>
      edit(fixture, batchId, { kind: 'lot', id: chosen.mine.id, part_subject_id })
    await chosen.check()
    await put(other.part.id)
    during.set('3105', () => put(chosen.part.id))
    const asked = await chosen.settled()
    assert.isEmpty([...during.keys()], 'the search read the other Part')
    assert.include(asked.question!.reason, 'This lot is on Red LED in Capture')
    assert.deepEqual(await chosen.offered(), ['Add stock to Red LED'])
    assert.strictEqual(asked.settled_generation, asked.generation, 'no search is left waiting')
  })

  test('takes an answer after its photos left too while Match searched', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    await chosen.settled()
    const { fixture, batchId, during, photosLeave } = chosen.lot
    const other = await existingPart(fixture, batchId, '3105')
    const put = (part_subject_id: string) =>
      edit(fixture, batchId, { kind: 'lot', id: chosen.mine.id, part_subject_id })
    await chosen.check()
    await put(other.part.id)
    during.set('3105', async () => {
      await put(chosen.part.id)
      await photosLeave()
    })
    await chosen.settled()
    assert.isEmpty([...during.keys()], 'the search read the other Part')
    const asked = await chosen.settled()
    assert.strictEqual(asked.identity.kind, 'operator', 'it has none of Examine’s identity now')
    assert.deepEqual(await chosen.offered(), ['Add stock to Red LED'])
    assert.strictEqual((await chosen.reply('add_stock_own')).status, 200)
  })

  test('is offered its inactive Part, and told, when two others are found before it', async (t) => {
    const same = (pk: number) => ({ pk: pk + 2000, part: pk, ...maker, mpn: 'LTST-C191KRKT' })
    const chosen = await chosenLot(
      t,
      { mpn: 'LTST-C191KRKT' },
      {
        parts: [...LEDS.parts, { pk: 3001, name: 'First LED' }, { pk: 3002, name: 'Second LED' }],
        manufacturerParts: [same(3001), same(3002), same(3104)],
      },
    )
    chosen.lot.since.set('3104', 'inactive')
    const asked = await chosen.settled()
    assert.include(asked.question!.reason.split('\n')[0], 'marks that Part as inactive')
    assert.deepEqual(await chosen.offered(), [
      ...['Add stock to Red LED', 'Add stock to First LED', 'Add stock to Second LED'],
    ])
  })

  test('is asked about again when it was left out and its photos then leave', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    await chosen.settled()
    assert.strictEqual((await chosen.reply('already_imported')).status, 200)
    await chosen.check()
    assert.isUndefined((await chosen.settled()).question)

    await chosen.lot.photosLeave()
    const asked = await chosen.settled()
    assert.strictEqual(asked.question!.kind, 'target_lost')
    assert.deepEqual(await chosen.offered(), ['Add stock to Red LED'])
    assert.strictEqual((await chosen.reply('already_imported')).status, 200)
    await chosen.check()
    assert.isUndefined((await chosen.settled()).question)
  })

  for (const [change, says] of [
    ['its photos leave', 'photos that answer was for have since moved away'],
    ['Examine reads another MPN', 'what identifies it has changed since'],
  ] as const) {
    test(`is asked about, and not worked on, when it was left out and then ${change}`, async (t) => {
      const lot = await examinedOwnLot(t)
      const { fixture, batchId, added } = lot
      const check = async () => {
        await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [added.id] })
        return lot.settled()
      }
      if (change === 'its photos leave') {
        await lot.settled()
        await lot.correct('LTST-C191KRKT')
        // The edit made its reading stale, so Examine gives it again.
        await lot.examined('LTST-C191KRKT')
      }
      await lot.settled()
      await lot.decideAgain()
      await lot.decide('already_imported')
      assert.strictEqual((await check()).state, 'decided')

      await (change === 'its photos leave' ? lot.photosLeave() : lot.examined('ZZ-998'))
      assert.strictEqual((await lot.settled()).state, 'question')
      const { id, reason } = (await lot.open())!
      assert.include(reason, says)
      assert.include(reason, 'Match found nothing in InvenTree for it')
      assert.strictEqual((await check()).state, 'question')
      assert.strictEqual((await lot.open())!.id, id, 'checking again leaves the question')

      await lot.decide('already_imported')
      assert.strictEqual((await check()).state, 'decided', 'the new answer holds')
    })
  }

  test('asks nothing of a lot whose Part couldn’t be read, until it is checked again', async (t) => {
    const chosen = await chosenLot(t, { description: 'Red LED' })
    chosen.lot.since.set('3104', 'unread')
    const away = await chosen.settled()
    assert.strictEqual(away.state, 'unavailable')
    assert.isUndefined(away.question)

    chosen.lot.since.clear()
    await chosen.check()
    await chosen.settled()
    assert.deepEqual(await chosen.offered(), ['Add stock to Red LED'])
  })

  for (const change of ['changed', 'cleared'] as const) {
    test(`refuses add stock to the Part it was on, once that is ${change} in Capture`, async (t) => {
      const chosen = await chosenLot(t, { description: 'Red LED' })
      await chosen.settled()
      const { fixture, batchId } = chosen.lot
      const other = change === 'changed' ? await existingPart(fixture, batchId, '3105') : undefined
      const part_subject_id = other?.part.id ?? null
      await edit(fixture, batchId, { kind: 'lot', id: chosen.mine.id, part_subject_id })

      const refused = await chosen.reply('add_stock_own')
      assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
      assert.isUndefined((await chosen.now()).target)
    })
  }
})
