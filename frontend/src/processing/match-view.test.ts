import { describe, expect, it } from 'vitest'
import {
  validate,
  type MatchLotDto,
  type MatchMissingDto,
  type MatchOutcomeDto,
  type MatchPartCandidateDto,
} from '@invimport/contracts'
import { matchLot, matchOutcome, matchPart, matchQuestion } from '#/test/match'
import {
  contributionWords,
  identitySource,
  keyText,
  lotResult,
  lotRuns,
  matchSummary,
  missingWords,
  partCandidates,
  partName,
  presentWords,
} from './match-view'

const decided = (decision: 'new_part' | 'fill_gaps' | 'add_stock' | 'already_imported') =>
  matchOutcome({ basis: { kind: 'decision', decision } })

const IDENTIFY: MatchOutcomeDto = matchOutcome({
  basis: { kind: 'identify' },
  research: { stage: 'research', mode: 'identify' },
  images: { stage: 'images', mode: 'waiting' },
})
const CONTRIBUTION = { readable: false } as const

describe('keys and candidates', () => {
  it.each([
    [{ kind: 'mpn', mpn: 'LM358N', manufacturer: 'TI' } as const, 'LM358N + TI'],
    [{ kind: 'mpn', mpn: 'LM358N' } as const, 'LM358N'],
    [{ kind: 'type', type: 'LM358', manufacturer: 'TI' } as const, 'LM358 + TI'],
    [{ kind: 'nsn', nsn: '5962-01-234-5678' } as const, 'NSN 5962-01-234-5678'],
    [{ kind: 'ipn', ipn: 'IC-1' } as const, 'IPN IC-1'],
    [{ kind: 'sku', sku: 'H-12', supplier: 'Example' } as const, 'SKU H-12 + Example'],
    [{ kind: 'batch_code', batch_code: '2204' } as const, 'batch 2204'],
  ])('reads a key on one line: %o', (key, expected) => {
    expect(keyText(key)).toBe(expected)
  })

  it('names a Part by its IPN, else its name, and leaves other lots out', () => {
    const { ipn: _ipn, ...unnumbered } = matchPart().part
    const other = {
      kind: 'lot' as const,
      batch_id: matchLot().lot_id,
      batch_title: 'Drawer 3',
      lot_id: matchLot().lot_id,
      lot_label: 'Packet B',
      matched_by: matchPart().matched_by,
    }

    expect(partName(matchPart())).toBe('IC-1')
    expect(partName(matchPart({ part: unnumbered }))).toBe('LM358N')
    expect(partCandidates([other, matchPart()])).toEqual([matchPart()])
  })

  it('counts what a Part lacks, and lists what it has', () => {
    const parameter: MatchMissingDto = { kind: 'parameter', template: '7' }
    const all: MatchMissingDto[] = [
      parameter,
      { kind: 'datasheet' },
      { kind: 'part_image' },
      { kind: 'manufacturer_part' },
      { kind: 'supplier_part' },
    ]

    const part = (missing: MatchMissingDto[], has_image = true): MatchPartCandidateDto =>
      matchPart({ missing, part: { ...matchPart().part, has_image } })

    expect(missingWords(all)).toEqual([
      'missing datasheet',
      'missing image',
      'missing manufacturer Part',
      'missing supplier Part',
      'missing 1 parameter',
    ])
    expect(missingWords([])).toEqual([])
    expect(missingWords([parameter, parameter])).toEqual(['missing 2 parameters'])
    expect(presentWords(part([]))).toEqual(['image', 'manufacturer Part', 'datasheet'])
    expect(presentWords(part([], false))).toEqual(['manufacturer Part', 'datasheet'])
    expect(presentWords(part(all))).toEqual([])
    expect(presentWords({ ...part([]), company_parts_apply: false })).toEqual([
      'image',
      'datasheet',
    ])
  })
})

