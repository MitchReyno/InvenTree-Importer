import { useSystemClock } from '#test/support/clocks.ts'
import { clock } from '#/time/clock.ts'
import { assert, test, describe } from 'vitest'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { matchSearch } from './search.service.ts'
import {
  validationFindings,
  validationSearch,
  type ValidationStanding,
} from './validation.service.ts'
import {
  RES_0144,
  matchFixture,
  draftLots,
  requestFor,
} from '#test/support/match-validation-lots.ts'
import { MPN, MAKER } from '#test/support/known-parts.ts'
import { processing } from '#test/support/stage-preparation.ts'

useSystemClock()

describe('what pass 3 reads and compares', () => {
  const NSN = '5961-01-123-4567'

  test('stock found only by its canonical nsn: tag resolves its Part in pass 3', async (t) => {
    const fixture = await matchFixture(t, {
      parts: [{ pk: 300, name: 'Diode, military' }],
      stock: [{ pk: 9300, part: 300, quantity: '40', tags: [`nsn:${NSN}`] }],
    })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const found = await validationSearch(
      fixture.api.pool,
      processing(fixture),
      fixture.matchReader,
      {
        lotId: capture.a.id,
        targetPartPk: null,
        request: requestFor(capture.batch.id, capture.a.id, [{ kind: 'nsn', nsn: NSN }]),
      },
      clock.now() + 30_000,
    )
    assert.notStrictEqual(found.candidates, 'unavailable')
    const parts = (found.candidates as Exclude<typeof found.candidates, string>).filter(
      (candidate) => candidate.kind === 'part',
    )
    assert.deepEqual(
      parts.map((candidate) => [candidate.part.pk, candidate.matched_by[0].reason]),
      [['300', 'nsn_stock_tag']],
    )
    const clear: Pick<ValidationStanding, 'outcome' | 'targetPartPk' | 'covered' | 'madePartPk'> = {
      outcome: {
        schema_version: 'bench-intake-match-outcome/1',
        lot_id: capture.a.id,
        revision: '1',
        basis: { kind: 'clear' },
        research: { stage: 'research', mode: 'full' },
        images: { stage: 'images', mode: 'full' },
      },
      targetPartPk: null,
      covered: new Map(),
      madePartPk: null,
    }
    assert.deepEqual(validationFindings(clear, found), [
      { kind: 'part_not_covered', part_pk: '300', name: 'Diode, military' },
    ])
  })

  test('stock a decision covered passes unchanged, while stock appearing or changing after it blocks', async (t) => {
    const fixture = await matchFixture(t, {
      ...RES_0144,
      stock: [{ pk: 900, part: 144, batch: 'B1', quantity: '5' }],
    })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const keys = [
      { kind: 'mpn', mpn: MPN, manufacturer: 'Company 61', manufacturer_pk: MAKER },
      { kind: 'batch_code', batch_code: 'B1' },
    ]
    const standing = {
      lotId: capture.a.id,
      targetPartPk: '144',
      request: requestFor(capture.batch.id, capture.a.id, keys),
    }
    const decided: Pick<ValidationStanding, 'outcome' | 'targetPartPk' | 'covered' | 'madePartPk'> =
      {
        outcome: {
          schema_version: 'bench-intake-match-outcome/1',
          lot_id: capture.a.id,
          revision: '2',
          basis: { kind: 'decision', decision: 'add_stock' },
          research: { stage: 'research', mode: 'skipped' },
          images: { stage: 'images', mode: 'stock', part_image: false },
        },
        targetPartPk: '144',
        covered: new Map([['144', { stock: new Map([['900', '5']]) }]]),
        madePartPk: null,
      }
    const search = () =>
      validationSearch(
        fixture.api.pool,
        processing(fixture),
        fixture.matchReader,
        standing,
        clock.now() + 30_000,
      )
    assert.deepEqual(validationFindings(decided, await search()), [])
    // More stock with the batch code, and the covered item's quantity changing, both block.
    await fixture.fake.seedMatch({ stock: [{ pk: 901, part: 144, batch: 'B1', quantity: '2' }] })
    await fixture.db.pool.query("UPDATE fake_match_stock SET quantity='3' WHERE pk=900")
    assert.deepEqual(validationFindings(decided, await search()), [
      { kind: 'stock_not_covered', part_pk: '144', stock_pk: '900' },
      { kind: 'stock_not_covered', part_pk: '144', stock_pk: '901' },
    ])
    // The target no longer found under the lot's identifiers is the identity no longer fitting.
    await fixture.db.pool.query('DELETE FROM fake_match_manufacturer_part')
    assert.deepEqual(validationFindings(decided, await search()), [
      { kind: 'target_not_found', part_pk: '144' },
    ])
  })

  /** A decided add-stock standing for `target`, covering the Parts and stock given. */
  function decidedFor(
    lotId: string,
    target: string,
    covered: [string, [string, string][]][],
  ): Pick<ValidationStanding, 'outcome' | 'targetPartPk' | 'covered' | 'madePartPk'> {
    return {
      outcome: {
        schema_version: 'bench-intake-match-outcome/1',
        lot_id: lotId,
        revision: '2',
        basis: { kind: 'decision', decision: 'add_stock' },
        research: { stage: 'research', mode: 'skipped' },
        images: { stage: 'images', mode: 'stock', part_image: false },
      },
      targetPartPk: target,
      covered: new Map(covered.map(([pk, stock]) => [pk, { stock: new Map(stock) }])),
      madePartPk: null,
    }
  }

  test('pass 3 compares every Part its search finds, not only the five a question shows', async (t) => {
    // Six Parts under the lot's MPN and maker; the decision covered the first five.
    const parts = [401, 402, 403, 404, 405, 406].map((pk) => ({ pk, name: `Resistor ${pk}` }))
    const fixture = await matchFixture(t, {
      parts,
      manufacturerParts: parts.map((part) => ({
        pk: part.pk + 200,
        part: part.pk,
        mpn: MPN,
        manufacturer: 61,
        manufacturer_name: 'Company 61',
      })),
    })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const keys = [{ kind: 'mpn', mpn: MPN, manufacturer: 'Company 61', manufacturer_pk: MAKER }]
    const found = await validationSearch(
      fixture.api.pool,
      processing(fixture),
      fixture.matchReader,
      {
        lotId: capture.a.id,
        targetPartPk: null,
        request: requestFor(capture.batch.id, capture.a.id, keys),
      },
      clock.now() + 30_000,
    )
    // The question still shows five.
    const question = await matchSearch(
      fixture.api.pool,
      processing(fixture),
      fixture.matchReader,
    )(requestFor(capture.batch.id, capture.a.id, keys))
    assert.strictEqual(question.candidates.length, 5)
    const covered = parts
      .slice(0, 5)
      .map((part): [string, [string, string][]] => [`${part.pk}`, []])
    assert.deepEqual(validationFindings(decidedFor(capture.a.id, '401', covered), found), [
      { kind: 'part_not_covered', part_pk: '406', name: 'Resistor 406' },
    ])
  })

  test('pass 3 compares all of a covered Part’s stock with the batch code, past the question’s five', async (t) => {
    const stock = [900, 901, 902, 903, 904, 905].map((pk) => ({
      pk,
      part: 144,
      batch: 'B1',
      quantity: '5',
    }))
    const fixture = await matchFixture(t, { ...RES_0144, stock })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const keys = [
      { kind: 'mpn', mpn: MPN, manufacturer: 'Company 61', manufacturer_pk: MAKER },
      { kind: 'batch_code', batch_code: 'B1' },
    ]
    const found = await validationSearch(
      fixture.api.pool,
      processing(fixture),
      fixture.matchReader,
      {
        lotId: capture.a.id,
        targetPartPk: null,
        request: requestFor(capture.batch.id, capture.a.id, keys),
      },
      clock.now() + 30_000,
    )
    const question = await matchSearch(
      fixture.api.pool,
      processing(fixture),
      fixture.matchReader,
    )(requestFor(capture.batch.id, capture.a.id, keys))
    const shownStock = question.candidates.flatMap((item) =>
      item.kind === 'part' ? item.stock : [],
    )
    assert.strictEqual(shownStock.length, 5)
    // The decision covered the five stock items its question showed; the sixth is new.
    const shown = stock.slice(0, 5).map((item): [string, string] => [`${item.pk}`, '5'])
    assert.deepEqual(validationFindings(decidedFor(capture.a.id, '144', [['144', shown]]), found), [
      { kind: 'stock_not_covered', part_pk: '144', stock_pk: '905' },
    ])
  })

  test('Match counts as a datasheet only an attachment whose comment starts “Datasheet”, as the executor does', async (t) => {
    const fixture = await matchFixture(t, {
      ...RES_0144,
      attachments: [
        {
          pk: 801,
          model_type: 'part',
          model_id: 144,
          comment: 'Not a datasheet — inspection notes',
        },
        {
          pk: 802,
          model_type: 'part',
          model_id: 144,
          attachment: '/media/attachments/part/144/datasheet-scan.pdf',
          comment: 'Inspection photo',
        },
      ],
    })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const keys = [{ kind: 'mpn', mpn: MPN, manufacturer: 'Company 61', manufacturer_pk: MAKER }]
    const missingDatasheet = async () => {
      const found = await validationSearch(
        fixture.api.pool,
        processing(fixture),
        fixture.matchReader,
        {
          lotId: capture.a.id,
          targetPartPk: '144',
          request: requestFor(capture.batch.id, capture.a.id, keys),
        },
        clock.now() + 30_000,
      )
      const target = (found.candidates as Exclude<typeof found.candidates, string>).find(
        (candidate) => candidate.kind === 'part' && candidate.part.pk === '144',
      )
      assert.ok(target && target.kind === 'part')
      return target.missing.some((missing) => missing.kind === 'datasheet')
    }
    // A comment or file name merely mentioning a datasheet isn't one.
    assert.strictEqual(await missingDatasheet(), true)
    await fixture.fake.seedMatch({
      attachments: [
        { pk: 803, model_type: 'part', model_id: 144, comment: 'datasheet (manufacturer)' },
      ],
    })
    assert.strictEqual(await missingDatasheet(), false)
  })

  test('a search whose pages shift under it at the same total is unavailable, never clear', async (t) => {
    // 101 Parts whose IPN contains the lot's, none exactly it.
    const parts = Array.from({ length: 101 }, (_, index) => ({
      pk: 2000 + index,
      name: `Assembly ${2000 + index}`,
      ipn: `ASM-77-${String(index).padStart(3, '0')}`,
    }))
    const fixture = await matchFixture(t, { parts })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    // Between the pages an exact ASM-77 Part sorts in before them and the last hit goes: the
    // total stays 101, and the second page repeats the hundredth row.
    let firstPage: Awaited<ReturnType<MatchReader['list']>> | undefined
    const shifting: MatchReader = {
      ...fixture.matchReader,
      list: (async (operation, timeoutMs) => {
        const read = await fixture.matchReader.list(operation, timeoutMs)
        if (operation.kind !== 'search_parts' || read.kind !== 'found') {
          return read
        }
        if ((operation as { offset?: number }).offset === 0) {
          firstPage = read
          return read
        }
        const page = firstPage as Extract<typeof read, { kind: 'found' }>
        return { kind: 'found', count: read.count, rows: [page.rows[page.rows.length - 1]] }
      }) as MatchReader['list'],
    }
    const found = await validationSearch(
      fixture.api.pool,
      processing(fixture),
      shifting,
      {
        lotId: capture.a.id,
        targetPartPk: null,
        request: requestFor(capture.batch.id, capture.a.id, [{ kind: 'ipn', ipn: 'ASM-77' }]),
      },
      clock.now() + 30_000,
    )
    assert.strictEqual(found.candidates, 'unavailable')
  })
})
