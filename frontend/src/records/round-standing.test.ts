import { describe, expect, it } from 'vitest'
import { validate, type LotRoundDto, type PlannedRoundDto } from '@invimport/contracts'
import {
  VISHAY,
  confirmedTolerance,
  holdings,
  makerPart,
  partRecord,
  type PartChange,
} from '#/test/existing-part'
import { testId } from '@invimport/contracts/testing'
import { changeStanding, companyPartFound, parameterFound, type Found } from './change-standing'
import { fillRound, unconfirmedRound } from './round-standing'

const ROUND = { round_number: '2', run_id: testId('e', 2) }
const ADDED: LotRoundDto = { ...ROUND, outcome: 'made', live: true, stock_item: '60' }
/** A round that has the lot and hasn't added it. */
const HAS: LotRoundDto = { ...ROUND, outcome: 'waiting', live: true }

const planned = (facts: Partial<PlannedRoundDto>): PlannedRoundDto => ({
  ...ROUND,
  outcome: 'not_made',
  planned: '1%',
  ...facts,
})

const [row] = holdings().parameters!.rows
const change = confirmedTolerance()

const has = (data?: string): Found =>
  parameterFound(change.confirmed!, data === undefined ? [] : [{ ...row, data }], '211', 'RES-0144')

const value = (facts: Partial<PlannedRoundDto> | null, found: Found, claim?: LotRoundDto) => {
  const item = { ...change, ...(facts ? { last_planned: planned(facts) } : {}) }
  validate('BatchRecord', partRecord([{ ...item, ...(claim ? { claimed_by: claim } : {}) }]))
  const { tone, pill, text, ...rest } = changeStanding(item, true, found, claim)
  return { shown: [tone, pill, text], rest }
}

type Row = [string, Partial<PlannedRoundDto> | null, Found, LotRoundDto | undefined, unknown[]]

