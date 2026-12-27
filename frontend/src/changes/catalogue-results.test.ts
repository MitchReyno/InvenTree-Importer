import { describe, expect, it } from 'vitest'
import type { ManualRunDto, SupportedEffectResultDto } from '@invimport/contracts'
import {
  BARCODE_KEY,
  DRAFTS,
  KEYS,
  LOST,
  LOT,
  MANUFACTURER_PART_KEY,
  PARAMETER_KEY,
  PART_KEY,
  RULED_OUT,
  SUPPLIER_PART_KEY,
  SUPPLY_VALUE_KEY,
  catalogueBatch,
  catalogueRun,
  withMakerFile,
  MAKER_FILE_KEY,
  categoryDeleted,
  madeBefore,
  refusal,
} from '#/components/changes/fixtures/catalogue-round'
import {
  KEYS as CHANGES,
  MADE,
  partBatch,
  partRun,
} from '#/components/changes/fixtures/existing-part-round'
import {
  awaitedRecord,
  effectTitle,
  heldBack,
  partNeverMade,
  refusalText,
  stockNeverAdded,
} from './catalogue-results'

type Results = Parameters<typeof catalogueRun>[0]

const effectsOf = (run: ManualRunDto) => run.supported_effects!

function resultOf(key: string, results: Results = {}) {
  const effects = effectsOf(catalogueRun(results))
  return { effects, effect: effects.find((item) => item.operation_key === key)! }
}

function titleOf(key: string, batch = catalogueBatch) {
  const { effect, effects } = resultOf(key)
  return effectTitle(effect, effects, batch)
}

function heldBy(key: string, results: Results) {
  const { effect, effects } = resultOf(key, results)
  return heldBack(effect, effects, catalogueBatch)
}

describe('a catalogue create’s heading', () => {
  it('names each record, and both records of a link', () => {
    expect(titleOf(KEYS.memory)).toBe('Create new category: Memory')
    expect(titleOf(KEYS.grade)).toBe('Create new parameter template: Grade')
    expect(titleOf(KEYS.maker)).toBe('Create new manufacturer company: SEEQ')
    expect(titleOf(KEYS.gradeLink)).toBe('Add the parameter to the category: Grade in EPROM')
    expect(titleOf(KEYS.supplyLink)).toBe(
      'Add the parameter to the category: Supply voltage in EPROM',
    )
    expect(titleOf(PART_KEY)).toBe('Create one shared Part: 27C256 EPROM')
  })

  it('names what was sent after the draft is renamed', () => {
    const renamed = {
      ...catalogueBatch,
      catalogue_drafts: catalogueBatch.catalogue_drafts!.map((draft) =>
        draft.draft_id === DRAFTS.grade
          ? { ...draft, value: { ...draft.value, name: 'Temperature grade' } }
          : draft,
      ),
    } as typeof catalogueBatch
    expect(titleOf(KEYS.grade, renamed)).toBe('Create new parameter template: Grade')
    expect(titleOf(KEYS.gradeLink, renamed)).toBe(
      'Add the parameter to the category: Grade in EPROM',
    )
  })

  it('names a link’s record an earlier round made by its draft, or else by its number', () => {
    // A later round sends the link by the PK the earlier one gave the template.
    const effects = effectsOf(catalogueRun({})).map((effect) =>
      effect.operation_key === KEYS.gradeLink
        ? {
            ...effect,
            inputs: { category_operation_key: KEYS.eprom, template: '640' },
          }
        : effect,
    )
    const link = effects.find((effect) => effect.operation_key === KEYS.gradeLink)!
    expect(effectTitle(link, effects, catalogueBatch)).toMatch(/: Grade in EPROM$/)
    expect(effectTitle(link, effects, { ...catalogueBatch, catalogue_drafts: [] })).toMatch(
      /: template #640 in EPROM$/,
    )
  })
})

