import { assert, describe, test } from 'vitest'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import {
  holdsValue,
  populatedValue,
  storesExactly,
  templateValues,
  validChangedValue,
  valueRefusal,
} from './parameter-values.ts'

describe('parameter-values', () => {
  const recorded = (name: string) =>
    templateValues(caseNamed(name).response.body as Record<string, unknown>)!

  test('reads a recorded template rules', () => {
    assert.deepEqual(recorded('template_create_choices'), {
      checkbox: false,
      choices: ['Commercial', 'Industrial', 'Military'],
      selectionList: false,
    })
    assert.isTrue(recorded('template_create_checkbox').checkbox)
    assert.deepEqual(recorded('template_create_plain').choices, [])
  })

  test('a template that does not state its rules has none to check', () => {
    const row = { checkbox: false, choices: '', selectionlist: null }
    assert.isNotNull(templateValues(row))
    assert.isNull(templateValues({ ...row, checkbox: 'false' }))
    assert.isNull(templateValues({ ...row, choices: 3 }))
    assert.isNull(templateValues({ checkbox: false, choices: '' }))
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

  test('a selection list cannot be checked, whatever the value', () => {
    const listed = templateValues({ checkbox: false, choices: '', selectionlist: 4 })!
    assert.strictEqual(valueRefusal(listed, 'Military'), 'selection_list')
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
