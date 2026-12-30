import { describe, expect, it } from 'vitest'
import { examinedFacts, examineIds } from '#/test/examine-records'
import { researchedIdentity, researchedPart, unresolvedIdentity } from '#/test/research-records'
import { choiceName, researchFields } from './research-fields'

const photos = new Map([[examineIds.version, 'photo' as const]])

const rows = (value: { schema_version: string }) =>
  (researchFields(value, 'p', photos) ?? []).map((field) =>
    field.kind === 'value'
      ? [field.label, field.value, field.confidence, field.sources.count]
      : [field.label, field.why],
  )

describe('researchFields', () => {
  it('lists the Part’s values, each with its level and the sources it cites', () => {
    expect(rows(researchedPart)).toEqual([
      ['Manufacturer', 'Texas Instruments (new)', 'high', 1],
      ['MPN', 'LM337T', 'high', 2],
      ['Category', 'Linear regulators (new)', 'medium', 1],
      ['Name', 'LM337T', 'high', 1],
      ['Type', 'Voltage regulator', 'high', 1],
      ['Description', 'Adjustable negative regulator, TO-220.', 'high', 1],
      ['Output voltage', '-37 V', 'medium', 1],
    ])
  })

  it('notes a new category InvenTree wasn’t checked for, or already has', () => {
    const note = (check?: 'checked' | 'name_exists' | 'unchecked') => {
      const fields = researchFields(researchedPart, 'p', photos, { category_check: check })!
      expect(fields.filter((field) => 'note' in field).every(({ key }) => key === 'category')).toBe(
        true,
      )
      const field = fields.find(({ key }) => key === 'category')
      return field?.kind === 'value' ? field.note : undefined
    }

    expect(note('unchecked')).toMatch(/Not checked against InvenTree/)
    expect(note('name_exists')).toMatch(/already has/)
    expect(note('checked')).toBeUndefined()
    expect(note()).toBeUndefined()
  })

  it('lists each suggested tag, with what InvenTree’s tags showed of it', () => {
    const sources = researchedPart.sources.slice(0, 1)

    const tag = (name: string) => ({ name, sources, confidence: 'medium' as const })

    const tagged = {
      ...researchedPart,
      tags: [tag('SMD'), { ...tag('Audio'), reason: 'Its use.' }],
    }

    const shown = (checks: Parameters<typeof researchFields>[3]) =>
      researchFields(tagged, 'p', photos, checks)!.filter(({ label }) => label === 'Suggested tag')

    expect(shown({ tag_checks: ['name_exists', 'checked'] })).toMatchObject([
      { value: 'SMD', confidence: 'medium', note: expect.stringMatching(/already has/) },
      { value: 'Audio', why: 'Its use.', note: expect.stringMatching(/New tag/) },
    ])
    expect(shown({}).every((field) => !('note' in field))).toBe(true)
  })

  it('keeps why a value was chosen and the other value its sources gave', () => {
    const field = researchFields(researchedPart, 'p', photos)?.at(-1)

    expect(field).toMatchObject({
      why: 'The datasheet outranks the listing.',
      sources: {
        conflicting: 2,
        others: [
          {
            value: '-40 V',
            from: [
              {
                step: 'research',
                proposal_id: 'p',
                alternative: true,
                confidence: 'low',
                sources: [{ kind: 'web_page', url: 'https://example.com/listing' }],
              },
            ],
          },
        ],
      },
    })
  })

  it('lists an identity amendment’s values, with a key for each of several aliases', () => {
    expect(rows(researchedIdentity)).toEqual([
      ['Manufacturer', 'Texas Instruments', 'medium', 1],
      ['MPN', 'LM337T', 'high', 2],
      ['Alias', 'LM337T/NOPB', 'high', 1],
      ['Alias', 'TK-337', 'low', 1],
      ['Cross-reference', 'UA7905 · Texas Instruments (similar part)', 'low', 1],
    ])
    const keys = researchFields(researchedIdentity, 'p', photos)!.map((field) => field.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('says what an amendment that found no part number tried', () => {
    expect(rows(unresolvedIdentity)).toEqual([['MPN', 'Tried: The marking as an MPN; The logo']])
  })

  it('leaves other records to their own projection', () => {
    expect(researchFields(examinedFacts, 'p', photos)).toBeUndefined()
  })
})

describe('choiceName', () => {
  it('names a new choice, and an existing one by its record', () => {
    expect(choiceName({ choice: 'proposed_new', name: 'Diodes' }, 'category')).toBe('Diodes (new)')
    expect(choiceName({ choice: 'existing', reference: { pk: '7' } }, 'category')).toBe(
      'Existing InvenTree category #7',
    )
  })
})
