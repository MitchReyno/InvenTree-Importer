import type {
  CaptureSnapshotDto,
  ExamineIdentityV2Dto,
  MatchKeyDto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'
import {
  COMPANY_VECTORS,
  examineFacts,
  PART_NUMBER_VECTORS,
  captureLot,
  EMPTY_CAPTURE,
  testId,
} from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { LOT } from '#test/support/match-results.ts'
import {
  aliasKey,
  amendmentKeys,
  companiesAgree,
  addsKey,
  distinctKeys,
  draftGives,
  examineKeys,
  keyText,
  mpnKey,
  noteKeys,
  operatorKeys,
  operatorLot,
  selectedPartPk,
  sayTheSame,
  searchable,
  searchedKeys,
  strongKey,
} from './keys.ts'

type Lot = CaptureSnapshotDto['lots'][number]

describe('keys', () => {
  test('part numbers compare without case or spaces, keeping punctuation', () => {
    assert.strictEqual(mpnKey(' rc0603fr-0710kl '), mpnKey('RC0603FR-0710KL'))
    assert.notStrictEqual(mpnKey('1N4148W-7-F'), mpnKey('1N4148W7F'))
  })

  test('a placeholder the app made up is no key, whoever gives it and as whatever kind', () => {
    const made = 'NO-SKU-1A2B3C4D'
    assert.isUndefined(keyText(` ${made.toLowerCase()} `))
    for (const kind of ['sku', 'house_number', 'distributor_code', 'mpn', 'ipn'] as const) {
      assert.isEmpty(aliasKey(kind, made, 'Yageo'), kind)
    }
    assert.isEmpty(amendmentKeys({ mpn: made } as ResearchIdentityV1Dto, 'Yageo'))
    const drafted = draftGives({ name: 'Diode', mpn: made, sku: made })
    assert.deepEqual(drafted, { name: 'Diode', mpn: undefined, sku: undefined })
  })

  test('company names agree without their legal suffixes, or as one starting the other', () => {
    assert.strictEqual(companiesAgree('Yageo Corporation', 'YAGEO'), true)
    assert.strictEqual(companiesAgree('Diodes Incorporated', 'Diodes Inc.'), true)
    assert.strictEqual(companiesAgree('Texas Instruments', 'Texas'), true)
    assert.strictEqual(companiesAgree('TI', 'Texas Instruments'), false)
    assert.strictEqual(companiesAgree('Vishay', 'Yageo'), false)
  })

  test('Match runs the contracts company and part-number vectors', () => {
    for (const vector of COMPANY_VECTORS) {
      assert.strictEqual(companiesAgree(vector.left, vector.right), vector.agree, vector.left)
    }
    for (const vector of PART_NUMBER_VECTORS) {
      assert.strictEqual(mpnKey(vector.left) === mpnKey(vector.right), vector.same, vector.left)
    }
  })

  test('an MPN alone is weak; with a manufacturer, an NSN, an IPN or a SKU it is strong', () => {
    assert.strictEqual(strongKey({ kind: 'mpn', mpn: '1N4148' }), false)
    assert.strictEqual(strongKey({ kind: 'mpn', mpn: '1N4148', manufacturer: 'Diodes' }), true)
    assert.strictEqual(strongKey({ kind: 'nsn', nsn: '5961-01-123-4567' }), true)
    assert.strictEqual(strongKey({ kind: 'batch_code', batch_code: '2407' }), false)
    assert.strictEqual(searchable([{ kind: 'batch_code', batch_code: '2407' }]), false)
  })

  test("Examine's keys come from its candidates with the maker, its NSN and its match notes", () => {
    const identity = {
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'A reel.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      markings: [],
      candidates: [
        { mpn: 'RC0603FR-0710KL', confidence: 'high' },
        { description: 'a resistor', confidence: 'low' },
        { type: '1N4148', manufacturer: 'Diodes', confidence: 'medium' },
      ],
      maker: { name: 'Yageo', method: 'text' },
      nsn: { value: '5961-01-123-4567', confidence: 'high', sources: [] },
      match_notes: [
        { kind: 'alias', text: 'House number', key: { kind: 'sku', value: 'TK-1N4148' } },
        { kind: 'negative', text: 'Not this', key: { kind: 'mpn', value: 'IGNORED' } },
      ],
    } as unknown as ExamineIdentityV2Dto
    assert.deepEqual(examineKeys(identity), [
      { kind: 'mpn', mpn: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
      { kind: 'type', type: '1N4148', manufacturer: 'Diodes' },
      { kind: 'nsn', nsn: '5961-01-123-4567' },
      { kind: 'sku', sku: 'TK-1N4148' },
    ])
  })

  test('a candidate with both an MPN and a type with its maker is searched by both', () => {
    const identity = {
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'A chip.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      markings: [],
      candidates: [
        { mpn: 'ORDER-CODE', type: 'DEVICE-TYPE', manufacturer: 'Maker', confidence: 'high' },
      ],
    } as unknown as ExamineIdentityV2Dto
    assert.deepEqual(examineKeys(identity), [
      { kind: 'mpn', mpn: 'ORDER-CODE', manufacturer: 'Maker' },
      { kind: 'type', type: 'DEVICE-TYPE', manufacturer: 'Maker' },
    ])
  })

  test('a long maker name keeps its MPN a strong key', () => {
    const maker = 'M'.repeat(105)
    const identity = {
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'A chip.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      markings: [],
      candidates: [{ mpn: 'ABC123', manufacturer: maker, confidence: 'high' }],
    } as unknown as ExamineIdentityV2Dto
    const [key] = examineKeys(identity)
    assert.deepEqual(key, { kind: 'mpn', mpn: 'ABC123', manufacturer: maker })
    assert.strictEqual(strongKey(key), true)
  })

  test('key text is trimmed to one line of words, and blank, long or unprintable text is none', () => {
    assert.strictEqual(keyText('  LM  358\tN '), 'LM 358 N')
    assert.strictEqual(keyText('😀'.repeat(256)), '😀'.repeat(256))
    for (const text of [undefined, ' ', 'x'.repeat(257), 'a\u0000b']) {
      assert.isUndefined(keyText(text))
    }
  })

  test('each identifier kind is searched by one key, whatever named it', () => {
    const key = (kind: Parameters<typeof aliasKey>[0], text = 'X1') => aliasKey(kind, text, 'Yageo')

    for (const kind of ['mpn', 'cross_reference', 'alternate_marking'] as const) {
      assert.deepEqual(key(kind), [{ kind: 'mpn', mpn: 'X1', manufacturer: 'Yageo' }])
    }
    for (const kind of ['house_number', 'distributor_code'] as const) {
      assert.deepEqual(key(kind), [{ kind: 'sku', sku: 'X1', house_number: true }])
    }
    assert.deepEqual(key('sku'), [{ kind: 'sku', sku: 'X1' }])
    assert.deepEqual(key('ipn'), [{ kind: 'ipn', ipn: 'X1' }])
    assert.deepEqual(key('batch_code'), [{ kind: 'batch_code', batch_code: 'X1' }])
    assert.deepEqual(key('nsn', '5961-01-123-4567'), [{ kind: 'nsn', nsn: '5961-01-123-4567' }])
    // A misread NSN can find nothing, so it isn't searched.
    assert.deepEqual(key('nsn', '5961-01-123'), [])
    assert.deepEqual([...key('manufacturer'), ...key('packaging_code'), ...key('sku', ' ')], [])
    assert.deepEqual(aliasKey('mpn', 'X1', undefined), [{ kind: 'mpn', mpn: 'X1' }])
  })

  test('a note gives its key unless it says the record is not this Part', () => {
    const key = { kind: 'cross_reference' as const, value: '1N914' }

    assert.deepEqual(noteKeys([{ kind: 'alias', text: 'Equivalent', key }], 'Diodes'), [
      { kind: 'mpn', mpn: '1N914', manufacturer: 'Diodes' },
    ])
    assert.deepEqual(noteKeys([{ kind: 'negative', text: 'Not this', key }], 'Diodes'), [])
    assert.deepEqual(noteKeys([{ kind: 'alias', text: 'No key' }], 'Diodes'), [])
    assert.deepEqual(noteKeys(undefined, 'Diodes'), [])
    // One map for every source: a note's house number is the key an amendment's alias gives.
    assert.deepEqual(
      noteKeys(
        [{ kind: 'alias', text: 'House', key: { kind: 'house_number', value: 'TK-1N4148' } }],
        undefined,
      ),
      [{ kind: 'sku', sku: 'TK-1N4148', house_number: true }],
    )
  })

  test("an amendment's part number and aliases take its own maker, or else the lot's", () => {
    const { sources } = examineFacts()
    const amendment = (manufacturer?: string): ResearchIdentityV1Dto => ({
      schema_version: 'research-identity/1',
      subject_id: LOT,
      summary: 'Amended.',
      sources,
      relies_on: { fields: ['identity'], sources },
      resolution: 'resolved',
      mpn: '1N4148W-7-F',
      mpn_evidence: { confidence: 'high', sources },
      ...(manufacturer
        ? { manufacturer, manufacturer_evidence: { confidence: 'high', sources } }
        : {}),
      aliases: [
        { value: '1N914', kind: 'cross_reference', confidence: 'high', sources },
        { value: 'TK-1N4148', kind: 'house_number', confidence: 'high', sources },
      ],
    })
    const expected = (manufacturer: string): MatchKeyDto[] => [
      { kind: 'mpn', mpn: '1N4148W-7-F', manufacturer },
      { kind: 'mpn', mpn: '1N914', manufacturer },
      { kind: 'sku', sku: 'TK-1N4148', house_number: true },
    ]

    assert.deepEqual(amendmentKeys(amendment('Diodes Inc.'), 'Vishay'), expected('Diodes Inc.'))
    assert.deepEqual(amendmentKeys(amendment(), 'Vishay'), expected('Vishay'))
  })

  test('a house number is searched beside a strong key but makes no lot searchable alone', () => {
    const house: MatchKeyDto = { kind: 'sku', sku: 'TK-1N4148', house_number: true }
    const strong: MatchKeyDto = { kind: 'mpn', mpn: '1N4148W-7-F', manufacturer: 'Diodes Inc.' }
    const batch: MatchKeyDto = { kind: 'batch_code', batch_code: '2241' }

    assert.isFalse(searchable([house]))
    assert.deepEqual(searchedKeys([strong, house, batch]), [strong, house])
  })

  test('keys grow by a new key or by a weak one turning strong, not by another spelling', () => {
    const house: MatchKeyDto = { kind: 'sku', sku: 'TK-1N4148', house_number: true }
    const sku: MatchKeyDto = { kind: 'sku', sku: 'TK-1N4148' }
    const batch: MatchKeyDto = { kind: 'batch_code', batch_code: '2241' }

    assert.isTrue(addsKey([house], distinctKeys([house, sku])))
    assert.isTrue(addsKey([sku], distinctKeys([sku, batch])))
    assert.isFalse(addsKey([sku], distinctKeys([sku, house])))
    assert.isFalse(addsKey([sku], distinctKeys([sku, { kind: 'sku', sku: 'tk-1n4148' }])))
  })

  test('one key is kept for one value, and weak keys go last and are cut first', () => {
    const strong: MatchKeyDto = { kind: 'mpn', mpn: 'LM358', manufacturer: 'Texas Instruments' }
    const again: MatchKeyDto = { kind: 'mpn', mpn: ' lm358', manufacturer: 'TEXAS INSTRUMENTS INC' }
    const other: MatchKeyDto = { kind: 'mpn', mpn: 'LM358', manufacturer: 'Vishay' }
    const weak: MatchKeyDto = { kind: 'batch_code', batch_code: '2407' }

    assert.deepEqual(distinctKeys([weak, strong, again, other]), [strong, other, weak])
    assert.deepEqual(distinctKeys([weak, strong, other], 2), [strong, other])
    // A chosen company is known by its PK, whatever its name says.
    const chosen: MatchKeyDto = { ...strong, manufacturer_pk: '7' }
    assert.deepEqual(distinctKeys([chosen, { ...other, manufacturer_pk: '7' }]), [chosen])
    // A supplier's SKU stands in for the same text as a house number, never the other way round.
    const house: MatchKeyDto = { kind: 'sku', sku: 'A1', house_number: true }
    assert.deepEqual(distinctKeys([house, { kind: 'sku', sku: 'A1' }]), [
      { kind: 'sku', sku: 'A1' },
    ])
  })

  test('two key sets say the same whoever knows the company, and whatever a draft is named', () => {
    const read: MatchKeyDto = { kind: 'mpn', mpn: 'BC547B', manufacturer: 'Nexperia' }
    const typed: MatchKeyDto = { ...read, mpn: 'bc547b', manufacturer_pk: '4' }
    const name: MatchKeyDto = { kind: 'mpn', mpn: 'A transistor' }
    const ipn: MatchKeyDto = { kind: 'ipn', ipn: 'IPN-9' }
    const sku: MatchKeyDto = { kind: 'sku', sku: '12-3', supplier: 'Shop', supplier_pk: '9' }
    assert.isTrue(sayTheSame([read, ipn], [ipn, typed, read], []))
    assert.isTrue(sayTheSame([read], [read, name], [name]))
    assert.isFalse(sayTheSame([read], [read, name], []))
    assert.isFalse(sayTheSame([read], [read, sku], []))
    assert.isFalse(sayTheSame([read, ipn], [read], []))
    assert.isFalse(sayTheSame([read], [{ ...read, manufacturer: 'Vishay' }], []))
  })

  test('a lot’s Part in Capture is one of this InvenTree, never another’s with the same number', () => {
    const choice = { model: 'part', pk: '144', target_context_id: testId('d', 1) }
    const snapshot = (made: object) =>
      ({ parts: [{ id: 'part', choice: made }] }) as unknown as CaptureSnapshotDto
    const on = { part_subject_id: 'part' }
    const set = snapshot({ mode: 'set', value: choice })

    assert.strictEqual(selectedPartPk(set, on, testId('d', 1)), '144')
    assert.isUndefined(selectedPartPk(set, on, testId('d', 2)))
    assert.isUndefined(selectedPartPk(set, { part_subject_id: null }, testId('d', 1)))
    assert.isUndefined(selectedPartPk(set, undefined, testId('d', 1)))
    assert.isUndefined(selectedPartPk(snapshot({ mode: 'unset' }), on, testId('d', 1)))
  })

  test('only a live lot the operator added with no evidence is theirs to identify', () => {
    const lot = captureLot({ id: LOT })

    assert.isTrue(operatorLot(lot))
    assert.isTrue(operatorLot({ ...lot, evidence_observation_ids: [] }))
    for (const change of [
      { retired: true },
      { origin: 'agent' as const },
      { evidence_observation_ids: ['reading'] },
    ]) {
      assert.isFalse(operatorLot({ ...lot, ...change } as Lot), JSON.stringify(change))
    }
  })

  test("an operator's lot is searched by the identifiers of its draft Part", () => {
    const lot = { ...captureLot({ id: LOT }), part_subject_id: 'part' }
    const keys = (spec: object, mode = 'create') =>
      operatorKeys(
        {
          ...EMPTY_CAPTURE,
          parts: [{ id: 'part', choice: { mode, spec: { name: 'LM358 op-amp', ...spec } } }],
          observations: [
            { id: 'maker', label: 'Texas Instruments' },
            { id: 'shop', label: 'Mouser' },
          ],
          catalogue_drafts: [
            { draft_id: 'draft', kind: 'manufacturer', value: { name: 'New Maker' } },
          ],
          reference_drafts: [{ draft_id: 'seller', kind: 'company', value: { name: 'New Shop' } }],
        } as unknown as CaptureSnapshotDto,
        lot,
      )
    const maker = { observation_id: 'maker', pk: '7' }
    const shop = { observation_id: 'shop', pk: '8' }

    assert.deepEqual(
      keys({
        manufacturer: { mpn: 'LM358P', company: maker },
        supplier: { sku: '595-LM358P', company: shop },
      }),
      [
        { kind: 'mpn', mpn: 'LM358P', manufacturer: 'Texas Instruments', manufacturer_pk: '7' },
        { kind: 'sku', sku: '595-LM358P', supplier: 'Mouser', supplier_pk: '8' },
      ],
    )
    // A maker still being drafted has a name and no PK.
    assert.deepEqual(keys({ manufacturer: { mpn: 'LM358P', company: { draft_id: 'draft' } } }), [
      { kind: 'mpn', mpn: 'LM358P', manufacturer: 'New Maker' },
    ])
    assert.deepEqual(keys({ supplier: { sku: 'S-1', company: { draft_id: 'seller' } } })[0], {
      kind: 'sku',
      sku: 'S-1',
      supplier: 'New Shop',
    })
    // The name stands in for the part number only when there is nothing better.
    assert.deepEqual(keys({}), [{ kind: 'mpn', mpn: 'LM358 op-amp' }])
    assert.deepEqual(keys({}, 'existing'), [])
    assert.deepEqual(
      operatorKeys({ ...EMPTY_CAPTURE, parts: [] } as unknown as CaptureSnapshotDto, lot),
      [],
    )
  })
})
