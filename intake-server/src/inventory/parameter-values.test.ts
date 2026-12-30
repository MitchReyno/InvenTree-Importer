import { assert, describe, test } from 'vitest'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import {
  holdsValue,
  populatedValue,
  newValueRefusal,
  storesExactly,
  templateValues,
  validChangedValue,
  valueRefusal,
  sameUniqueValue,
  valueSearch,
} from './parameter-values.ts'

describe('parameter-values', () => {
  const recorded = (name: string) =>
    templateValues(caseNamed(name).response.body as Record<string, unknown>)!

  test('reads a recorded template rules', () => {
    assert.deepEqual(recorded('template_create_choices'), {
      checkbox: false,
      choices: ['Commercial', 'Industrial', 'Military'],
      units: null,
      selectionList: null,
      unique: 'none',
    })
    assert.isTrue(recorded('template_create_checkbox').checkbox)
    assert.deepEqual(recorded('template_create_plain').choices, [])
  })

  test('a template that does not state its rules has none to check', () => {
    const row = { checkbox: false, choices: '', units: '', selectionlist: null }
    assert.isNotNull(templateValues(row))
    assert.isNull(templateValues({ ...row, checkbox: 'false' }))
    assert.isNull(templateValues({ ...row, choices: 3 }))
    assert.isNull(templateValues({ checkbox: false, choices: '', units: '' }))
    assert.isNull(templateValues({ ...row, units: undefined }))
    assert.deepEqual(templateValues({ ...row, choices: null })!.choices, [])
  })

  test('a listed choice is taken only as InvenTree spells it', () => {
    const grades = recorded('template_create_choices')
    assert.isNull(valueRefusal(grades, 'Military'))
    assert.strictEqual(valueRefusal(grades, 'military'), 'choices')
    assert.strictEqual(valueRefusal(grades, 'Space'), 'choices')
  })

  test('a checkbox takes only the two values InvenTree would not rewrite', () => {
    const checkbox = recorded('template_create_checkbox')
    assert.isNull(valueRefusal(checkbox, 'True'))
    assert.isNull(valueRefusal(checkbox, 'False'))
    for (const value of ['true', '1', 'yes']) {
      assert.strictEqual(valueRefusal(checkbox, value), 'checkbox')
    }
  })

  test('a value with no number is refused by a template with units', () => {
    const volts = recorded('template_create_units')
    assert.strictEqual(volts.units, 'ohm')
    for (const refusal of [valueRefusal, newValueRefusal]) {
      assert.strictEqual(refusal(volts, 'typical'), 'units')
      for (const value of ['5', '4k7', '10 kΩ', '½ ohm']) {
        assert.isNull(refusal(volts, value), value)
      }
      const listed = { ...volts, choices: ['Low', '10'] }
      assert.strictEqual(refusal(listed, 'High'), 'choices')
      assert.strictEqual(refusal(listed, 'Low'), 'units')
      assert.isNull(refusal(listed, '10'))
    }
  })

  test('a new checkbox takes any word InvenTree reads, and no other', () => {
    const checkbox = recorded('template_create_checkbox')
    for (const value of ['True', 'yes', 'OFF', '0']) {
      assert.isNull(newValueRefusal(checkbox, value), value)
    }
    assert.strictEqual(newValueRefusal(checkbox, 'maybe'), 'checkbox')
  })

  test('a checkbox holds a word sent for the value InvenTree stored', () => {
    const holds = (data: unknown, sent: string, checkbox = true) =>
      holdsValue({ data, template_detail: { checkbox } }, sent)

    for (const word of ['True', 'Yes', 'on', '1']) {
      assert.isTrue(holds('True', word), word)
      assert.isFalse(holds('False', word), word)
    }
    assert.isTrue(holds('False', 'No'))
    // InvenTree stores `False` for a word it doesn't know.
    assert.isFalse(holds('False', 'maybe'))
    assert.isFalse(holds('True', 'Yes', false))
    assert.isTrue(holds('5 V', '5 V', false))
    assert.isFalse(holdsValue({ data: 'True' }, 'Yes'))
  })

  test('a selection list’s values are the list’s, not the choices beside it', () => {
    const row = { checkbox: false, choices: 'Low', units: '', selectionlist: 4 }
    const listed = templateValues(row)!
    assert.strictEqual(listed.selectionList, '4')
    assert.strictEqual(valueRefusal(listed, 'Military'), 'selection_list')
    assert.isNull(newValueRefusal(listed, 'Military'))
    for (const selectionlist of ['Grades', 0, -4, 1.5]) {
      assert.isNull(templateValues({ ...row, selectionlist }))
    }
  })

  test('says which records a unique value must differ from', () => {
    const row = { checkbox: false, choices: '', units: '', selectionlist: null }
    const kinds = [undefined, 0, 1, 2].map((unique) => templateValues({ ...row, unique })?.unique)
    assert.deepEqual(kinds, ['none', 'none', 'parts', 'all'])
    assert.isNull(templateValues({ ...row, unique: 3 }))
    assert.isNull(templateValues({ ...row, unique: null }))
  })

  test('two values are the same in any case, but a number with units only as a number', () => {
    const text = { units: null }
    assert.isTrue(sameUniqueValue(text, 'ab-1', 'AB-1'))
    assert.isTrue(sameUniqueValue(text, '5 µm', '5 μM'), 'both micro signs have one capital')
    assert.isFalse(sameUniqueValue(text, '1', '1.0'))
    assert.isFalse(sameUniqueValue(text, 'ß', 'SS'))
    assert.isFalse(sameUniqueValue(text, 'A 1', 'A  1'))
    const ohms = { units: 'ohm' }
    assert.isTrue(sameUniqueValue(ohms, '1', '1.0'))
    assert.isTrue(sameUniqueValue(ohms, '1 k', '1 k'))
    assert.isFalse(sameUniqueValue(ohms, '1 m', '1 M'))
    assert.isTrue(sameUniqueValue(ohms, '1 k', '1.0k'))
    assert.isTrue(sameUniqueValue(ohms, '1', '1.0 ohm'), 'its own units needn’t be written')
    assert.isTrue(sameUniqueValue(ohms, '.5', '5e-1'))
    assert.isFalse(sameUniqueValue(ohms, '1 k', '1'))
    assert.isFalse(sameUniqueValue(ohms, '1 ohm', '1 Ω'), 'left to InvenTree')
    assert.isTrue(sameUniqueValue(ohms, '100000000', '100000000.01'), 'within a billionth')
    assert.isTrue(sameUniqueValue(ohms, '1.000000001', '1'), 'the range includes its ends')
    assert.isFalse(sameUniqueValue(ohms, '100000000', '100000001'))
    assert.isFalse(sameUniqueValue(ohms, 'k', 'K'))
  })

  test('a search holds only what InvenTree looks for as it is', () => {
    const text = { units: null }
    assert.strictEqual(valueSearch(text, 'A-1, "B" \\ 2'), 'A-1 B 2')
    assert.strictEqual(valueSearch(text, '", "'), '')
    assert.strictEqual(valueSearch(text, '𝄞'.repeat(256)), '𝄞'.repeat(100))
    assert.strictEqual(valueSearch(text, '1.0'), '1.0')
    assert.strictEqual(valueSearch({ units: 'V' }, '0.5'), '', 'it can be stored as 5e-1')
  })

  test('text InvenTree would change or refuse is not stored exactly', () => {
    const plain = recorded('template_create_plain')
    assert.isNull(valueRefusal(plain, '4.7 kΩ < 5 kΩ'))
    for (const value of ['', ' 5 V', '5 V ', '5\u00a0V', 'a\u200eb', '<b>5 V</b>', '5&nbsp;V']) {
      assert.isFalse(storesExactly(value))
      assert.strictEqual(valueRefusal(plain, value), 'text')
    }
  })

  test('a new value is what a fill may be, and an old one anything InvenTree holds', () => {
    assert.isTrue(validChangedValue('Ω'.repeat(256)))
    assert.isFalse(validChangedValue('Ω'.repeat(257)))
    assert.isFalse(validChangedValue('5 V '))
    assert.isTrue(populatedValue(' odd  spacing kept '))
    assert.isTrue(populatedValue('x'.repeat(500)))
    assert.isFalse(populatedValue('\n'))
    assert.isFalse(populatedValue('x'.repeat(501)))
  })
})
