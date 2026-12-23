import { assert, describe, test } from 'vitest'
import type {
  MatchContributionHitDto,
  MatchOutcomeDto,
  MatchPartCandidateDto,
} from '@invimport/contracts'
import { targetDisagreement, validationFindings } from '#/processing/match/validation.service.ts'

describe('validation.service', () => {
  const LOT_ID = '00000000-0000-4000-8000-000000000001'

  const decidedOutcome = (decision: 'new_part' | 'add_stock' | 'fill_gaps'): MatchOutcomeDto => ({
    schema_version: 'bench-intake-match-outcome/1',
    lot_id: LOT_ID,
    revision: '1',
    basis: { kind: 'decision', decision },
    research: { stage: 'research', mode: 'full' },
    images: { stage: 'images', mode: 'full' },
  })

  const clearOutcome: MatchOutcomeDto = {
    schema_version: 'bench-intake-match-outcome/1',
    lot_id: LOT_ID,
    revision: '1',
    basis: { kind: 'clear' },
    research: { stage: 'research', mode: 'full' },
    images: { stage: 'images', mode: 'full' },
  }

  const partCandidate = (
    pk: string,
    opts: { ipn?: string | null; name?: string; stock?: { pk: string; quantity: string }[] } = {},
  ): MatchPartCandidateDto => ({
    kind: 'part',
    part: {
      pk,
      name: opts.name ?? `Part ${pk}`,
      ...(opts.ipn === null ? {} : { ipn: opts.ipn ?? `IPN-${pk}` }),
      has_image: false,
    },
    stock: (opts.stock ?? []).map((item) => ({
      pk: item.pk,
      quantity: item.quantity,
      location_pk: '10',
      location_name: 'Shelf A',
      batch: 'B1',
    })),
    matched_by: [{ reason: 'mpn_only', key: { kind: 'mpn', mpn: `MPN-${pk}` } }],
    verdict: 'exact',
    missing: [],
    parameters_known: true,
  })

  test('reports contribution hits alongside chosen-part and search findings', () => {
    const hit: MatchContributionHitDto = {
      readable: true,
      batch_id: '00000000-0000-4000-8000-000000000010',
      run_id: '00000000-0000-4000-8000-000000000011',
      stock: 'created',
    }
    const found = validationFindings(
      { outcome: decidedOutcome('add_stock'), targetPartPk: '144', covered: new Map() },
      {
        candidates: 'not_searched',
        contribution: hit,
        chosenPart: { pk: '144', has_image: false },
      },
    )
    assert.deepEqual(found, [{ kind: 'contribution', hit }])

    const missing = validationFindings(
      { outcome: decidedOutcome('add_stock'), targetPartPk: '144', covered: new Map() },
      { candidates: 'not_searched', contribution: undefined, chosenPart: 'not_found' },
    )
    assert.deepEqual(missing, [{ kind: 'target_not_found', part_pk: '144' }])

    const unavailable = validationFindings(
      { outcome: decidedOutcome('add_stock'), targetPartPk: '144', covered: new Map() },
      { candidates: 'not_searched', contribution: undefined, chosenPart: 'unavailable' },
    )
    assert.deepEqual(unavailable, [{ kind: 'unavailable' }])
  })

  test('handles unavailable and unsearchable searches, allowing new_part without a search', () => {
    assert.deepEqual(
      validationFindings(
        { outcome: clearOutcome, targetPartPk: null, covered: new Map() },
        { candidates: 'unavailable', contribution: undefined },
      ),
      [{ kind: 'unavailable' }],
    )

    assert.deepEqual(
      validationFindings(
        { outcome: decidedOutcome('new_part'), targetPartPk: null, covered: new Map() },
        { candidates: 'not_searched', contribution: undefined },
      ),
      [],
    )

    assert.deepEqual(
      validationFindings(
        { outcome: clearOutcome, targetPartPk: null, covered: new Map() },
        { candidates: 'not_searched', contribution: undefined },
      ),
      [{ kind: 'unsearchable' }],
    )
  })

  test('flags uncovered parts, new or quantity-changed stock, and missing target part', () => {
    const covered = new Map([
      [
        '144',
        {
          stock: new Map<string, string | undefined>([
            ['10', '5'],
            ['11', '2'],
            ['12', undefined],
          ]),
        },
      ],
    ])
    const candidates: MatchPartCandidateDto[] = [
      partCandidate('144', {
        stock: [
          { pk: '10', quantity: '5' },
          { pk: '11', quantity: '3' },
          { pk: '12', quantity: '99' },
          { pk: '13', quantity: '1' },
        ],
      }),
      partCandidate('200', { ipn: null, name: 'Fallback Name' }),
      partCandidate('201', { ipn: 'IPN-201', name: 'Ignored Name' }),
    ]

    assert.deepEqual(
      validationFindings(
        { outcome: decidedOutcome('add_stock'), targetPartPk: '999', covered },
        { candidates, contribution: undefined },
      ),
      [
        { kind: 'stock_not_covered', part_pk: '144', stock_pk: '11' },
        { kind: 'stock_not_covered', part_pk: '144', stock_pk: '13' },
        { kind: 'part_not_covered', part_pk: '200', name: 'Fallback Name' },
        { kind: 'part_not_covered', part_pk: '201', name: 'IPN-201' },
        { kind: 'target_not_found', part_pk: '999' },
      ],
    )
  })

  test('targetDisagreement names the prior Part when declining a prior draft', () => {
    assert.match(
      targetDisagreement({ kind: 'new_part' }, { kind: 'prior', pk: '144' }),
      /InvenTree Part 144/,
    )
    assert.match(
      targetDisagreement({ kind: 'existing', pk: '144' }, { kind: 'existing', pk: '200' }),
      /Decide again in the Match step/,
    )
  })
})