describe('what an unknown catalogue create holds back', () => {
  it('names everything unsent that needs it, through other creates too', () => {
    expect(heldBy(KEYS.memory, { [KEYS.memory]: LOST })).toEqual([
      'category “EPROM”',
      'template link “Access time in EPROM”',
      'template link “Grade in EPROM”',
      'template link “Windowed in EPROM”',
      'template link “Supply voltage in EPROM”',
      'Part “27C256 EPROM” with its records and stock',
    ])
    expect(heldBy(KEYS.maker, { ...madeBefore(KEYS.maker), [KEYS.maker]: LOST })).toEqual([
      'Part “27C256 EPROM” with its records and stock',
    ])
  })

  it('names a link’s record as another round made it, not as its draft is now', () => {
    const lost = catalogueRun({ [KEYS.eprom]: LOST })
    const effects = effectsOf(lost).map((effect) =>
      effect.operation_key === KEYS.gradeLink
        ? { ...effect, inputs: { category_operation_key: KEYS.eprom, template: '640' } }
        : effect,
    )
    const grade = { ...resultOf(KEYS.grade).effect, certainty: 'confirmed', remote_pks: ['640'] }
    const eprom = effects.find((effect) => effect.operation_key === KEYS.eprom)!
    const named = [...effects, { ...grade, inputs: { name: 'Grade as sent' } }] as typeof effects
    expect(heldBack(eprom, effects, catalogueBatch, named)).toContain(
      'template link “Grade as sent in EPROM”',
    )
  })

  it('leaves out what never will be sent, and nothing waits on a create that isn’t unknown', () => {
    expect(
      heldBy(KEYS.grade, {
        [KEYS.grade]: refusal('choices'),
        [KEYS.gradeLink]: RULED_OUT,
        [PART_KEY]: RULED_OUT,
      }),
    ).toEqual([])
    expect(heldBy(KEYS.memory, madeBefore(PART_KEY))).toEqual([])
    expect(heldBy(KEYS.memory, {})).toEqual([])
  })
})

describe('a refused create', () => {
  const textFor = (key: string, ...fields: string[]) =>
    refusalText(resultOf(key, { [key]: refusal(...fields) }).effect)

  it('names the fields InvenTree refused in plain words', () => {
    expect(textFor(KEYS.accessTime, 'units')).toBe(
      'InvenTree refused this parameter template’s units, so nothing was created. It isn’t sent again.',
    )
    expect(textFor(KEYS.eprom, 'name', 'parent')).toMatch(
      /^InvenTree refused this category’s name and parent category, so/,
    )
    expect(textFor(KEYS.gradeLink, 'template')).toMatch(
      /^InvenTree refused this template link’s parameter template, so/,
    )
    expect(textFor(KEYS.maker, 'is_manufacturer')).toMatch(/’s is manufacturer, so/)
  })

  it('says how else to add what it refused, by what it was for', () => {
    expect(textFor(PARAMETER_KEY)).toBe(
      'InvenTree refused this value, so nothing was created. It isn’t sent again. Add it to the Part in InvenTree instead.',
    )
  })

  it('says to correct it once a lot that needs it can go again, or which round took it up', () => {
    const wayOn = (key: string, later: Partial<SupportedEffectResultDto>) =>
      refusalText({ ...resultOf(key, { [key]: refusal() }).effect, ...later })

    const again = { may_prepare_again: true } as const
    const prepared = { prepared_again: { round_number: '3', run_id: null } }

    expect(wayOn(LOT, {})).toMatch(/It isn’t sent again\.$/)
    expect(wayOn(LOT, again)).toMatch(/again\. Correct it in Review, then prepare again\.$/)
    expect(wayOn(LOT, { ...again, kind: 'create_location' })).toMatch(/Correct it in Capture, then/)
    expect(wayOn(PARAMETER_KEY, again)).not.toMatch(/instead/)
    expect(wayOn(PARAMETER_KEY, prepared)).toMatch(/again\. Prepared again in round 3\.$/)
  })

  it('says InvenTree may have the record when it names no field', () => {
    expect(textFor(KEYS.maker)).toBe(
      'InvenTree refused this manufacturer without naming a field, so nothing was created. It isn’t sent again. It may already have the same record.',
    )
  })
})

