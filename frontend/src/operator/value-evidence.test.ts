import { describe, expect, it } from 'vitest'
import { evidenceWords } from './value-evidence'

describe('evidenceWords', () => {
  it('puts the source kind and level into words, with the matching tone', () => {
    expect(evidenceWords({ source_kind: 'label', confidence: 'medium' })).toEqual({
      kind: 'Label',
      certainty: 'Likely',
      tone: 'likely',
    })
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
