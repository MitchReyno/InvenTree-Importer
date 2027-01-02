import type { PoolClient } from 'pg'
import {
  validate,
  type ExamineIdentityV2Dto,
  type MatchIdentityDto,
  type MatchKeyDto,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { examineIdentity, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { LOT, PROPOSAL } from '#test/support/match-results.ts'
import {
  amendedFields,
  amendmentKind,
  identifiedLabel,
  identityContent,
  identityFull,
  identityKeys,
  mergeIdentity,
  pinsOf,
  searchKeysOf,
  withAmendment,
  withNote,
} from './identity.service.ts'
import { namesCompany, strongKey } from './keys.ts'

const AMENDMENT = testId('b', 2)
const NOTED = testId('b', 3)
const [photo] = examineIdentity().sources
const sources = [photo!]
const references = examineIdentity().candidates[0]!.sources
const relies_on = { fields: ['identity' as const], sources }

/** An amendment as Research may publish it: each identity value has its evidence beside it. */
function amendment(values: Partial<ResearchIdentityV1Dto> = {}): ResearchIdentityV1Dto {
  const evidence = { confidence: 'high' as const, sources }
  const value: ResearchIdentityV1Dto = {
    schema_version: 'research-identity/1',
    subject_id: LOT,
    summary: 'Amended.',
    sources,
    relies_on,
    resolution: 'resolved',
    ...(values.mpn === undefined ? {} : { mpn_evidence: evidence }),
    ...(values.manufacturer === undefined ? {} : { manufacturer_evidence: evidence }),
    ...values,
  }
  validate('ResearchIdentityV1', value)
  return value
}

const examined = (
  candidates: Omit<ExamineIdentityV2Dto['candidates'][number], 'confidence' | 'sources'>[],
  values: Partial<ExamineIdentityV2Dto> = {},
) =>
  examineIdentity({
    subject_id: LOT,
    candidates: candidates.map((candidate) => ({
      ...candidate,
      confidence: 'high',
      sources: references,
    })),
    ...values,
  })

const proposals = (base: ExamineIdentityV2Dto | undefined, ...values: ResearchIdentityV1Dto[]) => ({
  ...(base ? { base } : {}),
  amendments: values.map((value, index) => ({ id: testId('b', index + 2), value })),
  notes: [],
})

describe('identity.service', () => {
  const diode = [
    { field: 'mpn' as const, value: '1N4148', stage: 'examine' as const, proposal_id: PROPOSAL },
    {
      field: 'manufacturer' as const,
      value: 'Diodes Inc.',
      stage: 'examine' as const,
      proposal_id: PROPOSAL,
    },
  ]

  test('an amendment refines the part it names more closely, and replaces any other', () => {
    for (const [values, kind] of [
      [{ mpn: '1N4148W-7-F' }, 'refinement'],
      [{ mpn: '1N914' }, 'replacing'],
      [{ manufacturer: 'Vishay' }, 'replacing'],
      [{ manufacturer: 'Diodes Incorporated' }, 'refinement'],
      [{ resolution: 'unresolved' }, 'unresolved'],
      // Naming another part is a replacement even when unresolved.
      [{ resolution: 'unresolved', mpn: '1N914' }, 'replacing'],
    ] as const) {
      assert.strictEqual(amendmentKind(diode, amendment(values)), kind, JSON.stringify(values))
    }
    assert.strictEqual(amendmentKind([], amendment({ mpn: '1N914' })), 'refinement')
  })

  test("a maker named only on Examine's candidate counts as the identity's", () => {
    const base = examined([{ mpn: 'LM358', manufacturer: 'Texas Instruments' }])
    const fields = mergeIdentity(proposals(base), PROPOSAL)

    assert.strictEqual(
      amendmentKind(fields, amendment({ mpn: 'LM358', manufacturer: 'STMicroelectronics' })),
      'replacing',
    )
  })

  test("the operator's confirmed values are never overwritten, even by a closer one", () => {
    const confirmed = diode.map(({ field, value }) => ({
      field,
      value,
      stage: 'operator' as const,
    }))
    for (const [values, kind] of [
      [{ mpn: '1N4148W-7-F' }, 'replacing'],
      [{ mpn: '1n4148' }, 'refinement'],
      [{ manufacturer: 'Vishay' }, 'replacing'],
      [{ resolution: 'unresolved', mpn: '1N4148W-7-F' }, 'replacing'],
    ] as const) {
      assert.strictEqual(amendmentKind(confirmed, amendment(values)), kind, JSON.stringify(values))
    }
  })

  test('an amendment takes over the fields it names, and aliases add up', () => {
    const alias = (value: string) => ({
      value,
      kind: 'house_number' as const,
      confidence: 'high' as const,
      sources,
    })
    const base = examined([{ mpn: '1N4148' }], {
      maker: { name: 'Diodes Inc.', method: 'text', confidence: 'high', sources: references },
      match_notes: [
        { kind: 'alias', text: 'Reel', key: { kind: 'house_number', value: 'TK-1' } },
        { kind: 'negative', text: 'Not this', key: { kind: 'mpn', value: '1N914' } },
      ],
    })
    const merged = mergeIdentity(
      proposals(
        base,
        amendment({ mpn: '1N4148W', aliases: [alias('TK-1'), alias('TK-2')] }),
        amendment({ mpn: '1N4148W-7-F' }),
      ),
      PROPOSAL,
    )

    assert.deepEqual(
      merged.map(({ field, value, stage, proposal_id }) => [field, value, stage, proposal_id]),
      [
        ['mpn', '1N4148W-7-F', 'research', testId('b', 3)],
        ['manufacturer', 'Diodes Inc.', 'examine', PROPOSAL],
        ['alias', 'TK-1', 'examine', PROPOSAL],
        ['alias', 'TK-2', 'research', AMENDMENT],
      ],
    )
  })

  test("with no Examine identity, the operator's part numbers are the base", () => {
    const keys: MatchKeyDto[] = [
      { kind: 'mpn', mpn: 'LM358P', manufacturer: 'Texas Instruments' },
      { kind: 'sku', sku: '595-LM358P' },
    ]

    assert.deepEqual(mergeIdentity(proposals(undefined), undefined, keys), [
      { field: 'mpn', value: 'LM358P', stage: 'operator' },
      { field: 'manufacturer', value: 'Texas Instruments', stage: 'operator' },
    ])
  })

  test('no amendment puts another value over one the operator holds', () => {
    const said = (key: MatchKeyDto, ...values: ResearchIdentityV1Dto[]) =>
      mergeIdentity(
        proposals(undefined, ...values),
        undefined,
        [key],
        [key].filter(namesCompany),
      ).map(({ field, value, stage }) => `${field} ${value} ${stage}`)
    const theirs: MatchKeyDto = { kind: 'mpn', mpn: 'NM-10K', manufacturer: 'National Instruments' }
    const closer = amendment({ mpn: 'NM-10K-T5', manufacturer: 'National Semiconductor' })

    assert.deepEqual(said(theirs, closer, closer), [
      'mpn NM-10K operator',
      'manufacturer National Instruments operator',
      'alias NM-10K-T5 research',
    ])
    // The same value is theirs still, with Research's evidence for it.
    assert.deepEqual(said(theirs, amendment({ mpn: 'nm-10k' })), [
      'mpn nm-10k research',
      'manufacturer National Instruments operator',
    ])
    // A draft's bare name holds no field.
    assert.deepEqual(said({ kind: 'mpn', mpn: 'A resistor' }, closer), [
      'mpn NM-10K-T5 research',
      'manufacturer National Semiconductor research',
    ])
  })

  test('an amendment alone identifies a lot that had no identity before it', () => {
    const merged = mergeIdentity(
      proposals(
        undefined,
        amendment({
          mpn: '1N4148W-7-F',
          manufacturer: 'Diodes Inc.',
          aliases: [{ value: 'TK-1N4148', kind: 'house_number', confidence: 'high', sources }],
        }),
      ),
      undefined,
    )

    assert.deepEqual(
      merged.map(({ field, value, stage }) => [field, value, stage]),
      [
        ['mpn', '1N4148W-7-F', 'research'],
        ['manufacturer', 'Diodes Inc.', 'research'],
        ['alias', 'TK-1N4148', 'research'],
      ],
    )
    assert.strictEqual(identifiedLabel(merged), '1N4148W-7-F diodes (TK-1N4148)')
    assert.isUndefined(identifiedLabel([]))
  })

  describe('what an identity says', () => {
    const examine: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }
    const operator: MatchIdentityDto = { kind: 'operator', revision: '1' }
    const says = (base: ExamineIdentityV2Dto, ...amendments: ResearchIdentityV1Dto[]) =>
      identityContent(examine, proposals(base, ...amendments), [])
    const confirms = (...keys: MatchKeyDto[]) =>
      identityContent(operator, proposals(undefined), keys)
    const maker = { name: 'Texas Instruments', method: 'text' as const, ...evidenced() }
    const gate = examined([{ mpn: '74HC00' }, { mpn: '74HC00N' }], { maker })
    const mpn: MatchKeyDto = {
      kind: 'mpn',
      mpn: '74HC00',
      manufacturer: 'Texas Instruments',
      manufacturer_pk: '7',
    }

    function evidenced(confidence: 'high' | 'low' = 'high') {
      return { confidence, sources: references }
    }

    test('is its values and aliases, sorted, with nothing about where they came from', () => {
      const noted = examined([{ mpn: '74HC00N' }, { mpn: '74HC00' }], {
        maker,
        match_notes: [
          {
            kind: 'alias',
            text: 'Printed on the bag.',
            key: { kind: 'sku', value: '296-1563-5-ND' },
          },
        ],
      })
      assert.strictEqual(
        says(noted),
        canonicalRecord({
          fields: [
            canonicalRecord({ field: 'alias', value: '296-1563-5-ND', kind: 'sku' }),
            canonicalRecord({ field: 'manufacturer', value: 'Texas Instruments' }),
            canonicalRecord({ field: 'mpn', value: '74HC00' }),
            canonicalRecord({ field: 'mpn', value: '74HC00N' }),
          ],
          undetermined: [],
        }),
      )
    })

    test('stays the same for other evidence, another order, or an amendment adding nothing', () => {
      const reordered = examined([{ mpn: '74HC00N' }, { mpn: '74HC00' }], { maker })
      const surer = {
        ...gate,
        summary: 'Read again.',
        maker: { ...maker, ...evidenced('low') },
        candidates: gate.candidates.map((item) => ({ ...item, confidence: 'low' as const })),
      }
      const nsn = { ...gate, nsn: { value: '5962-01-234-5678', ...evidenced() } }

      for (const same of [reordered, surer, nsn]) {
        assert.strictEqual(says(same), says(gate))
      }
      const one = examined([{ mpn: '74HC00' }], { maker })
      assert.strictEqual(
        says(one, amendment({ mpn: '74HC00', manufacturer: 'Texas Instruments' })),
        says(one),
      )
    })

    test('changes with any value, candidate or alias', () => {
      const others = [
        examined([{ mpn: '74HCT00' }, { mpn: '74HC00N' }], { maker }),
        examined([{ mpn: '74HC00' }], { maker }),
        examined([{ mpn: '74HC00' }, { mpn: '74HC00N' }]),
        examined([{ mpn: '74HC00' }, { mpn: '74HC00N', manufacturer: 'Nexperia' }], { maker }),
      ]
      for (const other of others) {
        assert.notStrictEqual(says(other), says(gate))
      }
      const alias = {
        kind: 'cross_reference' as const,
        value: 'SN7400',
        confidence: 'high' as const,
        sources,
      }
      assert.notStrictEqual(says(gate, amendment({ aliases: [alias] })), says(gate))
    })

    test('counts every merged field, not only those a Match read carries', () => {
      const amendments = (last: string) =>
        [0, 1, 2, 3, 4].map((group) =>
          amendment({
            aliases: Array.from({ length: 16 }, (_, index) => ({
              kind: 'cross_reference' as const,
              value: group === 4 && index === 15 ? last : `X${group}-${index}`,
              confidence: 'high' as const,
              sources,
            })),
          }),
        )
      const base = examined([{ mpn: '74HC00' }])

      assert.lengthOf(mergeIdentity(proposals(base, ...amendments('A')), PROPOSAL), 64)
      assert.notStrictEqual(says(base, ...amendments('A')), says(base, ...amendments('B')))
    })

    test('says which field could not be determined, until an amendment gives it', () => {
      const unread = examined([{ mpn: '74HC00' }], {
        undetermined: { manufacturer: { why: 'The logo is worn.' } },
      })
      const plain = examined([{ mpn: '74HC00' }])
      const named = amendment({ manufacturer: 'Texas Instruments' })

      assert.notStrictEqual(says(unread), says(plain))
      assert.strictEqual(says(unread, named), says(plain, named))
    })

    test('is the same from the operator as from Examine, their SKU counting as an alias', () => {
      const one = examined([{ mpn: '74HC00' }], { maker })
      const sku: MatchKeyDto = { kind: 'sku', sku: '296-1563-5-ND', supplier: 'DigiKey' }

      assert.strictEqual(confirms(mpn), says(one))
      assert.notStrictEqual(confirms(mpn, sku), says(one))
      assert.strictEqual(confirms(mpn, sku), confirms(mpn, { ...sku, supplier: 'Mouser' }))
      assert.notStrictEqual(confirms(mpn, sku), confirms(mpn, { ...sku, sku: '296-1564-5-ND' }))
      assert.notStrictEqual(confirms({ ...mpn, mpn: '74HCT00' }), confirms(mpn))
      const aliased = examined([{ mpn: '74HC00' }], {
        maker,
        match_notes: [
          {
            kind: 'alias',
            text: 'Printed on the bag.',
            key: { kind: 'sku', value: '296-1563-5-ND' },
          },
        ],
      })
      assert.strictEqual(confirms(mpn, sku), says(aliased))
    })
  })

  test('the label names the part, its maker and two of its other numbers', () => {
    const alias = (value: string) => ({
      field: 'alias' as const,
      value,
      kind: 'house_number' as const,
      stage: 'examine' as const,
      proposal_id: PROPOSAL,
    })
    const label = (...aliases: string[]) => identifiedLabel([...diode, ...aliases.map(alias)])

    assert.strictEqual(label(), '1N4148 diodes')
    // The part number again, in another case, adds nothing.
    assert.strictEqual(label('1n4148', 'TK-1', 'TK-2', 'TK-3'), '1N4148 diodes (TK-1, TK-2)')
    assert.strictEqual(identifiedLabel(diode.slice(1)), undefined)
    const long = identifiedLabel([{ ...diode[0]!, value: '😀'.repeat(300) }])
    assert.lengthOf([...long!], 256)
  })

  test("two of Examine's candidates are never paired into a key neither had", () => {
    const split = examined([{ mpn: 'ABC123' }, { manufacturer: 'Beta', description: 'Another' }])

    assert.deepEqual(identityKeys(proposals(split), []).filter(strongKey), [])
  })

  test('an amendment naming only the maker makes the part number Examine read strong', () => {
    const base = examined([{ mpn: '1N4148W-7-F' }])
    const keys = identityKeys(proposals(base, amendment({ manufacturer: 'Diodes Inc.' })), [])

    assert.deepEqual(keys.filter(strongKey), [
      { kind: 'mpn', mpn: '1N4148W-7-F', manufacturer: 'Diodes Inc.' },
    ])
  })

  test('a revision names what its amendment changed', () => {
    assert.deepEqual(amendedFields(amendment()), [])
    assert.deepEqual(
      amendedFields(
        amendment({
          mpn: 'A',
          manufacturer: 'B',
          resolution: 'unresolved',
          cross_references: [{ mpn: 'C', relation: 'similar', confidence: 'high', sources }],
          match_notes: [{ kind: 'alias', text: 'Cross-reference' }],
        }),
      ),
      ['mpn', 'manufacturer', 'cross_references', 'resolution', 'match_notes'],
    )
  })

  test('what a lot is rests on its base and amendments, in the order they were applied, never on a note', () => {
    const base: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }
    const grown = withNote(withAmendment(withAmendment(base, AMENDMENT), testId('b', 4)), NOTED)

    assert.deepEqual(pinsOf(grown), [PROPOSAL, AMENDMENT, testId('b', 4)])
    assert.deepEqual(pinsOf(base), [PROPOSAL])
    assert.deepEqual(pinsOf(withNote({ kind: 'operator', revision: '1' }, NOTED)), [])
  })

  test('an identity takes in no proposal past its bounds, and a strong key past the search’s', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, at) => testId('c', at + 1))
    const base = { kind: 'examine' as const, proposal_id: PROPOSAL }
    const keys = (count: number): MatchKeyDto[] =>
      Array.from({ length: count }, (_, at) => ({ kind: 'ipn', ipn: `P-${at}` }))
    const batchCode = { kind: 'batch_code' as const, batch_code: '9124' }
    assert.isUndefined(identityFull({ ...base, notes: ids(31) }, 'note', keys(40)))
    assert.isUndefined(identityFull({ ...base, notes: ids(32) }, 'amendment', keys(40)))
    assert.isUndefined(identityFull(base, 'note', [...keys(40), batchCode]))
    expect(identityFull({ ...base, notes: ids(32) }, 'note', keys(1))).toMatch(/match notes/)
    expect(identityFull({ ...base, amendments: ids(15) }, 'amendment', [])).toMatch(/amendments/)
    expect(identityFull(base, 'note', keys(41))).toMatch(/41 search keys/)
  })

  test("a search is pinned to the identity's own keys, with its notes' keys beside them", async () => {
    const noted: ResearchV1Dto = {
      schema_version: 'research/1',
      subject_id: LOT,
      summary: 'Noted.',
      sources,
      relies_on,
      match_notes: [{ kind: 'alias', text: 'Same', key: { kind: 'ipn', value: 'RES-1' } }],
    }
    const stored = new Map<string, unknown>([
      [PROPOSAL, examined([{ mpn: 'LM358', manufacturer: 'Texas Instruments' }])],
      [NOTED, noted],
    ])
    const client = fakePool([
      {
        match: /processing_proposal/,
        reply: ([id]) =>
          stored.has(id as string)
            ? [{ value_bytes: Buffer.from(JSON.stringify(stored.get(id as string))) }]
            : [],
      },
    ]).pool as unknown as PoolClient
    const identity: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL, notes: [NOTED] }
    const core: MatchKeyDto[] = [{ kind: 'mpn', mpn: 'LM358', manufacturer: 'Texas Instruments' }]

    assert.deepEqual(await searchKeysOf(client, identity), {
      keys: [...core, { kind: 'ipn', ipn: 'RES-1' }],
      coreKeys: core,
    })
    await expect(
      searchKeysOf(client, { kind: 'examine', proposal_id: testId('b', 9) }),
    ).rejects.toThrow('match_identity_proposal_missing')
  })

  test('a confirmed manufacturer is the lot’s, whoever names which others', () => {
    const names = ['National Instruments', 'National Semiconductor'] as const
    const [theirs, other] = names
    const held: MatchKeyDto[] = [{ kind: 'mpn', mpn: 'AA-10K', manufacturer: theirs }]
    const [candidate] = examineIdentity().candidates
    const makers = (named: (string | undefined)[], amended?: string) => {
      const candidates = named.map((manufacturer) => ({
        ...candidate!,
        mpn: 'AA-10K',
        ...(manufacturer ? { manufacturer } : {}),
      }))
      const value = amendment({ manufacturer: amended })
      const amendments = amended ? [{ id: AMENDMENT, value }] : []
      const base = examineIdentity({ subject_id: LOT, candidates })
      return mergeIdentity({ base, amendments, notes: [] }, PROPOSAL, [], held)
        .filter(({ field }) => field === 'manufacturer')
        .map(({ value: name, stage }) => `${name}/${stage}`)
    }
    assert.deepEqual(makers([other]), [`${theirs}/operator`])
    assert.deepEqual(makers([undefined]), [`${theirs}/operator`])
    assert.deepEqual(makers([undefined], other), [`${theirs}/operator`])
    assert.deepEqual(makers([other, theirs]), [`${theirs}/examine`, `${other}/examine`])
    assert.deepEqual(makers([other], theirs), [`${theirs}/research`])
  })
})
