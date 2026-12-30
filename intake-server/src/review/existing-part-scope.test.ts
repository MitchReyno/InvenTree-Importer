import { testId } from '@invimport/contracts/testing'
import { validate, type BoughtAsDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { DRAFTS, draftBindings } from '#test/support/catalogue-plan.ts'
import { SUPPLIER, supplierBinding } from '#test/support/new-supplier.ts'
import type { CompanyBinding } from '#/execution/effects/effects-plan.ts'
import { NOTHING_MADE } from './earlier-rounds.service.ts'
import type { ChangeFacts, CompanyChoice, LotPartChanges } from './existing-part-choices.ts'
import {
  existingPartScope,
  parameterChoiceIssue,
  parameterStateIssues,
  undoneIssue,
  undoneValue,
  type LotChanges,
  type LotFill,
} from './existing-part-scope.ts'

const LOTS = [testId('a', 1), testId('a', 2)]
const SUBJECTS = [testId('a', 11), testId('a', 12)]
const LONG = 'W'.repeat(256)

const value = (
  template: string,
  data: string,
  old = '10 kΩ',
): LotPartChanges['parameters'][number] => ({
  template_pk: template,
  value: data,
  expected: { row_pk: `55${template}`, data: old },
})
const maker = (number = 'MPN-1', company: CompanyChoice['company'] = { pk: '71' }) =>
  ({ role: 'manufacturer', company, name: 'Acme', number }) as const
const supplier = (number = 'SKU-1', company: CompanyChoice['company'] = { pk: '72' }) =>
  ({ role: 'supplier', company, name: 'Mouser', number }) as const

type CompanyFact = Partial<ChangeFacts['companies'][number]>

interface Lot {
  parameters?: LotPartChanges['parameters']
  companies?: CompanyChoice[]
  /** Each parameter's state in order, `expected` unless given. */
  states?: ChangeFacts['parameters'][number]['state'][]
  /** Each company's fact in order, `absent` unless given. */
  found?: CompanyFact[]
}

/** The lots' changes to Part 144, read as given. */
function lots(...given: Lot[]): LotChanges[] {
  return given.map(({ parameters = [], companies = [], states = [], found = [] }, index) => ({
    lotId: LOTS[index]!,
    partSubjectId: SUBJECTS[index]!,
    changes: { part_pk: '144', parameters, companies },
    facts: {
      parameters: parameters.map(({ template_pk }, at) => ({
        template: template_pk,
        state: states[at] ?? 'expected',
      })),
      companies: companies.map(({ role }, at) => ({
        role,
        state: 'absent',
        row: null,
        number: null,
        ...found[at],
      })),
    },
  }))
}

function scope(
  changes: LotChanges[],
  fills: LotFill[] = [],
  priors = {},
  companies: CompanyBinding[] = [],
) {
  const drafts = [...draftBindings({ priors }).values(), ...companies]
  const planned = existingPartScope(changes, fills, drafts, nameOf)
  for (const item of planned.issues) {
    validate('ManualIssue', item)
  }
  return { ...planned, codes: planned.issues.map(({ code, lot_id }) => [code, lot_id]) }
}

/** The batch has read two templates: Tolerance, and one named as long as InvenTree allows. */
const nameOf = (pk: string) => ({ '12': 'Tolerance', '15': 'N'.repeat(100) })[pk]

describe('existing-part-scope', () => {
  test('what an earlier round made and InvenTree lost waits to be confirmed again', () => {
    const [lot] = lots({ parameters: [value('12', '4.7 kΩ')], companies: [maker(), supplier()] })
    const made = (confirmedSince: boolean) => {
      const round = { runId: testId('b', 1), round: '2', confirmedSince }
      return { ...NOTHING_MADE, parameter: () => round, company: () => round }
    }

    const undone = scope([{ ...lot!, made: made(false) }])
    assert.isEmpty(undone.changes)
    assert.deepEqual(undone.codes, Array(3).fill(['made_change_undone', LOTS[0]]))
    const said = undone.issues.map(({ message }) => message).join()
    for (const part of [
      'Round 2',
      '“4.7 kΩ” for Tolerance',
      'manufacturer part “MPN-1”',
      '“SKU-1”',
    ]) {
      assert.include(said, part)
    }

    const again = scope([{ ...lot!, made: made(true) }])
    assert.isEmpty(again.issues)
    assert.lengthOf(again.changes, 3)
  })

  test('a change an earlier round made that InvenTree still has is done, and raises nothing', () => {
    const [lot] = lots({
      parameters: [value('12', '4.7 kΩ')],
      companies: [supplier()],
      states: ['held'],
      found: [{ state: 'held', row: '900', number: 'SKU-1' }],
    })
    const round = { runId: testId('b', 1), round: '1', confirmedSince: false }
    const made = { ...NOTHING_MADE, parameter: () => round, company: () => round }
    const { changes, issues } = scope([{ ...lot!, made }])
    assert.isEmpty(changes)
    assert.isEmpty(issues)
  })

  test('undone changes of one lot are named once, with how many more', () => {
    const made = { runId: testId('b', 1), round: '1', confirmedSince: false }
    assert.isEmpty(undoneIssue(LOTS[0]!, []))
    const [first] = undoneIssue(LOTS[0]!, [
      { name: '“1%”', made },
      { name: '“2 W”', made },
    ])
    assert.include(first!.message, '“1%”')
    assert.include(first!.message, '1 more')
    assert.match(first!.message, /Confirm them again in Records, or clear them\.$/)
    const [fill] = undoneIssue(LOTS[0]!, [{ name: '“1%”', made }], true)
    assert.match(fill!.message, /or clear it\. If it isn’t offered, check Match again\.$/)

    const name = undoneValue('9'.repeat(256), '15', nameOf)
    const longest = { name, made: { ...made, round: '100' } }
    for (const offered of [false, true]) {
      const [issue] = undoneIssue(LOTS[0]!, Array(32).fill(longest), offered)
      validate('ManualIssue', issue)
    }
  })

  test('a lot’s value and company parts are planned with what they expect', () => {
    const { changes, issues } = scope(
      lots({ parameters: [value('12', '4.7 kΩ')], companies: [maker(), supplier()] }),
    )
    const target = { partSubjectId: SUBJECTS[0]!, part: '144' }
    const added = {
      ...target,
      kind: 'add_manufacturer_part',
      company: { pk: '71' },
      mpn: 'MPN-1',
      expected: { row: null },
    } as const

    assert.isEmpty(issues)
    assert.deepEqual(changes, [
      {
        ...target,
        kind: 'parameter_change',
        template: '12',
        value: '4.7 kΩ',
        expected: { row: '5512', data: '10 kΩ' },
      },
      added,
      {
        ...target,
        kind: 'add_supplier_part',
        supplier: '72',
        sku: 'SKU-1',
        manufacturerPart: { operationKey: existingPartChangeKey(added) },
        expected: { row: null },
      },
    ])
  })

  test('a lot’s manufacturer part is the one InvenTree has, or the step that adds it', () => {
    const held = { state: 'held', row: '3001', number: 'MPN-1', datasheet: 'present' } as const
    const [had] = scope(lots({ companies: [maker()], found: [held] })).makers
    assert.deepEqual(had, {
      lotId: LOTS[0]!,
      partSubjectId: SUBJECTS[0]!,
      part: '144',
      manufacturerPart: { pk: '3001' },
      datasheet: 'present',
    })
    const { datasheet: _unread, ...notRead } = held
    const unread = scope(lots({ companies: [maker()], found: [notRead] })).makers
    assert.strictEqual(unread[0]!.datasheet, 'unknown')

    const adds = scope(lots({ companies: [maker(), supplier()] }))
    const key = existingPartChangeKey(adds.changes[0]!)
    assert.deepEqual(
      adds.makers.map(({ manufacturerPart, datasheet }) => [manufacturerPart, datasheet]),
      [[{ operationKey: key }, 'absent']],
    )
    const refused = lots({ companies: [maker()], found: [{ state: 'other', row: '9' }] })
    assert.isEmpty(scope(refused).makers)
  })

  test('what InvenTree already holds plans nothing, and a supplier part names its row', () => {
    const held = { state: 'held', row: '3001', number: 'MPN-1' } as const
    const both = lots({
      parameters: [value('12', '4.7 kΩ')],
      states: ['held'],
      companies: [maker(), supplier()],
      found: [held, { ...held, number: 'SKU-1' }],
    })
    const { changes: none, issues } = scope(both)
    assert.isEmpty([...none, ...issues])

    const { changes } = scope(lots({ companies: [maker(), supplier()], found: [held] }))
    assert.deepEqual(
      changes.map((change) => 'manufacturerPart' in change && change.manufacturerPart),
      [{ pk: '3001' }],
    )
  })

  test('a drafted maker is named by its draft, made already or not', () => {
    const drafted = maker('MPN-1', { draft_id: DRAFTS.acme.draftId })
    const prior = { runId: testId('b', 1), intentId: testId('b', 2), pk: '71' }
    for (const priors of [{}, { acme: prior }]) {
      const { changes } = scope(lots({ companies: [drafted] }), [], priors)
      assert.deepEqual(
        changes.map((change) => 'company' in change && change.company),
        [{ draftId: DRAFTS.acme.draftId }],
      )
    }
    // Once made, it is the company another lot chose from InvenTree.
    const lotsOfOne = lots({ companies: [drafted] }, { companies: [maker()] })
    assert.lengthOf(scope(lotsOfOne, [], { acme: prior }).changes, 1)
    assert.lengthOf(scope(lotsOfOne).changes, 2)
  })

  test('a new supplier is named by its draft, with the manufacturer part it is of', () => {
    const drafted = supplier('SKU-1', { draft_id: SUPPLIER.draftId })
    const both = lots({ companies: [maker(), drafted] })
    const { changes, issues } = scope(both, [], {}, [supplierBinding()])
    assert.isEmpty(issues)
    assert.deepInclude(changes[1], {
      kind: 'add_supplier_part',
      supplier: { draftId: SUPPLIER.draftId },
      manufacturerPart: { operationKey: existingPartChangeKey(changes[0]!) },
    })
    // Once made, it is the company another lot chose from InvenTree, and is added once.
    const prior = { runId: testId('b', 1), intentId: testId('b', 2), pk: '72' }
    const lotsOfOne = lots({ companies: [drafted] }, { companies: [supplier()] })
    assert.lengthOf(scope(lotsOfOne, [], {}, [supplierBinding({ prior })]).changes, 1)
    assert.lengthOf(scope(lotsOfOne, [], {}, [supplierBinding()]).changes, 2)
  })

  test('each thing read otherwise blocks its lot by name', () => {
    const states = [
      'changed',
      'gone',
      'locked',
      'template_deleted',
      'refused',
      'unknown',
      'changed',
    ] as const
    const parameters = states.map((_, index) => value(String(index + 1), 'new'))
    const [lot] = LOTS
    assert.deepEqual(scope(lots({ parameters, states: [...states] })).codes, [
      ['existing_value_changed', lot],
      ['existing_value_gone', lot],
      ['part_locked', lot],
      ['parameter_template_deleted', lot],
      ['parameter_value_refused', lot],
      ['inventory_read_unavailable', lot],
    ])

    const other = { state: 'other', row: '3001', number: LONG } as const
    for (const [fact, code] of [
      [other, 'company_part_present'],
      [{ ...other, number: null }, 'company_part_present'],
      [{ state: 'changed' }, 'target_choice_changed'],
      [{ state: 'not_purchaseable' }, 'part_not_purchaseable'],
      [{ state: 'unknown' }, 'absence_unproved'],
    ] as const) {
      for (const choice of [maker(), supplier()]) {
        const companies = [{ ...choice, name: LONG }]
        const blocked = scope(lots({ companies, found: [fact] }))
        assert.deepEqual(blocked.codes, [[code, lot]])
        assert.isEmpty(blocked.changes)
      }
    }
    assert.include(
      scope(lots({ companies: [supplier()], found: [{ ...other, number: 'SKU-9' }] })).issues[0]!
        .message,
      'supplier part from Mouser with the SKU “SKU-9”',
    )
    const made = { ...other, number: 'NO-SKU-1A2B3C4D' }
    assert.include(
      scope(lots({ companies: [supplier()], found: [made] })).issues[0]!.message,
      'with the SKU “NO-SKU-1A2B3C4D (Placeholder)”',
    )
    // On an order from that supplier the lot keeps its number, so which one it is must be said.
    const orderedFrom = { supplier: { pk: '72' }, label: 'Mouser' }
    const ordered = (company: string, chosen?: BoughtAsDto, found: object = other) => {
      const companies = [supplier('SKU-1', { pk: company })]
      const [change] = lots({ companies, found: [{ ...other, ...found, number: 'SKU-9' }] })
      return scope([{ ...change!, orderedFrom: { ...orderedFrom, chosen } }])
    }
    assert.deepEqual(ordered('72').codes, [['order_supplier_part_unclear', lot]])
    assert.include(ordered('72').issues[0]!.message, '“SKU-1”, and its Part has “SKU-9”')
    assert.deepEqual(ordered('73').codes, [['company_part_present', lot]])
    // Once it's said, the number InvenTree can't take is left out, and only then.
    for (const chosen of [{ pk: '3001' }, { no_number: true as const }]) {
      assert.deepEqual([ordered('72', chosen).codes, ordered('72', chosen).changes], [[], []])
      assert.deepEqual(ordered('73', chosen).codes, [['company_part_present', lot]])
      assert.lengthOf(ordered('72', chosen, { state: 'absent', row: null }).changes, 1)
    }
    assert.deepEqual(ordered('72', { number: 'SKU-1' }).codes, [
      ['order_supplier_part_unclear', lot],
    ])
    // Only a manufacturer part with a number can be chosen as InvenTree has it.
    const advice = (companies: CompanyChoice[], number: string | null) =>
      scope(lots({ companies, found: [{ ...other, number }] })).issues[0]!.message
    assert.include(advice([maker()], 'MPN-9'), 'in Records, or choose the same MPN.')
    assert.match(advice([maker()], null), /Clear the one chosen in Records\.$/)
    assert.match(advice([supplier()], 'SKU-9'), /Clear the one chosen in Records\.$/)
  })

  test('a lot whose reads were never retained is blocked, not planned', () => {
    const [lot] = lots({ parameters: [value('1', 'new')], companies: [maker()] })

    const { changes, codes } = scope([{ ...lot!, facts: undefined }])

    assert.deepEqual(codes, [
      ['inventory_read_unavailable', LOTS[0]],
      ['absence_unproved', LOTS[0]],
    ])
    assert.isEmpty(changes.filter(({ kind }) => kind !== 'parameter_change'))
    assert.isEmpty(changes)
  })

  test('two lots that agree are one change, and a maker one of them left out is used', () => {
    const { changes, issues } = scope(
      lots(
        { parameters: [value('12', '5 V')], companies: [supplier()] },
        { parameters: [value('12', '5 V')], companies: [maker(), supplier()] },
      ),
    )

    assert.isEmpty(issues)
    assert.deepEqual(
      changes.map(({ kind }) => kind),
      ['parameter_change', 'add_manufacturer_part', 'add_supplier_part'],
    )
    assert.isNotNull('manufacturerPart' in changes[2]! && changes[2]!.manufacturerPart)
  })

  test('two lots that differ are both blocked, whichever InvenTree already agrees with', () => {
    const both = (code: string) => LOTS.map((lot) => [code, lot])
    const cases: [Lot, Lot, string][] = [
      [
        { parameters: [value('12', '5 V')], states: ['held'] },
        { parameters: [value('12', '6 V')] },
        'parameter_choice_required',
      ],
      [{ companies: [maker()] }, { companies: [maker('MPN-2')] }, 'company_part_choice_required'],
      [
        { companies: [supplier()] },
        { companies: [supplier('SKU-2')] },
        'company_part_choice_required',
      ],
      [
        { companies: [maker(), supplier()] },
        { companies: [maker('MPN-1', { pk: '73' }), supplier()] },
        'company_part_choice_required',
      ],
    ]
    for (const [first, second, code] of cases) {
      assert.deepEqual(scope(lots(first, second)).codes, both(code))
    }
    // Two suppliers of one Part are two supplier parts.
    const two = scope(
      lots({ companies: [supplier()] }, { companies: [supplier('SKU-2', { pk: '74' })] }),
    )
    assert.isEmpty(two.issues)
    assert.lengthOf(two.changes, 2)
  })

  test('one lot filling the parameter another changes blocks both, even to the same value', () => {
    const fill = { lotId: LOTS[1]!, part: '144', template: '12', value: '5 V' }
    const changing = lots({ parameters: [value('12', '5 V'), value('13', '5 V')] })

    const { changes, codes } = scope(changing, [fill])

    assert.deepEqual(
      codes,
      LOTS.map((lot) => ['parameter_choice_required', lot]),
    )
    assert.lengthOf(changes, 1)
    assert.isEmpty(scope(changing, [{ ...fill, part: '145' }]).issues)
  })

  const said = (states: Parameters<typeof parameterStateIssues>[1]) => {
    const issues = parameterStateIssues(LOTS[0]!, states, nameOf)
    issues.forEach((item) => validate('ManualIssue', item))
    return issues.map(({ message }) => message)
  }

  test('an issue names the first parameter and counts the rest', () => {
    const all = (state: ChangeFacts['parameters'][number]['state']) =>
      ['12', '13', '14'].map((template) => ({ template, state }))
    for (const state of ['changed', 'gone', 'locked', 'template_deleted', 'refused'] as const) {
      assert.include(said(all(state))[0], 'Tolerance and 2 more', state)
    }
    const differ = (template: string) => parameterChoiceIssue(LOTS[0]!, [template], nameOf).message
    assert.include(differ('12'), 'different values for Tolerance.')
    // The batch never read this one's template, so only its ID is known.
    assert.include(differ('13'), 'different values for parameter 13.')
  })

  test('a value with nothing left to replace can only be cleared', () => {
    const gone = { template: '12', state: 'gone' } as const
    assert.deepEqual(said([gone]), [
      'InvenTree has no value for Tolerance that a new one could replace. Clear it in Records.',
    ])
    assert.match(said([gone, { ...gone, template: '13' }])[0]!, /Clear them in Records\.$/)
  })

  test('a value that moved says what InvenTree holds now, when that was read', () => {
    const changed = { template: '12', state: 'changed' } as const
    assert.deepEqual(said([{ ...changed, held: '2%' }]), [
      'InvenTree now has “2%” for Tolerance, not the value Review showed. Confirm it again in Records, or clear it.',
    ])
    assert.deepEqual(said([changed]), [
      'What InvenTree has for Tolerance changed since Review showed it. Confirm it again in Records, or clear it.',
    ])
    // The longest name and value, with as many others as a plan can hold.
    const others = Array.from({ length: 299 }, (_, at) => ({
      ...changed,
      template: String(at + 100),
    }))
    const [message] = said([{ template: '15', state: 'changed', held: LONG }, ...others])
    assert.match(
      message!,
      /^InvenTree now has “W+…” for N+…, not the value Review showed, and 299 more/,
    )
  })
})