describe('lotResult', () => {
  const text = (lot: Partial<MatchLotDto>, question?: Parameters<typeof lotResult>[1]) =>
    lotResult(matchLot(lot), question).text

  it('says how the search stands', () => {
    expect(text({ state: 'searching' })).toBe('Searching…')
    expect(text({ state: 'unavailable' })).toBe('Couldn’t search')
    expect(text({ state: 'held' })).toBe('Held')
    expect(text({ state: 'identifying', outcome: IDENTIFY })).toBe('Identifying')
    expect(text({ state: 'clear' })).toBe('No match: new Part')
    expect(text({ state: 'clear', outcome: matchOutcome() })).toBe('No match: new Part')
  })

  it('says what its question asks', () => {
    const asks = (change: Parameters<typeof matchQuestion>[0]) =>
      text({ state: 'question' }, matchQuestion(change))

    expect(asks({ kind: 'contribution' })).toBe('Already imported?')
    expect(asks({ kind: 'unresolved' })).toBe('Not identified')
    expect(asks({ kind: 'target_lost' })).toBe('Its Part no longer matches')
    expect(asks({ kind: 'conflict' })).toBe('Research found another part')
    expect(asks({ candidates: [] })).toBe('Possible: another batch')
    expect(asks({})).toBe('Exact: IC-1')
    expect(asks({ candidates: [matchPart({ verdict: 'duplicate' })] })).toBe(
      'Already in stock? IC-1',
    )
    expect(asks({ candidates: [matchPart({ verdict: 'possible' })] })).toBe('Possible: IC-1')
  })

  it('marks each kind of result by its tone and glyph', () => {
    const mark = (lot: Partial<MatchLotDto>, question?: Parameters<typeof lotResult>[1]) => {
      const { glyph, tone } = lotResult(matchLot(lot), question)

      return `${tone} ${glyph}`
    }

    const decision = (value: Parameters<typeof decided>[0]) =>
      mark({ state: 'decided', outcome: decided(value) })

    expect(mark({ state: 'searching' })).toBe('outline …')
    expect(mark({ state: 'unavailable' })).toBe('bad !')
    expect(mark({ state: 'held' })).toBe('outline ⏸')
    expect(mark({ state: 'clear' })).toBe('info ＋')
    expect(mark({ state: 'question' }, matchQuestion())).toBe('warn ?')
    expect(mark({ state: 'question' }, matchQuestion({ kind: 'contribution' }))).toBe('bad !')
    expect(mark({ state: 'question' }, matchQuestion({ kind: 'target_lost' }))).toBe('warn !')
    expect(mark({ state: 'question' }, matchQuestion({ kind: 'unresolved' }))).toBe('warn ?')
    expect(mark({ state: 'question' }, matchQuestion({ kind: 'conflict' }))).toBe('warn ?')
    expect(mark({ state: 'question' }, matchQuestion({ candidates: [] }))).toBe('warn ?')
    expect(mark({ state: 'identifying', outcome: IDENTIFY })).toBe('outline …')
    expect(
      mark(
        { state: 'question' },
        matchQuestion({ candidates: [matchPart({ verdict: 'possible' })] }),
      ),
    ).toBe('warn ?')
    expect(
      mark(
        { state: 'question' },
        matchQuestion({ candidates: [matchPart({ verdict: 'duplicate' })] }),
      ),
    ).toBe('bad !')
    expect(decision('add_stock')).toBe('ok ✓')
    expect(decision('fill_gaps')).toBe('ok ✓')
    expect(decision('new_part')).toBe('info ＋')
    expect(decision('already_imported')).toBe('neutral –')
  })

  it('works out what is asked from the lot when the question isn’t read', () => {
    expect(text({ state: 'question', candidates: [matchPart()] })).toBe('Exact: IC-1')
    expect(text({ state: 'question', contribution: CONTRIBUTION })).toBe('Already imported?')
  })

  it('says what it was decided as, by the Part’s own number when it can', () => {
    const result = (outcome: MatchOutcomeDto, lot: Partial<MatchLotDto> = {}) =>
      text({ state: 'decided', outcome, ...lot })

    const target = { part_pk: '144', name: 'LM358N' }

    expect(result(decided('new_part'))).toBe('New Part')
    expect(result(decided('already_imported'))).toBe('Already imported')
    expect(result(decided('add_stock'))).toBe('Add stock to an existing Part')
    expect(result(decided('add_stock'), { target })).toBe('Add stock to LM358N')
    expect(result(decided('fill_gaps'), { target, candidates: [matchPart()] })).toBe(
      'Fill what’s missing: IC-1',
    )
  })
})

