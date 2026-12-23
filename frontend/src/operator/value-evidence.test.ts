import { describe, expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import {
  evidenceWords,
  knownSources,
  operatorReading,
  readingWords,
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
    const batch = {
      id: 'b',
      notes: [{ id: 'n', text: 'From the 10K drawer' }],
      evidence_observations: [
        {
          id: 'o1',
          revision: '3',
          region: { kind: 'pixels' },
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
        { id: 'o1', revision: '3', words: 'RES 10K', crop: true },
        { id: 'o2', revision: '1', words: 'ST · LM337T', crop: false },
      ],
      notes: [{ id: 'n', text: 'From the 10K drawer' }],
    })
  })

  it('reads a batch with no observations', () => {
    const batch = { id: 'b', notes: [] } as unknown as CaptureSnapshotDto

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