describe('a changed value, by what a round did with it', () => {
  it.each<Row>([
    [
      'not known',
      { outcome: 'unknown' },
      has('5%'),
      HAS,
      [
        'warn',
        'Not known in round 2',
        'It isn’t known yet whether round 2 set 1%. That round shows what can settle it.',
      ],
    ],
    [
      'waiting',
      { outcome: 'waiting' },
      has('5%'),
      HAS,
      ['neutral', 'Waiting in round 2', 'Round 2 can still set 1%.'],
    ],
    [
      'refused',
      { rejected: true, refused_fields: ['data'] },
      has('5%'),
      undefined,
      [
        'warn',
        'Not changed in round 2',
        'InvenTree refused 1%. Confirm another value, or prepare again if you fixed it there.',
      ],
    ],
    [
      'refused, and the lot added',
      { rejected: true },
      has('5%'),
      ADDED,
      [
        'warn',
        'Not changed in round 2',
        'InvenTree refused 1%, and this lot is already added. Change it on the Part in InvenTree.',
      ],
    ],
    [
      // The round may still give the lot back, so InvenTree isn't yet the way on.
      'refused, and the lot still in its round',
      { rejected: true },
      has('5%'),
      HAS,
      ['warn', 'Not changed in round 2', 'InvenTree refused 1%, and round 2 has this lot.'],
    ],
    [
      'said not made',
      { conflict: 'create_not_made' },
      has('5%'),
      undefined,
      ['warn', 'Not changed in round 2', 'You said nothing was made. Prepare again to set 1%.'],
    ],
    [
      'locked then, and not now',
      { conflict: 'part_locked' },
      has('5%'),
      undefined,
      ['warn', 'Not changed in round 2', 'The Part was locked. Prepare again.'],
    ],
    [
      'moved then and now',
      { conflict: 'existing_value_changed', existing_record: { pk: '3001', value: '10%' } },
      has('10%'),
      undefined,
      [
        'warn',
        'Not changed in round 2',
        'InvenTree had 10% by then. InvenTree now has 10%, not the 5% this was confirmed over. Confirm it again or clear it before approving.',
      ],
    ],
    [
      'moved then and back now',
      { conflict: 'existing_value_changed', existing_record: { pk: '3001', value: '10%' } },
      has('5%'),
      undefined,
      [
        'warn',
        'Not changed in round 2',
        'InvenTree had 10% by then. Preparing checks InvenTree again.',
      ],
    ],
    [
      'ruled out',
      { ruled_out_by: { kind: 'create_part', rejected: true } },
      has('5%'),
      undefined,
      [
        'warn',
        'Not changed in round 2',
        'Its Part wasn’t made: InvenTree refused it. Preparing again sends this too, once what it needs can be made.',
      ],
    ],
    [
      'kept as found',
      { outcome: 'kept' },
      has('5%'),
      undefined,
      [
        'warn',
        'Kept as found in round 2',
        'The next round sends 1% again while InvenTree doesn’t have it. Clear it if you don’t want that.',
      ],
    ],
    [
      'kept as found, and the lot added',
      { outcome: 'kept' },
      has('5%'),
      ADDED,
      ['neutral', 'Kept as found in round 2', null],
    ],
    [
      'never planned, and the lot added',
      null,
      has('5%'),
      ADDED,
      [
        'warn',
        'Can’t be sent from this lot',
        'Round 2 already added this lot. Change it on the Part in InvenTree.',
      ],
    ],
    [
      'never planned, and the lot in a round',
      null,
      has('5%'),
      HAS,
      [
        'warn',
        'Can’t be sent from this lot',
        'Round 2 has this lot, so nothing more can be sent from it now.',
      ],
    ],
    ['made and there', { outcome: 'made' }, has('1%'), ADDED, ['ok', 'Changed in round 2', null]],
    [
      'made, and put back',
      { outcome: 'made' },
      has('5%'),
      undefined,
      [
        'warn',
        'Undone in InvenTree',
        'Round 2 set 1%. InvenTree now has 5%. Confirm 1% again, or clear it.',
      ],
    ],
    [
      'made, and changed to another',
      { outcome: 'made' },
      has('10%'),
      undefined,
      [
        'warn',
        'Undone in InvenTree',
        'Round 2 set 1%. InvenTree now has 10%. Confirm 1% again, or clear it.',
      ],
    ],
    [
      // Its field is off with no parameter to confirm over, so only Clear is offered.
      'made, and its parameter gone',
      { outcome: 'gone' },
      has(),
      undefined,
      [
        'warn',
        'Undone in InvenTree',
        'Round 2 set 1%, and InvenTree no longer has it. Clear it before approving.',
      ],
    ],
    [
      'made and undone, and the lot added',
      { outcome: 'made' },
      has('5%'),
      ADDED,
      [
        'warn',
        'Undone in InvenTree',
        'Round 2 set 1%. InvenTree now has 5%. Change it on the Part in InvenTree.',
      ],
    ],
    [
      'deleted since, and put there by hand',
      { outcome: 'gone' },
      has('1%'),
      undefined,
      ['neutral', 'InvenTree has this already', 'Nothing is left to do here.'],
    ],
    [
      'made, while InvenTree is read',
      { outcome: 'made' },
      { kind: 'reading' },
      undefined,
      ['neutral', 'Confirmed; checking InvenTree', null],
    ],
    [
      'made, where the read failed',
      { outcome: 'made' },
      { kind: 'unchecked' },
      undefined,
      ['warn', 'Confirmed; not checked here', 'Preparing checks InvenTree again.'],
    ],
    [
      'made for an added lot, where the read failed',
      { outcome: 'made' },
      { kind: 'unchecked' },
      ADDED,
      ['warn', 'Confirmed; not checked here', null],
    ],
    [
      'refused, where the read failed',
      { rejected: true },
      { kind: 'unchecked' },
      undefined,
      [
        'warn',
        'Not changed in round 2',
        'InvenTree refused 1%. Prepare again if you fixed it there.',
      ],
    ],
    [
      'confirmed again since',
      { outcome: 'made', confirmed_since: true },
      has('5%'),
      undefined,
      ['ok', 'Confirmed', change.detail],
    ],
    [
      'planned with another value',
      { rejected: true, planned: '2%' },
      has('5%'),
      undefined,
      ['ok', 'Confirmed', change.detail],
    ],
  ])('%s', (_name, facts, found, claim, shown) => {
    expect(value(facts, found, claim).shown).toEqual(shown)
  })

  it('stopped by the Part’s own setting asks for that until InvenTree shows it changed', () => {
    const locked = { conflict: 'part_locked' } as const
    const unlock = 'The Part was locked. Unlock the Part in InvenTree, then prepare again.'
    expect(value(locked, { kind: 'blocked' }).shown[2]).toBe(unlock)
    expect(value(locked, { kind: 'reading' }).shown[2]).toBe(unlock)
    expect(value(locked, { kind: 'unchecked' }).shown[2]).toBe(unlock)
  })

  it('ruled out by another record says the same as the round’s page', () => {
    const by = (reason: object) =>
      value({ ruled_out_by: { kind: 'create_manufacturer', ...reason } }, has('5%')).shown[2]

    expect(by({ rejected: true })).toMatch(
      /Preparing again sends this too, once what it needs can be made\.$/,
    )
    expect(by({ conflict: 'record_kept_as_found' })).toMatch(
      /Check the record it needs in Review, then prepare again\.$/,
    )
  })

  it('can be confirmed again, unchanged, only when undone and its lot can be approved', () => {
    expect(value({ outcome: 'made' }, has('5%')).rest).toMatchObject({ moved: true, again: true })
    for (const { rest } of [
      value({ outcome: 'made' }, has('5%'), ADDED),
      value({ outcome: 'made' }, has('1%')),
      value({ outcome: 'made' }, has()),
      value({ rejected: true }, has('5%')),
    ]) {
      expect(rest).not.toHaveProperty('again')
    }
  })
})

