import { describe, expect, it } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import {
  DRAFTS,
  KEYS,
  LOST,
  LOT,
  PARAMETER_KEY,
  PART_KEY,
  RULED_OUT,
  catalogueBatch,
  catalogueRun,
  categoryDeleted,
  madeBefore,
  refusal,
  templateChanged,
} from '#/components/changes/fixtures/catalogue-round'
import { effectTitle, heldBack, partNeverMade, refusalText, waitingFor } from './catalogue-results'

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
    expect(titleOf(PART_KEY)).toBe('Create one shared Part')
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
      'InvenTree refused this parameter template’s units, so nothing was created. The round stays open, so a corrected value cannot be sent yet.',
    )
    expect(textFor(KEYS.eprom, 'name', 'parent')).toMatch(
      /^InvenTree refused this category’s name and parent category, so/,
    )
    expect(textFor(KEYS.gradeLink, 'template')).toMatch(
      /^InvenTree refused this template link’s parameter template, so/,
    )
    expect(textFor(KEYS.maker, 'is_manufacturer')).toMatch(/’s is manufacturer, so/)
  })

  it('says InvenTree may have the record when it names no field', () => {
    expect(textFor(KEYS.maker)).toBe(
      'InvenTree refused this manufacturer without naming a field, so nothing was created. It may already have the same record. The round stays open, so a corrected value cannot be sent yet.',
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

describe('what an unsent effect waits for', () => {
  const waits = (key: string, results: Results) => {
    const { effect, effects } = resultOf(key, results)
    return waitingFor(effect, effects, catalogueBatch)
  }

  const inspected = (
    key: string,
    verification: 'matches' | 'missing_or_changed' | 'unavailable',
  ) => {
    const made = madeBefore(PART_KEY)
    return { ...made, [key]: { ...made[key], verification } }
  }

  it('is a record its input names, once an inspection finds that changed', () => {
    expect(waits(PARAMETER_KEY, templateChanged())).toEqual([
      'the new parameter template “Access time”',
    ])
    expect(waits(PARAMETER_KEY, madeBefore(PARAMETER_KEY))).toEqual([])
  })

  it('is a record it depends on, changed or unreadable, but not one that matches', () => {
    expect(waits(PART_KEY, inspected(KEYS.gradeLink, 'missing_or_changed'))).toEqual([
      'the new template link “Grade in EPROM”',
    ])
    expect(waits(PART_KEY, inspected(KEYS.maker, 'unavailable'))).toEqual([
      'the new manufacturer “SEEQ”',
    ])
    expect(waits(PART_KEY, inspected(KEYS.maker, 'matches'))).toEqual([])
  })

  it('is nothing for what never will be sent, or was', () => {
    const changed = inspected(KEYS.eprom, 'missing_or_changed')
    expect(waits(PART_KEY, { ...changed, [PART_KEY]: RULED_OUT })).toEqual([])
    expect(waits(KEYS.gradeLink, changed)).toEqual([])
  })
})
