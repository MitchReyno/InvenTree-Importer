import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { resumable } from '#/execution/effects/state-rules.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { importRounds, REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'

useSystemClock()

async function releasedCatalogue(t: TestContext) {
  const batch = await catalogueBatch(t)
  const { capture, edit, ids, issues } = batch
  const lot = capture.a.id
  const price = (value: typeof REFUSED_PRICE | typeof TAKEN_PRICE) => {
    const held = capture.batch.stock?.lots.find((item) => item.lot_id === lot)?.price
    return edit({
      kind: 'lot',
      id: lot,
      stock: { price: value, base: { price: held ?? { mode: 'inherit' } } },
    })
  }
  const renameDraft = (from: string, to: string) =>
    edit({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: ids.memory,
      update: { kind: 'category', set: { name: to }, base: { name: from } },
    })
  const renamePart = (name: string) => {
    const part = capture.batch.parts.find((item) => item.id === capture.partId)!
    assert(part.choice.mode === 'create')
    const spec = { ...part.choice.spec, name }
    return edit({ kind: 'part', id: part.id, choice: { mode: 'create', spec } })
  }
  const codes = async () => (await issues()).map(({ code }) => code)
  /** The PKs InvenTree has of the batch's new category or Part. */
  const made = async (record: 'category' | 'part') => {
    const [table, name] =
      record === 'part' ? ['fake_listed_part', 'NMC27C256'] : ['fake_match_category', 'Memory']
    const { rows } = await batch.fixture.db.pool.query<{ pk: string }>(
      `SELECT pk::text FROM ${table} WHERE name = $1`,
      [name],
    )
    return rows.map(({ pk }) => pk)
  }
  const rounds = importRounds(batch.fixture, batch)
  return { ...batch, ...rounds, price, renameDraft, renamePart, codes, made }
}

describe('preparing again a new Part or record a settled round never made', () => {
  test('what the refused round did make is reused, and only the rest is sent again', async (t) => {
    const { price, round, sent, prepared } = await releasedCatalogue(t)
    await price(REFUSED_PRICE)
    const first = await round()
    assert.strictEqual(first.result.state, 'settled_incomplete')

    await price(TAKEN_PRICE)
    const kinds = (await prepared()).supported_effects!.map(({ kind }) => kind)
    assert.notInclude(kinds, 'create_part')
    assert.notInclude(kinds, 'create_category')
    assert.strictEqual((await round()).result.state, 'settled_complete')
    assert.lengthOf(await sent('/api/part/'), 1)
    assert.lengthOf(await sent('/api/part/category/'), 1)
    assert.lengthOf(await sent('/api/stock/'), 2)
  })

  test('a record said not made keeps its name, and the same one is never made twice', async (t) => {
    const batch = await releasedCatalogue(t)
    const { fake, saidNotMade, renameDraft, codes, round, sent, apply, recover } = batch
    // The answer is wrong: InvenTree made it, and only its reply was lost.
    const { runId, states } = await saidNotMade('category_create_lost')
    assert.strictEqual(
      states.find(({ kind }) => kind === 'create_category')!.conflict,
      'create_not_made',
    )

    // The round can still make the records it never sent, so they are its own until it does.
    const waiting = await batch.issues()
    assert.deepEqual([...new Set(waiting.map(({ code }) => code))], ['prior_record_unconfirmed'])
    const unsent = states.filter(resumable).map(({ operationKey }) => operationKey)
    assert.lengthOf(unsent, 2)
    for (const key of unsent) {
      await apply(runId, { recoveryIds: [await recover(runId, key, 'resume_effect')] })
    }

    await renameDraft('Memory', 'Memories')
    const [changed] = await batch.issues()
    assert.strictEqual(changed!.code, 'claim_name_changed')
    assert.include(changed!.message, '“Memories” was renamed')
    await renameDraft('Memories', 'Memory')
    assert.deepEqual(await codes(), ['catalogue_record_exists'])

    const [made] = await batch.made('category')
    await fake.deleteCatalogue('category', made!)
    assert.strictEqual((await round()).result.state, 'settled_complete')
    assert.lengthOf(await sent('/api/part/category/'), 2)
    assert.lengthOf(await batch.made('category'), 1)
  })

  test('a Part said not made in one round is refused in the next, and still keeps its name', async (t) => {
    const batch = await releasedCatalogue(t)
    const { fake, capture, saidNotMade, renamePart, round } = batch
    await saidNotMade('part_drop_response')
    const [landed] = await batch.made('part')

    const second = await round()
    const refused = second.states.find(({ kind }) => kind === 'create_part')!
    assert.isTrue(refused.rejected)
    assert.lengthOf(await batch.made('part'), 1)

    // The first round's answer still holds it to the name that round sent.
    await renamePart('NMC27C256B')
    const { revision } = capture.batch
    const scope = { expected_batch_revision: revision, selected_lot_ids: [capture.a.id] }
    await batch.review()
    const renamed = await batch.fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
    assert.deepInclude(renamed.value, { code: 'claim_name_changed' })
    await renamePart('NMC27C256')
    await fake.deletePart(landed!)
    const third = await round()
    assert.strictEqual(third.result.state, 'settled_complete', JSON.stringify(third.result))
    assert.lengthOf(await batch.made('part'), 1)
  })
})
