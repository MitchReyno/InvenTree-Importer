import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { COMPANY_VECTORS, PART_NUMBER_VECTORS } from '@invimport/contracts/testing'
import type {
  ExamineIdentityV2Dto,
  MatchPartCandidateDto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'
import { confirmedSearched } from '#/processing/match/correction.service.ts'
import {
  amendmentKind,
  identifiedLabel,
  identityKeys,
  mergeIdentity,
} from '#/processing/match/identity.service.ts'
import {
  amendmentKeys,
  noteKeys,
  searchedKeys,
  companiesAgree,
  examineKeys,
  mpnKey,
  searchable,
  strongKey,
} from '#/processing/match/keys.ts'
import {
  coveredOf,
  decisionModes,
  IDENTIFY_MODES,
  outcomeRecord,
  questionCoveredOf,
  nextStep,
  type MatchResult,
  type MatchStanding,
} from '#/processing/match/outcome.ts'
import { questionOptions } from '#/processing/match/questions.ts'
import { jobsAfter } from './jobs/job-queue.service.ts'

useSystemClock()

describe('match-rules', () => {
  const LOT = '0b0bb2b7-9595-41f3-92bf-e901d1823cfb'
  const PROPOSAL = '19290aa2-9c8f-4e8c-a95c-744abfbc3fd6'

  function part(overrides: Partial<MatchPartCandidateDto> = {}): MatchPartCandidateDto {
    return {
      kind: 'part',
      part: { pk: '144', name: '10k resistor 0603', ipn: 'RES-0144', has_image: true },
      verdict: 'exact',
      matched_by: [
        {
          key: { kind: 'mpn', mpn: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
          reason: 'mpn_and_manufacturer',
        },
      ],
      missing: [],
      parameters_known: true,
      stock: [],
      ...overrides,
    }
  }

  function result(overrides: Partial<MatchResult> = {}): MatchResult {
    return {
      schema_version: 'bench-intake-match-result/1',
      lot_id: LOT,
      generation: '2',
      target_context_id: '3a9c1e7b-5d2f-4b8a-9c6e-0f1a2b3c4d5e',
      searched: 'remote',
      keys: [{ kind: 'mpn', mpn: 'RC0603FR-0710KL', manufacturer: 'Yageo' }],
      candidates: [],
      verdict: 'none',
      notes: [],
      ...overrides,
    }
  }

  function decided(decision: 'add_stock' | 'new_part', covered: string): MatchStanding {
    const outcome = outcomeRecord(
      LOT,
      2n,
      { kind: 'decision', decision },
      decisionModes(decision, part()),
    )
    return {
      identity: { kind: 'examine', proposal_id: PROPOSAL },
      outcome: { outcome, covered, targetPartPk: decision === 'add_stock' ? '144' : null },
    }
  }

  test('part numbers compare without case or spaces, keeping punctuation', () => {
    assert.strictEqual(mpnKey(' rc0603fr-0710kl '), mpnKey('RC0603FR-0710KL'))
    assert.notStrictEqual(mpnKey('1N4148W-7-F'), mpnKey('1N4148W7F'))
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

  test('decisions set the modes: add stock, fill what is missing, new Part and already imported', () => {
    assert.deepEqual(decisionModes('add_stock', part()), {
      research: { stage: 'research', mode: 'skipped' },
      images: { stage: 'images', mode: 'stock', part_image: false },
    })
    // Only the Part image missing: Research is skipped, Images takes the Part image too.
    const imageOnly = part({
      part: { pk: '144', name: 'R', has_image: false },
      missing: [{ kind: 'part_image' }],
    })
    assert.deepEqual(decisionModes('fill_gaps', imageOnly), {
      research: { stage: 'research', mode: 'skipped' },
      images: { stage: 'images', mode: 'stock', part_image: true },
    })
    const gaps = part({ missing: [{ kind: 'datasheet' }, { kind: 'parameter', template: '202' }] })
    assert.deepEqual(decisionModes('fill_gaps', gaps).research, {
      stage: 'research',
      mode: 'gaps',
      fields: ['datasheet', 'parameters'],
    })
    assert.deepEqual(decisionModes('new_part', undefined), {
      research: { stage: 'research', mode: 'full' },
      images: { stage: 'images', mode: 'full' },
    })
    assert.strictEqual(decisionModes('already_imported', undefined).images.mode, 'skipped')
  })

  test('a missing supplier Part alone offers no fill, and another batch’s lot offers no add stock', () => {
    const supplierOnly = part({ missing: [{ kind: 'supplier_part' }] })
    assert.deepEqual(
      questionOptions('candidates', [supplierOnly]).map((option) => option.id),
      ['add_stock_1', 'new_part', 'already_imported'],
    )
    const lot = {
      kind: 'lot' as const,
      batch_id: LOT,
      batch_title: 'Other batch',
      lot_id: PROPOSAL,
      lot_label: 'Reel',
      matched_by: supplierOnly.matched_by,
    }
    assert.deepEqual(
      questionOptions('candidates', [lot]).map((option) => option.id),
      ['new_part', 'already_imported'],
    )
    assert.deepEqual(
      questionOptions('contribution', []).map((option) => option.id),
      ['already_imported', 'keep_held'],
    )
  })

  test('settling follows the rules: equivalent results keep, a lost target asks, a clear one clears', () => {
    const found = result({ candidates: [part()], verdict: 'exact' })
    const covered = coveredOf(found)
    assert.deepEqual(nextStep(found, decided('add_stock', covered)), { kind: 'keep' })
    // New stock with the lot's batch code is a change the decision didn't cover.
    const withStock = result({
      candidates: [part({ stock: [{ pk: '9001', batch: '2407', quantity: '500' }] })],
    })
    assert.deepEqual(nextStep(withStock, decided('add_stock', covered)), {
      kind: 'question',
      questionKind: 'candidates',
    })
    assert.deepEqual(nextStep(result(), decided('add_stock', covered)), {
      kind: 'question',
      questionKind: 'target_lost',
    })
    assert.deepEqual(nextStep(result(), decided('new_part', covered)), { kind: 'keep' })
    const none: MatchStanding = { identity: { kind: 'examine', proposal_id: PROPOSAL } }
    assert.deepEqual(nextStep(result(), none), { kind: 'clear' })
    assert.deepEqual(nextStep(result({ searched: 'unavailable' }), none), { kind: 'unavailable' })
    assert.deepEqual(nextStep(result({ contribution: { readable: false } }), none), {
      kind: 'question',
      questionKind: 'contribution',
    })
    // An operator's lot with nothing strong is asked about; an Examine lot without a key is
    // identified by Research first.
    const weak = result({ searched: 'local_only', keys: [{ kind: 'mpn', mpn: '1N4148' }] })
    assert.deepEqual(nextStep(weak, { identity: { kind: 'operator', revision: '1' } }), {
      kind: 'question',
      questionKind: 'unresolved',
    })
    assert.deepEqual(nextStep(weak, none), { kind: 'identify' })
    // A question already open on the same candidates is kept.
    assert.deepEqual(
      nextStep(found, {
        ...none,
        openQuestion: { kind: 'candidates', covered: questionCoveredOf(found) },
      }),
      {
        kind: 'keep_question',
      },
    )
  })

  test('a lost target stays asked about, weak operator keys ask, and a new identity re-clears', () => {
    const found = result({ candidates: [part()], verdict: 'exact' })
    const added = decided('add_stock', coveredOf(found)).outcome!.outcome
    // A question opened after add stock leaves the decision recorded but not in force.
    const asking: MatchStanding = {
      identity: { kind: 'examine', proposal_id: PROPOSAL },
      recorded: { outcome: added },
      openQuestion: { kind: 'target_lost', covered: questionCoveredOf(result()) },
    }
    assert.deepEqual(nextStep(result(), asking), { kind: 'keep_question' })
    const operator = { kind: 'operator' as const, revision: '2' }
    const clearOutcome = outcomeRecord(
      LOT,
      1n,
      { kind: 'clear' },
      decisionModes('new_part', undefined),
    )
    const cleared: MatchStanding = {
      identity: operator,
      outcome: { outcome: clearOutcome, covered: coveredOf(result()), targetPartPk: null },
    }
    const weak = result({ searched: 'local_only', keys: [{ kind: 'mpn', mpn: '1N4148' }] })
    assert.deepEqual(nextStep(weak, cleared), { kind: 'question', questionKind: 'unresolved' })
    // The outcome stands for the identity it was decided for.
    assert.deepEqual(nextStep(result(), cleared), { kind: 'keep' })
    // Under a new identity no outcome carries over: it is decided afresh, a decision included.
    const renewed: MatchStanding = { identity: operator, recorded: { outcome: clearOutcome } }
    assert.deepEqual(nextStep(result(), renewed), { kind: 'clear' })
    assert.deepEqual(nextStep(found, { identity: operator, recorded: { outcome: added } }), {
      kind: 'question',
      questionKind: 'candidates',
    })
  })

  test('what a Part lacks is part of what a decision covers', () => {
    const imageless = result({
      candidates: [
        part({
          part: { pk: '144', name: 'R', has_image: false },
          missing: [{ kind: 'part_image' }],
        }),
      ],
    })
    assert.notStrictEqual(coveredOf(imageless), coveredOf(result({ candidates: [part()] })))
    // A missing supplier Part alone sets no mode, so it doesn't change what is covered.
    assert.strictEqual(
      coveredOf(result({ candidates: [part({ missing: [{ kind: 'supplier_part' }] })] })),
      coveredOf(result({ candidates: [part()] })),
    )
  })

  test('a Start counts every new job of every lot against the batch limit at once', () => {
    const jobs = Array.from({ length: 99 }, (_, index) => ({
      subjectId: `lot-${index}`,
      stage: 'research',
    }))
    // Two lots' Images, each fitting alone, take the batch past 100 together.
    assert.strictEqual(
      jobsAfter(jobs, [
        { subjectId: 'a', stage: 'images' },
        { subjectId: 'b', stage: 'images' },
      ]),
      101,
    )
    // A stage a lot already has adds no job, and a pair named twice counts once.
    assert.strictEqual(
      jobsAfter(jobs, [
        { subjectId: 'lot-0', stage: 'research' },
        { subjectId: 'a', stage: 'images' },
        { subjectId: 'a', stage: 'images' },
      ]),
      100,
    )
  })

  function identifying(identity: MatchStanding['identity']): MatchStanding {
    const outcome = outcomeRecord(LOT, 1n, { kind: 'identify' }, IDENTIFY_MODES)
    return {
      identity,
      outcome: { outcome, covered: coveredOf(result()), targetPartPk: null },
    }
  }

  test('identify mode: a weak-key lot is identified, then cleared, asked about or kept', () => {
    const weak = result({ searched: 'local_only', keys: [] })
    const base = { kind: 'examine' as const, proposal_id: PROPOSAL }
    const amended = { ...base, amendments: [LOT] }
    // A replacing amendment's question isn't settled away by a search, even a clear one.
    assert.deepEqual(
      nextStep(result(), {
        identity: base,
        openQuestion: {
          kind: 'conflict',
          covered: questionCoveredOf(result()),
          identity: base,
          fromAmendment: true,
        },
      }),
      { kind: 'keep_question' },
    )
    // Once Examine's identity is another one, the new identity is searched afresh.
    assert.deepEqual(
      nextStep(result(), {
        identity: { kind: 'examine', proposal_id: LOT },
        openQuestion: {
          kind: 'conflict',
          covered: questionCoveredOf(result()),
          identity: base,
          fromAmendment: true,
        },
      }),
      { kind: 'clear' },
    )
    // A cross-reference Research sourced is searched as a part number with the lot's maker.
    assert.deepEqual(
      noteKeys(
        [{ kind: 'alias', text: 'Equivalent', key: { kind: 'cross_reference', value: '1N914' } }],
        'Diodes',
      ),
      [{ kind: 'mpn', mpn: '1N914', manufacturer: 'Diodes' }],
    )
    // A contribution hit is asked about before any identification.
    assert.deepEqual(
      nextStep(result({ searched: 'local_only', contribution: { readable: false } }), {
        identity: base,
      }),
      {
        kind: 'question',
        questionKind: 'contribution',
      },
    )
    // The same identity searched again stays in identify mode.
    assert.deepEqual(nextStep(weak, identifying(base)), { kind: 'keep' })
    // An amendment that still leaves nothing to search with is the operator's to decide.
    assert.deepEqual(nextStep(weak, identifying(amended)), {
      kind: 'question',
      questionKind: 'unresolved',
    })
    // Searched on the identified keys: nothing found is a clear verdict, a candidate asks.
    assert.deepEqual(nextStep(result(), identifying(amended)), { kind: 'clear' })
    assert.deepEqual(nextStep(result({ candidates: [part()] }), identifying(amended)), {
      kind: 'question',
      questionKind: 'candidates',
    })
  })

  test('amendments refine, replace or leave unresolved, and the label names the identified part', () => {
    const amendment = (values: Partial<ResearchIdentityV1Dto>): ResearchIdentityV1Dto => ({
      schema_version: 'research-identity/1',
      subject_id: LOT,
      summary: 'Amended.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      resolution: 'resolved',
      ...values,
    })
    const examine = [
      { field: 'mpn' as const, value: '1N4148', stage: 'examine' as const, proposal_id: PROPOSAL },
      { field: 'manufacturer' as const, value: 'Diodes Inc.', stage: 'examine' as const },
    ]
    assert.strictEqual(amendmentKind(examine, amendment({ mpn: '1N4148W-7-F' })), 'refinement')
    assert.strictEqual(amendmentKind(examine, amendment({ mpn: '1N914' })), 'replacing')
    assert.strictEqual(amendmentKind(examine, amendment({ manufacturer: 'Vishay' })), 'replacing')
    assert.strictEqual(
      amendmentKind(examine, amendment({ manufacturer: 'Diodes Incorporated' })),
      'refinement',
    )
    assert.strictEqual(amendmentKind([], amendment({ mpn: '1N914' })), 'refinement')
    // A maker named only on Examine's candidate counts as the identity's.
    const lm358: ExamineIdentityV2Dto = {
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'An op-amp.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      markings: [{ observation_id: PROPOSAL, text: ['LM358'] }],
      candidates: [
        {
          mpn: 'LM358',
          manufacturer: 'Texas Instruments',
          confidence: 'high',
          sources: [{ kind: 'note', note_id: PROPOSAL }],
        },
      ],
    }
    const examined = mergeIdentity({ base: lm358, amendments: [], notes: [] }, PROPOSAL)
    assert.strictEqual(
      amendmentKind(examined, amendment({ mpn: 'LM358', manufacturer: 'STMicroelectronics' })),
      'replacing',
    )
    assert.strictEqual(
      amendmentKind(examine, amendment({ resolution: 'unresolved' })),
      'unresolved',
    )
    // An unresolved amendment that names another part is a replacement all the same.
    assert.strictEqual(
      amendmentKind(examined, amendment({ resolution: 'unresolved', mpn: 'LM324' })),
      'replacing',
    )
    const merged = mergeIdentity(
      {
        amendments: [
          {
            id: LOT,
            value: amendment({
              mpn: '1N4148W-7-F',
              manufacturer: 'Diodes Inc.',
              aliases: [
                { value: 'TK-1N4148', kind: 'house_number', confidence: 'high', sources: [] },
              ],
            }),
          },
        ],
        notes: [],
      },
      undefined,
    )
    assert.strictEqual(identifiedLabel(merged), '1N4148W-7-F diodes (TK-1N4148)')
    assert.strictEqual(identifiedLabel([]), undefined)
    // The amendment's MPN with its maker is a strong key; a house number isn't searched.
    const reel = amendment({
      mpn: '1N4148W-7-F',
      manufacturer: 'Diodes Inc.',
      aliases: [{ value: 'TK-1N4148', kind: 'house_number', confidence: 'high', sources: [] }],
    })
    // The house number is searched as a distributor's SKU, but can't make a lot searchable alone.
    assert.deepEqual(amendmentKeys(reel, undefined), [
      { kind: 'mpn', mpn: '1N4148W-7-F', manufacturer: 'Diodes Inc.' },
      { kind: 'sku', sku: 'TK-1N4148', house_number: true },
    ])
    assert.strictEqual(strongKey({ kind: 'sku', sku: 'TK-1N4148', house_number: true }), false)
    assert.deepEqual(
      searchedKeys([
        { kind: 'mpn', mpn: '1N4148W-7-F', manufacturer: 'Diodes Inc.' },
        { kind: 'sku', sku: 'TK-1N4148', house_number: true },
        { kind: 'batch_code', batch_code: '2241' },
      ]).length,
      2,
    )
    // One map for every source: a full-mode note's house number is the same key as an amendment's.
    assert.deepEqual(
      noteKeys(
        [
          {
            kind: 'alias',
            text: 'House number',
            key: { kind: 'house_number', value: 'TK-1N4148' },
          },
        ],
        undefined,
      ),
      [{ kind: 'sku', sku: 'TK-1N4148', house_number: true }],
    )
    // An operator's confirmed MPN or maker is never overwritten, even by a more specific one.
    const confirmed = [
      { field: 'mpn' as const, value: '1N4148', stage: 'operator' as const },
      { field: 'manufacturer' as const, value: 'Diodes Inc.', stage: 'operator' as const },
    ]
    assert.strictEqual(amendmentKind(confirmed, amendment({ mpn: '1N4148W-7-F' })), 'replacing')
    assert.strictEqual(amendmentKind(confirmed, amendment({ mpn: '1n4148' })), 'refinement')
    assert.strictEqual(amendmentKind(confirmed, amendment({ manufacturer: 'Vishay' })), 'replacing')
    // Even an unresolved amendment can't put another value over the operator's.
    assert.strictEqual(
      amendmentKind(confirmed, amendment({ resolution: 'unresolved', mpn: '1N4148W-7-F' })),
      'replacing',
    )
    // Two of Examine's candidates are never paired into a key neither had.
    const split: ExamineIdentityV2Dto = {
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'Two readings.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      markings: [{ observation_id: PROPOSAL, text: ['ABC123'] }],
      candidates: [
        { mpn: 'ABC123', confidence: 'medium', sources: [{ kind: 'note', note_id: PROPOSAL }] },
        {
          manufacturer: 'Beta',
          description: 'Another reading',
          confidence: 'low',
          sources: [{ kind: 'note', note_id: PROPOSAL }],
        },
      ],
    }
    assert.deepEqual(
      identityKeys({ base: split, amendments: [], notes: [] }, []).filter(strongKey),
      [],
    )
    // Examine read the MPN without its maker; an amendment naming only the maker makes it strong.
    const base: ExamineIdentityV2Dto = {
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'A diode.',
      sources: [],
      relies_on: { fields: ['identity'], sources: [] },
      markings: [{ observation_id: PROPOSAL, text: ['1N4148W-7-F'] }],
      candidates: [
        {
          mpn: '1N4148W-7-F',
          confidence: 'medium',
          sources: [{ kind: 'note', note_id: PROPOSAL }],
        },
      ],
    }
    assert.deepEqual(
      identityKeys(
        {
          base,
          amendments: [{ id: LOT, value: amendment({ manufacturer: 'Diodes Inc.' }) }],
          notes: [],
        },
        [],
      ).filter(strongKey),
      [{ kind: 'mpn', mpn: '1N4148W-7-F', manufacturer: 'Diodes Inc.' }],
    )
  })

  test('a confirmed identifier counts as searched only when Match searched it as strongly', () => {
    const weak = [
      { kind: 'nsn' as const, nsn: '5961-01-123-4567' },
      { kind: 'mpn' as const, mpn: '1N4148' },
    ]
    const confirmedMpn = {
      kind: 'mpn' as const,
      mpn: '1n4148',
      manufacturer: 'Diodes Inc.',
      manufacturer_pk: '61',
    }
    // A maker added to a weak MPN makes it a strong key Match never searched.
    assert.strictEqual(confirmedSearched([confirmedMpn], weak), false)
    // Searched with an agreeing maker already: nothing new.
    assert.strictEqual(
      confirmedSearched(
        [confirmedMpn],
        [{ kind: 'mpn', mpn: '1N4148', manufacturer: 'Diodes Incorporated' }],
      ),
      true,
    )
    // A SKU with its supplier Match didn't search, and one it did.
    const sku = { kind: 'sku' as const, sku: 'RH-1', supplier: 'Reel House', supplier_pk: '62' }
    assert.strictEqual(confirmedSearched([sku], weak), false)
    assert.strictEqual(
      confirmedSearched([sku], [{ kind: 'sku', sku: 'rh-1', house_number: true }]),
      true,
    )
    // Nothing confirmed changes nothing.
    assert.strictEqual(confirmedSearched([], weak), true)
  })
})