describe('an added company part', () => {
  const rows = holdings().manufacturer_parts!.rows

  const maker = (
    facts: Partial<PlannedRoundDto>,
    list: typeof rows,
    role: 'maker' | 'supplier',
  ) => {
    const kind = role === 'maker' ? 'manufacturer_part' : 'supplier_part'
    const item: PartChange = makerPart({
      kind,
      state: 'ready',
      chosen: { company: VISHAY, number: 'CRCW-22K' },
      last_planned: planned({ planned: 'CRCW-22K', ...facts }),
    })
    const side = role === 'maker' ? 'manufacturer' : 'supplier'
    const found = companyPartFound({ pk: '601' }, 'CRCW-22K', list, side, 'RES-0144')
    return changeStanding(item, true, found)
  }

  it('that is gone can be added again, unless the company has another there', () => {
    expect(maker({ outcome: 'gone' }, [], 'maker')).toMatchObject({
      pill: 'Undone in InvenTree',
      text: 'Round 2 added CRCW-22K, and InvenTree no longer has it. Confirm it again, or clear it.',
      again: true,
    })
    const other = maker({ outcome: 'gone' }, rows, 'supplier')
    expect(other.text).toBe(
      'Round 2 added CRCW-22K. RES-0144 already has CRCW-10K from Vishay, and approval never adds another from the same company. Clear this before approving.',
    )
    expect(other).not.toHaveProperty('again')
  })

  it('InvenTree has reads as added, and a refused one asks for another', () => {
    const held = [{ ...rows[0], number: 'CRCW-22K' }]
    expect(maker({ outcome: 'made' }, held, 'supplier').pill).toBe('Added in round 2')
    expect(maker({ rejected: true }, [], 'supplier')).toMatchObject({
      pill: 'Not added in round 2',
      text: 'InvenTree refused CRCW-22K. Choose another, or prepare again if you fixed it there.',
    })
    expect(maker({ conflict: 'company_role_missing' }, [], 'supplier').text).toBe(
      'The company was no longer a supplier. Choose another company, or prepare again if you fixed it there.',
    )
  })
})

