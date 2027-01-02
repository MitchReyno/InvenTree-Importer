import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { describe, expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import {
  evidenceWords,
  knownSources,
  operatorReading,
  readingLine,
  readingName,
  readingWords,
  regionLabel,
  sourcesCount,
} from './value-evidence'

describe('evidenceWords', () => {
  it('puts the source kind and level into words, with the matching tone', () => {
    expect(evidenceWords({ source_kind: 'label', confidence: 'medium' })).toEqual({
      kind: 'Label',
      certainty: 'Likely',
      tone: 'likely',
    })
    expect(evidenceWords({ source_kind: 'manufacturer_page' }).kind).toBe('Manufacturer page')
    expect(evidenceWords({ source_kind: 'datasheet' }).kind).toBe('Datasheet')
    expect(evidenceWords({ confidence: 'high' })).toEqual({ certainty: 'Sure', tone: 'default' })
    expect(evidenceWords({ confidence: 'low' })).toEqual({ certainty: 'Unsure', tone: 'likely' })
    expect(evidenceWords({})).toEqual({ tone: 'default' })
  })

  it('says the sources disagree whatever the level, when they give other values', () => {
    const conflict = { conflict: true }
    expect(
      evidenceWords({ source_kind: 'packing_slip', confidence: 'high', sources: conflict }),
    ).toEqual({ kind: 'Packing slip', certainty: 'Sources disagree', tone: 'conflict' })
    expect(evidenceWords({ confidence: 'high', sources: { conflict: false } })).toEqual({
      certainty: 'Sure',
      tone: 'default',
    })
  })
})

describe('knownSources', () => {
  it('names each observation by its reading, with a crop only for a photo region, and each note', () => {
    const region = { kind: 'pixels', x: 0, y: 0, width: 400, height: 300 }
    const batch = {
      ...EMPTY_CAPTURE,
      id: 'b',
      notes: [{ id: 'n', text: 'From the 10K drawer' }],
      evidence_observations: [
        {
          id: 'o1',
          revision: '3',
          evidence_version_id: 'v',
          page: 2,
          region,
          readings: { text: 'RES 10K', markings: ['10K'], confidence: 'high' },
        },
        {
          id: 'o2',
          revision: '1',
          region: { kind: 'lines' },
          readings: { markings: ['ST', 'LM337T'], confidence: 'medium' },
        },
      ],
    } as unknown as CaptureSnapshotDto

    expect(knownSources(batch)).toEqual({
      batchId: 'b',
      observations: [
        {
          id: 'o1',
          revision: '3',
          words: 'RES 10K',
          crop: { id: 'o1', evidence_version_id: 'v', page: 2, region },
        },
        { id: 'o2', revision: '1', words: 'ST · LM337T', crop: null },
      ],
      notes: [{ id: 'n', text: 'From the 10K drawer' }],
    })
  })

  it('reads a batch with no observations', () => {
    const batch = { ...EMPTY_CAPTURE, id: 'b', notes: [] } as unknown as CaptureSnapshotDto

    expect(knownSources(batch).observations).toEqual([])
  })
})

describe('readingWords', () => {
  it('prefers the reading’s text, else joins its markings', () => {
    expect(readingWords({ text: 'LM337T', markings: ['LM'] } as never)).toBe('LM337T')
    expect(readingWords({ markings: ['ST', '9834'] } as never)).toBe('ST · 9834')
  })

  it('says when an observation has neither, so a link to it is never empty', () => {
    expect(readingWords({ markings: [] })).toBe('No markings read')
    expect(readingWords({ markings: [], text: ' \n ' })).toBe('No markings read')
  })
})

describe('readingLine', () => {
  it('joins the reading’s markings, else gives its text in full', () => {
    const long = `Packing slip ${'x'.repeat(2000)}`

    expect(readingLine({ markings: ['ST', '9834'], text: 'ST LM337T' })).toBe('ST · 9834')
    expect(readingLine({ markings: [], text: 'RES 10K 1%' })).toBe('RES 10K 1%')
    expect(readingLine({ markings: [], text: long })).toBe(long)
  })

  it('says when a reading has neither', () => {
    expect(readingLine({ markings: [] })).toBe('No markings read')
    expect(readingLine({ markings: [' '], text: ' \n ' })).toBe('No markings read')
  })

  it('passes over blank markings', () => {
    expect(readingLine({ markings: [' ', ' '], text: 'RES 10K' })).toBe('RES 10K')
    expect(readingLine({ markings: ['ST', ' ', '9834'] })).toBe('ST · 9834')
  })
})

describe('readingName', () => {
  it('puts the same reading on one line', () => {
    expect(readingName({ markings: ['ST\n9834', 'LM'], text: 'other' })).toBe('ST 9834 · LM')
    expect(readingName({ markings: [], text: 'RES 10K 1%\n  QTY 100' })).toBe('RES 10K 1% QTY 100')
  })

  it('cuts long text at 80 characters, never inside one, and keeps every marking', () => {
    const markings = Array.from({ length: 10 }, (_, index) => `MARKING-${index}-ABC`)

    expect(readingName({ markings: [], text: 'x'.repeat(80) })).toBe('x'.repeat(80))
    expect(readingName({ markings: [], text: '📦'.repeat(81) })).toBe(`${'📦'.repeat(80)}…`)
    expect(readingName({ markings })).toBe(markings.join(' · '))
  })

  it('is empty when the reading has neither, so each list words that itself', () => {
    expect(readingName({ markings: [] })).toBe('')
  })
})

describe('regionLabel', () => {
  it('is the first marking, else the text, else the region’s number', () => {
    expect(regionLabel({ markings: ['', 'ST', '9834'], text: 'other' }, 1)).toBe('ST')
    expect(regionLabel({ markings: [], text: 'RES 10K\nQTY 100' }, 1)).toBe('RES 10K QTY 100')
    expect(regionLabel({ markings: [] }, 1)).toBe('Region 2')
  })

  it('cuts long text, as the Map names a new lot by it and a lot’s label takes 256 characters', () => {
    expect(regionLabel({ markings: [], text: 'x'.repeat(2048) }, 0)).toBe(`${'x'.repeat(80)}…`)
  })
})

describe('sourcesCount', () => {
  it('keeps the number of sources and of values in conflict', () => {
    expect(
      sourcesCount({
        count: 3,
        kinds: [],
        entries: [],
        conflict: true,
        conflicting: 2,
        others: [],
      }),
    ).toEqual({ count: 3, conflicting: 2 })
  })
})

describe('operatorReading', () => {
  const reading = (origin: 'operator' | 'agent', edited: boolean, confidence?: 'high') => ({
    origin,
    operator_edited: edited,
    readings: { markings: ['LM337T'], ...(confidence ? { confidence } : {}) },
  })

  it('is the operator’s when they made or corrected it, which leaves no level', () => {
    expect(operatorReading(reading('operator', false) as never)).toBe(true)
    expect(operatorReading(reading('agent', true) as never)).toBe(true)
  })

  it('is Examine’s when it has a level: moved, or a suggestion the operator accepted', () => {
    expect(operatorReading(reading('agent', true, 'high') as never)).toBe(false)
    expect(operatorReading(reading('operator', true, 'high') as never)).toBe(false)
    expect(operatorReading(reading('agent', false) as never)).toBe(false)
  })
})