it('a Part’s records and its stock know when that Part will never be made', () => {
  const results = categoryDeleted()
  for (const [key, expected] of [
    [PARAMETER_KEY, true],
    [LOT, true],
    [PART_KEY, false],
    [KEYS.grade, false],
  ] as const) {
    const { effect, effects } = resultOf(key, results)
    expect(partNeverMade(effect, effects), key).toBe(expected)
  }
  const { effect, effects } = resultOf(PARAMETER_KEY)
  expect(partNeverMade(effect, effects)).toBe(false)
})

it('only the steps on a stock line never added are never sent for it', () => {
  const ruledOut = (key: string, results: Results) => {
    const { effect, effects } = resultOf(key, results)
    return stockNeverAdded(effect, effects)
  }

  expect(ruledOut(BARCODE_KEY, categoryDeleted())).toBe(true)
  expect(ruledOut(PARAMETER_KEY, categoryDeleted())).toBe(false)
  // Its location was deleted, which any version's round can meet.
  expect(ruledOut(BARCODE_KEY, { [LOT]: RULED_OUT })).toBe(true)
  expect(ruledOut(BARCODE_KEY, madeBefore(PART_KEY))).toBe(false)
})

describe('the heading of what is written to a Part', () => {
  /** The heading in a later round, whose effect names what an earlier one made by its number. */
  function laterTitle(key: string, inputs: Record<string, string>, earlier: Results) {
    const { effect } = resultOf(key)
    const later = { ...effect, inputs }
    return effectTitle(later, [later, ...effectsOf(catalogueRun(earlier))], catalogueBatch)
  }

  it('names a value’s template, and the company of a manufacturer or supplier part', () => {
    expect(titleOf(PARAMETER_KEY)).toBe('Create mapped parameter: Access time: 150 ns')
    expect(titleOf(SUPPLY_VALUE_KEY)).toBe('Create mapped parameter: Supply voltage: 5 V')
    expect(titleOf(MANUFACTURER_PART_KEY)).toBe(
      'Create manufacturer relationship: DQ27C256-15 · SEEQ',
    )
    expect(titleOf(SUPPLIER_PART_KEY)).toBe('Create supplier relationship: DS-27C256 · DigiKey')
  })

  it('names a record an earlier round made by that round’s result', () => {
    const made = madeBefore(PART_KEY)

    const pkOf = (key: string) => made[key].remote_pks![0]

    expect(
      laterTitle(PARAMETER_KEY, { template: pkOf(KEYS.accessTime), data: '70 ns' }, made),
    ).toBe('Create mapped parameter: Access time: 70 ns')
    expect(
      laterTitle(MANUFACTURER_PART_KEY, { manufacturer: pkOf(KEYS.maker), MPN: 'X1' }, made),
    ).toBe('Create manufacturer relationship: X1 · SEEQ')
  })

  it('names a record as it was last read', () => {
    const [first] = catalogueBatch.observations.filter((item) => item.label === 'Supply voltage')
    const reread = { ...first, id: '99900000-0000-4000-8000-000000000000', label: 'Supply (rated)' }
    const batch = { ...catalogueBatch, observations: [...catalogueBatch.observations, reread] }
    expect(titleOf(SUPPLY_VALUE_KEY, batch)).toBe('Create mapped parameter: Supply (rated): 5 V')
  })

  it('stays as it is when nothing names the record', () => {
    const made = madeBefore(PART_KEY)
    // The number is another kind of record's, so it names no template.
    const category = made[KEYS.eprom].remote_pks![0]
    expect(laterTitle(PARAMETER_KEY, { template: category, data: 'True' }, made)).toBe(
      'Create mapped parameter',
    )
    expect(laterTitle(SUPPLIER_PART_KEY, { supplier: '99', SKU: 'DS-27C256' }, made)).toBe(
      'Create supplier relationship',
    )
  })
})