describe('lotRuns', () => {
  const runs = (lot: Partial<MatchLotDto>, question?: Parameters<typeof lotRuns>[1]) =>
    lotRuns(matchLot(lot), question)

  it('says what waits, and for whom', () => {
    expect(runs({ state: 'question', waits: ['research', 'images'] }, matchQuestion())).toBe(
      'Research and Images wait for you',
    )
    expect(runs({ state: 'searching', waits: ['research'] })).toBe('Research waits for the search')
    expect(runs({ state: 'searching', waits: ['images'] })).toBe('Images waits for the search')
    expect(runs({ state: 'searching' })).toBe('Waits for the search')
  })

  it('runs nothing while held, unreachable or perhaps already imported', () => {
    const waits: MatchLotDto['waits'] = ['research', 'images']

    expect(runs({ state: 'held', waits })).toBe('Nothing runs while it is held')
    expect(runs({ state: 'unavailable', waits })).toMatch(/^Couldn’t search InvenTree/)
    expect(runs({ state: 'question', waits }, matchQuestion({ kind: 'contribution' }))).toBe(
      'Nothing runs until you answer',
    )
    expect(runs({ state: 'question', waits, contribution: CONTRIBUTION })).toBe(
      'Nothing runs until you answer',
    )
    expect(runs({ state: 'decided', outcome: decided('already_imported') })).toBe(
      'Nothing runs: the lot is left out',
    )
  })

  it('says each stage’s mode once settled', () => {
    const modes = (research: object, images: object) =>
      runs({
        state: 'decided',
        outcome: matchOutcome({
          basis: { kind: 'decision', decision: 'fill_gaps' },
          research: { stage: 'research', ...research },
          images: { stage: 'images', ...images },
        } as Partial<MatchOutcomeDto>),
      })

    expect(runs({ state: 'clear', outcome: matchOutcome() })).toBe('Research and Images in full')
    expect(modes({ mode: 'skipped' }, { mode: 'stock', part_image: false })).toBe(
      'Research skipped · stock photo',
    )
    expect(
      modes(
        { mode: 'gaps', fields: ['datasheet', 'parameters'] },
        { mode: 'stock', part_image: true },
      ),
    ).toBe('Research: datasheet and parameters only · stock photo and Part image')
    expect(modes({ mode: 'full' }, { mode: 'skipped' })).toBe('Research in full · Images skipped')
    expect(runs({ state: 'identifying', outcome: IDENTIFY, waits: ['images'] })).toBe(
      'Research identifying · Images waits',
    )
    expect(runs({ state: 'clear' })).toBe('')
  })
})

describe('matchSummary', () => {
  it('counts each lot once, by its state or what it was decided as', () => {
    const lots = [
      matchLot({ state: 'question', outcome: decided('add_stock') }),
      matchLot({ state: 'searching' }),
      matchLot({ state: 'unavailable' }),
      matchLot({ state: 'clear', outcome: matchOutcome() }),
      matchLot({ state: 'decided', outcome: decided('new_part') }),
      matchLot({ state: 'decided', outcome: decided('add_stock') }),
      matchLot({ state: 'decided', outcome: decided('fill_gaps') }),
      matchLot({ state: 'decided', outcome: decided('already_imported') }),
      matchLot({ state: 'held' }),
    ]

    expect(matchSummary(lots)).toEqual({
      needYou: 1,
      existing: 2,
      fresh: 2,
      searching: 1,
      unavailable: 1,
    })
  })
})

describe('where things came from', () => {
  it('tells an earlier approval, and its stock only to one who may read it', () => {
    const hit = {
      readable: true,
      run_id: matchLot().lot_id,
      batch_id: matchLot().lot_id,
      stock: 'deleted',
    } as const
    validate('MatchLot', matchLot({ contribution: hit }))

    expect(contributionWords(hit)).toContain('Its stock was later deleted.')
    expect(contributionWords(CONTRIBUTION)).toBe('This lot’s contribution was already approved.')
  })

  it('says whose identity Match searched with', () => {
    expect(identitySource(undefined)).toBeUndefined()
    expect(identitySource(matchLot())).toBe('from Examine’s reading')
    expect(identitySource(matchLot({ identity: { kind: 'operator', revision: '1' } }))).toBe(
      'from the identifiers you confirmed',
    )
  })
})
