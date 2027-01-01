import { assert, describe, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerUnknowns } from '#test/support/create-answers.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { readRun, startRun } from '#test/support/manual-dispatch.ts'
import { applyDispatched, sendFiles } from '#test/support/record-files-pass.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { releasedCatalogue } from '#test/support/released-catalogue.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import type { ManualFixture } from '#test/support/manual.ts'

useSystemClock()

interface Document {
  record: { model: string }
  import: { run_id: string }
  changes: { step: string; kind: string; outcome: string; values: Record<string, unknown> }[]
  values: { step: string; field: string; given_by: string }[]
  created_with: { kind: string }[]
}

type Batch = Awaited<ReturnType<typeof releasedBatch | typeof releasedCatalogue>>

function filesOf(batch: Batch) {
  const { fixture }: { fixture: ManualFixture } = batch

  /** Prepares, approves and applies a round as the runner does, but for its files. */
  const round = async (lots?: string[]) => {
    const runId = await batch.approved(await batch.prepared(lots))
    await applyDispatched(fixture, await startRun(fixture, runId))
    return runId
  }
  const sendAll = async () => {
    for (let left = 5; left > 0 && (await sendFiles(fixture)); left -= 1) {
      // One pass takes one round.
    }
  }
  const read = async (runId: string) => (await readRun(fixture, runId)).record_files!
  /** Each file InvenTree has, by the record it is on, in the order they were sent. */
  const documents = async () => {
    const { rows } = await fixture.db.pool.query<{ file_bytes: Buffer }>(
      `SELECT f.file_bytes FROM executor_record_file f
       JOIN executor_record_file_intent i ON i.file_id = f.id
       JOIN executor_record_file_check c ON c.intent_id = i.id AND c.outcome = 'attached'
       ORDER BY f.created_at, f.record_model, f.record_pk`,
    )
    return rows.map((row) => JSON.parse(row.file_bytes.toString('utf8')) as Document)
  }
  return { round, sendAll, read, documents }
}

const DONE = { state: 'ended', ended: 'done', unattached: [], can_attach: false, can_stop: false }

/** What each file says of its record: the run that wrote to it, and how each of its steps ended. */
const told = (documents: readonly Document[]) =>
  documents.map(({ record, import: { run_id }, changes }) => [
    run_id,
    record.model,
    ...changes.map(({ kind, outcome }) => `${kind} ${outcome}`),
  ])