describe('a change to an existing Part', () => {
  const titles = (batch = partBatch, drafted = false) => {
    const effects = effectsOf(partRun({}, { drafted }))
    return effects.map((effect) => effectTitle(effect, effects, batch))
  }

  it('is headed by its old and new value, or the number and company it adds', () => {
    expect(titles()).toEqual([
      'Change a parameter’s value: Tolerance: 5% → 1%',
      // The batch never read this template, so only its number is known.
      'Change a parameter’s value: Parameter 212: Commercial → Military',
      'Add a manufacturer part to the Part: RC0603 · Yageo',
      'Add a supplier part to the Part: 603-RC0603 · Mouser',
    ])
    expect(titles(partBatch, true)).toContain('Add a manufacturer part to the Part: RC0603 · SEEQ')
    expect(titles({ ...partBatch, observations: [] })).toContain(
      'Add a supplier part to the Part: 603-RC0603 · company #7002',
    )
  })

  const held = (key: string, results: Parameters<typeof partRun>[0], drafted = false) => {
    const effects = effectsOf(partRun(results, { drafted }))
    return heldBack(
      effects.find((item) => item.operation_key === key)!,
      effects,
      partBatch,
    )
  }

  const SUPPLIER = 'supplier part “603-RC0603 · Mouser”'

  it('is held back by a lost manufacturer, or a lost manufacturer part', () => {
    expect(held(CHANGES.maker, { maker: LOST }, true)).toEqual([
      'manufacturer part “RC0603 · SEEQ”',
      SUPPLIER,
    ])
    expect(held(CHANGES.manufacturerPart, { manufacturerPart: LOST })).toEqual([SUPPLIER])
    expect(held(CHANGES.manufacturerPart, MADE)).toEqual([])
  })

  it('is a file held back by a new Part’s own manufacturer part, or by the Part before it', () => {
    const waits = (lost: string) => {
      const effects = effectsOf(withMakerFile(catalogueRun({ ...madeBefore(lost), [lost]: LOST })))
      const [effect, file] = [lost, MAKER_FILE_KEY].map((key) =>
        effects.find((item) => item.operation_key === key)!,
      )
      return {
        held: heldBack(effect!, effects, catalogueBatch),
        awaited: awaitedRecord(file!, effects, catalogueBatch),
      }
    }

    expect(waits(MANUFACTURER_PART_KEY)).toEqual({
      held: ['file “Datasheet”'],
      awaited: 'manufacturer part “DQ27C256-15 · SEEQ”',
    })
    expect(waits(PART_KEY).awaited).toBe('Part “27C256 EPROM”')
  })

  it('isn’t held back once it was ruled out', () => {
    const ruledOut = { manufacturerPart: LOST, supplierPart: { target_deleted: true as const } }
    expect(held(CHANGES.manufacturerPart, ruledOut)).toEqual([])
  })

  it('waits for the first record still unknown, where a catalogue create is only listed by it', () => {
    const effects = effectsOf(partRun({ manufacturerPart: LOST }))
    const awaited = effects.map((effect) => awaitedRecord(effect, effects, partBatch))
    expect(awaited.filter(Boolean)).toEqual(['manufacturer part “RC0603 · Yageo”'])
    expect(awaited.at(-1)).toBeDefined()

    const { effect, effects: created } = resultOf(PART_KEY, { [KEYS.memory]: LOST })
    expect(heldBy(KEYS.memory, { [KEYS.memory]: LOST })).not.toEqual([])
    expect(awaitedRecord(effect, created, catalogueBatch)).toBeUndefined()
  })
})
