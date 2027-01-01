import { describe, expect, it } from 'vitest'
import {
  BARCODE_KEY,
  KEYS,
  LOST,
  LOT,
  MANUFACTURER_PART_KEY,
  PARAMETER_KEY,
  PART_KEY,
  SUPPLIER_PART_KEY,
  SUPPLY_VALUE_KEY,
  catalogueBatch,
  catalogueRun,
  withMakerFile,
  MAKER_FILE_KEY,
  categoryDeleted,
  changedBefore,
  madeBefore,
} from '#/components/changes/fixtures/catalogue-round'
import {
  KEYS as CHANGES,
  MADE,
  partBatch,
  partRun,
  type Results as ChangeResults,
} from '#/components/changes/fixtures/existing-part-round'
import { heldRecords, waitingText } from './catalogue-holds'

type Results = Parameters<typeof catalogueRun>[0]

const heldIn = (results: Results, batch = catalogueBatch) =>
  heldRecords(catalogueRun(results), batch)

const EPROM = 'the new category “EPROM”'
const SEEQ = 'the new manufacturer “SEEQ”'

describe('what holds an unsent effect', () => {
  it('is the record its input names, once an inspection finds that changed', () => {
    const held = heldIn(changedBefore(PARAMETER_KEY, 'accessTime'))
    expect([...held]).toEqual([[PARAMETER_KEY, ['the new parameter template “Access time”']]])
    expect(heldIn(madeBefore(PARAMETER_KEY)).size).toBe(0)
  })

  it('is the changed record at the root, not the held step between', () => {
    const held = heldIn(changedBefore(PARAMETER_KEY, 'maker'))
    expect([...held]).toEqual([
      [MANUFACTURER_PART_KEY, [SEEQ]],
      [SUPPLIER_PART_KEY, [SEEQ]],
    ])
  })

  it('reaches everything on a held Part, and its stock with the steps after it', () => {
    const held = heldIn(changedBefore(PART_KEY, 'eprom', 'maker'))
    for (const key of [PART_KEY, SUPPLY_VALUE_KEY, SUPPLIER_PART_KEY, LOT, BARCODE_KEY]) {
      expect(held.get(key), key).toEqual([EPROM, SEEQ])
    }
  })

  it('passes only through steps not sent yet', () => {
    // The Part was sent, so only what names the category itself would wait.
    expect(heldIn(changedBefore(PARAMETER_KEY, 'eprom')).size).toBe(0)
    const partLost = { ...changedBefore(PART_KEY, 'eprom'), [PART_KEY]: LOST }
    expect(heldIn(partLost).size).toBe(0)
  })

  it('counts an inspection that couldn’t read the record, but not one that matches', () => {
    const inspected = (verification: 'unavailable' | 'matches') => {
      const made = madeBefore(MANUFACTURER_PART_KEY)
      return { ...made, [KEYS.maker]: { ...made[KEYS.maker], verification } }
    }

    expect(heldIn(inspected('unavailable')).get(MANUFACTURER_PART_KEY)).toEqual([SEEQ])
    expect(heldIn(inspected('matches')).size).toBe(0)
  })

  it('is a new Part’s own manufacturer part for the files on it, and for nothing else', () => {
    const made = madeBefore(SUPPLIER_PART_KEY)
    const changed = { ...made[MANUFACTURER_PART_KEY], verification: 'missing_or_changed' as const }
    // The lost value stops every offer, so nothing but the rule keeps the supplier part out.
    const run = withMakerFile(
      catalogueRun({ ...made, [PARAMETER_KEY]: LOST, [MANUFACTURER_PART_KEY]: changed }),
    )
    const held = heldRecords(run, catalogueBatch)
    expect(held.get(MAKER_FILE_KEY)).toEqual([expect.stringContaining('manufacturer part “')])
    expect(held.has(SUPPLIER_PART_KEY)).toBe(false)
  })

  it('is left out for what never will be sent', () => {
    expect(heldIn(categoryDeleted()).size).toBe(0)
    // Another changed record holds nothing either: the barcode step isn't marked as its line is.
    const [maker] = Object.entries(changedBefore(PART_KEY, 'maker')).filter(
      ([key]) => key === KEYS.maker,
    )
    expect(heldIn({ ...categoryDeleted(), ...Object.fromEntries([maker]) }).size).toBe(0)
  })

  it('isn’t claimed for a stock line whose lot has moved to another Part since', () => {
    const [lot] = catalogueBatch.lots
    const moved = { ...catalogueBatch, lots: [{ ...lot, part_subject_id: null }] }
    const held = heldIn(changedBefore(PART_KEY, 'eprom'), moved)
    expect(held.has(PART_KEY)).toBe(true)
    expect(held.has(LOT)).toBe(false)
  })
})

it('says what an effect waits for, and what lets it go on', () => {
  expect(waitingText([SEEQ], 'Not sent')).toBe(
    'Not sent: it waits for the new manufacturer “SEEQ”. The latest inspection found it changed in InvenTree, or couldn’t read it. Nothing that needs it is sent until an inspection finds it as it was created.',
  )
  expect(waitingText([EPROM, SEEQ], 'Not added')).toMatch(
    /^Not added: it waits for .*, .* found each changed .* needs them is sent until an inspection finds each as/,
  )
  const many = Array.from({ length: 11 }, (_, index) => `C${index + 1}`)
  expect(waitingText(many, 'Not sent')).toContain('C8 and 3 more. The latest')
})

describe('what holds a supplier part added to an existing Part', () => {
  const held = (results: ChangeResults, drafted = false) =>
    heldRecords(partRun(results, { drafted }), partBatch)

  const changed = { ...MADE.manufacturerPart, verification: 'missing_or_changed' as const }

  it('is its manufacturer part, once an inspection finds that changed', () => {
    expect([...held({ manufacturerPart: changed })]).toEqual([
      [CHANGES.supplierPart, ['the new manufacturer part “RC0603 · Yageo”']],
    ])
    expect(held({ manufacturerPart: MADE.manufacturerPart }).size).toBe(0)
  })

  it('is the drafted manufacturer behind both', () => {
    const maker = { ...MADE.maker, verification: 'unavailable' as const }
    expect([...held({ maker }, true)]).toEqual([
      [CHANGES.manufacturerPart, [SEEQ]],
      [CHANGES.supplierPart, [SEEQ]],
    ])
  })

  // `withUnconfirmedDependencies` (intake-server): a step already ruled out waits for nothing.
  it('is nothing for one ruled out by its manufacturer part’s conflict', () => {
    const maker = { ...MADE.maker, verification: 'missing_or_changed' as const }
    const ruledOut: ChangeResults = {
      maker,
      manufacturerPart: { conflict: 'company_role_missing' },
    }
    expect(held(ruledOut, true).size).toBe(0)
  })
})