describe('a fill, whose section doesn’t read InvenTree', () => {
  type Fill = Parameters<typeof fillRound>[0]
  const own = { lot_id: testId('b', 1), part_pk: '144', template_pk: '201' }
  const confirmed = { value: 'SOT-23', source: { kind: 'operator' as const } }

  const fill = (facts: Partial<PlannedRoundDto> | null, more: Partial<Fill> = {}) =>
    fillRound({
      kind: 'parameter',
      label: 'Package',
      state: 'ready',
      detail: 'Check again or clear the confirmation.',
      ...own,
      confirmed,
      ...(facts ? { last_planned: planned({ planned: 'SOT-23', ...facts }) } : {}),
      ...more,
    })

  const file = (
    kind: 'part_image' | 'datasheet',
    facts: Partial<PlannedRoundDto> | null,
    more = {},
  ) =>
    fillRound({
      kind,
      label: 'File',
      state: 'ready',
      detail: '',
      ...(facts ? { last_planned: { ...ROUND, outcome: 'not_made', ...facts } } : {}),
      ...more,
    })

  it('says nothing of a round that never planned it', () => {
    expect(fill(null)).toBeNull()
    expect(file('part_image', null)).toBeNull()
  })

  it('reads as filled, and says what to do if it was taken out', () => {
    expect(fill({ outcome: 'made' })).toMatchObject({
      tone: 'ok',
      pill: 'Filled in round 2',
      text: 'Round 2 set SOT-23. If it’s been taken out in InvenTree since, confirm it again.',
      again: true,
    })
    const recheck = fill({ outcome: 'made' }, { state: 'needs_recheck' })
    expect(recheck?.text).toMatch(/since, check Match again, then confirm it again\.$/)
    expect(recheck).not.toHaveProperty('again')
    expect(fill({ outcome: 'made' }, { claimed_by: HAS })).toMatchObject({ tone: 'ok', text: null })
    const added = fill({ outcome: 'made' }, { claimed_by: ADDED })
    expect(added?.text).toMatch(/since, change it on the Part there\.$/)
    expect(added).not.toHaveProperty('again')
  })

  it('that was deleted, or refused, gives only a way that is open', () => {
    expect(fill({ outcome: 'gone' })).toMatchObject({
      pill: 'Undone in InvenTree',
      text: 'Round 2 set SOT-23, and InvenTree no longer has it. Confirm it again, or clear it.',
      again: true,
    })
    expect(fill({ outcome: 'gone' }, { state: 'needs_recheck' })?.text).toMatch(
      /no longer has it\. Check Match again, then confirm it again\.$/,
    )
    expect(fill({ rejected: true })?.text).toBe(
      'InvenTree refused SOT-23. Confirm another value, or prepare again if you fixed it there.',
    )
    expect(fill({ rejected: true }, { state: 'needs_recheck' })?.text).toBe(
      'InvenTree refused SOT-23. Check again or clear the confirmation.',
    )
  })

  it('of a file names the file, and never this lot', () => {
    expect(file('part_image', { outcome: 'made' })).toMatchObject({
      tone: 'ok',
      pill: 'Set in round 2',
      text: null,
    })
    expect(file('part_image', { outcome: 'gone' })?.text).toBe(
      'Round 2 set the image, and InvenTree no longer has it. The next round sets it again.',
    )
    expect(file('datasheet', { outcome: 'gone' })?.text).toBe(
      'Round 2 added the datasheet, and InvenTree no longer has it. The next round adds it again unless the Part has another by then.',
    )
    expect(file('datasheet', { rejected: true })?.text).toBe(
      'InvenTree refused the datasheet. Prepare again if you fixed it there.',
    )
    expect(file('part_image', { outcome: 'kept' })).toMatchObject({ tone: 'neutral' })
    expect(file('datasheet', { outcome: 'kept' })?.text).toBeNull()
    expect(file('part_image', { rejected: true }, { claimed_by: ADDED })?.text).toBe(
      'InvenTree refused the image, and every lot it could go with is in a round already. Change it on the Part in InvenTree.',
    )
    // A round may still give one of its lots back, so nothing is asked of InvenTree yet.
    expect(file('part_image', { rejected: true }, { claimed_by: HAS })?.text).toBe(
      'InvenTree refused the image, and every lot it could go with is in a round already.',
    )
    expect(file('datasheet', { outcome: 'gone' }, { claimed_by: HAS })?.text).toBe(
      'Round 2 added the datasheet, and InvenTree no longer has it.',
    )
    expect(file('part_image', null, { claimed_by: HAS })?.text).toBe(
      'Every lot it could go with is in a round already.',
    )
    expect(file('part_image', null, { claimed_by: ADDED })).toMatchObject({
      pill: 'Can’t be sent now',
      text: 'Every lot it could go with is in a round already. Change it on the Part in InvenTree.',
    })
  })
})

it('a change nobody confirmed says only that its lot can send nothing', () => {
  expect(unconfirmedRound(undefined, 'parameter')).toBeNull()
  expect(unconfirmedRound(ADDED, 'supplier_part')?.pill).toBe('Can’t be sent from this lot')
})