describe('the files of rounds that prepare a lot again', () => {
  async function changedPart(t: TestContext) {
    const batch = await releasedBatch(t)
    await batch.accepted(batch.valueChange(PART_144.tolerance, '1%'))
    return { batch, ...filesOf(batch) }
  }

  for (const [when, between] of [
    ['before the next round', true],
    ['only after the next round', false],
  ] as const) {
    test(`each round’s own records get its file, when the first is sent ${when}`, async (t) => {
      const { batch, round, sendAll, read, documents } = await changedPart(t)
      await batch.price(REFUSED_PRICE)
      const first = await round()
      if (between) {
        await sendAll()
      }
      await batch.price(TAKEN_PRICE)
      const second = await round()
      await sendAll()

      assert.sameDeepMembers(told(await documents()), [
        [first, 'part', 'parameter_change written'],
        [
          second,
          'stockitem',
          'link_stock_barcode written',
          'stock_attachment written',
          'create_stock written',
        ],
      ])
      assert.deepEqual(await read(first), { ...DONE, total: 1, attached: 1 } as never)
      assert.deepEqual(await read(second), { ...DONE, total: 1, attached: 1 } as never)
      const [stock] = (await batch.states(first)).filter(({ kind }) => kind === 'create_stock')
      assert.isTrue(stock!.rejected)
    })
  }

  test('a refused lot’s notes are told by the round that adds them, and by no other', async (t) => {
    const { batch, round, sendAll, documents } = await changedPart(t)
    const { accepted, a } = batch
    const notes = { mode: 'set', value: 'Bent lead' }
    await accepted({ kind: 'lot', id: a, stock: { notes, base: { notes: { mode: 'inherit' } } } })
    await batch.price(REFUSED_PRICE)
    const first = await round()
    await sendAll()
    await batch.price(TAKEN_PRICE)
    const second = await round()
    await sendAll()

    const files = await documents()
    assert.sameDeepMembers(told(files), [
      [first, 'part', 'parameter_change written'],
      [
        second,
        'stockitem',
        'link_stock_barcode written',
        'stock_note written',
        'stock_attachment written',
        'create_stock written',
      ],
    ])
    const { changes, values } = files.find(({ record }) => record.model === 'stockitem')!
    const note = changes.find(({ kind }) => kind === 'stock_note')!
    assert.deepEqual(note.values, { title: 'Import notes', text: 'Bent lead' })
    assert.deepEqual(
      values.filter(({ step }) => step === note.step),
      [
        { step: note.step, field: 'title', given_by: 'app' },
        { step: note.step, field: 'text', given_by: 'operator' },
      ],
    )
    const [stock] = (await batch.states(first)).filter(({ kind }) => kind === 'create_stock')
    assert.isTrue(stock!.rejected)
  })

  test('a refused note is told by its round, whose lot no later round prepares', async (t) => {
    const batch = await releasedBatch(t)
    const { round, sendAll, documents } = filesOf(batch)
    const { accepted, a, fixture } = batch
    const notes = { mode: 'set', value: 'Bent lead' }
    await accepted({ kind: 'lot', id: a, stock: { notes, base: { notes: { mode: 'inherit' } } } })
    await fixture.fake.fault('reject_stock_note')
    const only = await round()
    await fixture.fake.fault('')
    await sendAll()

    assert.strictEqual((await batch.review()).status, 409)
    const [[run, model, ...steps], ...others] = told(await documents())
    assert.deepEqual([run, model, others], [only, 'stockitem', []])
    assert.include(steps, 'stock_note refused')
    assert.include(steps, 'stock_attachment written')
  })

  test('a round that made nothing ends with no files', async (t) => {
    const batch = await releasedBatch(t)
    const { round, sendAll, read, documents } = filesOf(batch)
    await batch.price(REFUSED_PRICE)
    const first = await round()
    await sendAll()
    assert.deepEqual(await read(first), { ...DONE, total: 0, attached: 0 } as never)

    await batch.price(TAKEN_PRICE)
    const second = await round()
    await sendAll()

    assert.deepEqual(
      told(await documents()).map(([run]) => run),
      [second],
    )
    assert.deepEqual(await read(first), { ...DONE, total: 0, attached: 0 } as never)
  })

  test('an item that may be an earlier round’s gets no file from either', async (t) => {
    const { batch, round, sendAll, read, documents } = await changedPart(t)
    const { fake } = batch.fixture
    await fake.fault('drop_response')
    const first = await round()
    assert.deepInclude(await read(first), { state: 'waiting', total: 0 })
    await fake.fault('none')
    const lost = (await fake.items()).at(-1)!
    await fake.deleteItem(lost.pk)
    await answerUnknowns(batch, first)
    await sendAll()
    const before = told(await documents())
    assert.deepEqual(before, [[first, 'part', 'parameter_change written']])
    await fake.addItem({ part: '144', location: lost.location, quantity: lost.quantity })

    const second = await round()
    await sendAll()

    const [stock] = (await batch.states(second)).filter(({ kind }) => kind === 'create_stock')
    assert.strictEqual(stock!.conflict, 'earlier_stock_found')
    assert.deepEqual(told(await documents()), before)
    assert.deepEqual(await read(second), { ...DONE, total: 0, attached: 0 } as never)
  })

  test('a Part an earlier round made is told of by that round alone', async (t) => {
    const batch = await releasedCatalogue(t)
    const { round, sendAll, documents } = filesOf(batch)
    const lots = [batch.capture.a.id]
    await batch.price(REFUSED_PRICE)
    const first = await round(lots)
    await sendAll()
    await batch.price(TAKEN_PRICE)
    const second = await round(lots)
    await sendAll()

    const files = (await documents()).map(({ record, import: { run_id } }) => [
      run_id,
      record.model,
    ])
    assert.sameDeepMembers(files, [
      [first, 'company'],
      [first, 'manufacturerpart'],
      [first, 'part'],
      [second, 'stockitem'],
    ])
  })

  test('a category whose own round made no Part in it is named by the Part made later', async (t) => {
    const batch = await releasedCatalogue(t)
    const { round, sendAll, documents } = filesOf(batch)
    const lots = [batch.capture.a.id]
    await batch.fixture.fake.fault('part_drop_response')
    const first = await round(lots)
    await batch.fixture.fake.fault('none')
    const [landed] = await batch.made('part')
    await batch.fixture.fake.deletePart(landed!)
    await answerUnknowns(batch, first)
    await sendAll()
    const [category] = await batch.made('category')
    const second = await round(lots)
    await sendAll()

    const part = (await documents()).find(({ record }) => record.model === 'part')!
    assert.strictEqual(part.import.run_id, second)
    const made = part.created_with.find(({ kind }) => kind === 'create_category')
    assert.deepEqual(made as object, {
      kind: 'create_category',
      name: 'Memory',
      pk: category,
      run_id: first,
    })
  })
})
