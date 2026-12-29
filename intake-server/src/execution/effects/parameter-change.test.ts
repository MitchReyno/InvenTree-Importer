import { assert, describe, test } from 'vitest'
import { parameterChange } from '#test/support/existing-part-changes.ts'
import {
  changedParameter,
  parameterChangeFinding,
  partLockFinding,
  templateFinding,
} from './parameter-change.ts'

const change = parameterChange()
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
const row = (fields: object = {}) => ({
  pk: Number(change.expected.row),
  template: Number(change.template),
  model_type: 'part.part',
  model_id: Number(change.part),
  data: change.expected.data,
  ...fields,
})
const list = (rows: unknown[], count = rows.length) => bytes({ count, results: rows })

describe('parameter-change', () => {
  test('the value must be exactly the one reviewed, on the row reviewed', () => {
    const other = row({ pk: 9, template: 9, data: 'x' })
    const finding = (reply: Buffer) => parameterChangeFinding(change, reply)
    assert.strictEqual(finding(list([other, row()])), 'held')
    assert.strictEqual(finding(list([row({ data: '10 kΩ ' })])), 'existing_value_changed')
    assert.strictEqual(finding(list([row({ data: '' })])), 'existing_value_changed')
    // Already the wanted value: someone else set it, so it isn't this run's.
    assert.strictEqual(finding(list([row({ data: change.value })])), 'existing_value_changed')
    assert.strictEqual(finding(list([other])), 'parameter_missing')
    assert.strictEqual(finding(list([row({ template: 9 })])), 'parameter_missing')
  })

  test('a short list shows a change, but never that a value held or went', () => {
    const finding = (reply: Buffer) => parameterChangeFinding(change, reply)
    assert.strictEqual(finding(list([row({ data: 'x' })], 101)), 'existing_value_changed')
    assert.strictEqual(finding(list([row()], 101)), 'unknown')
    assert.strictEqual(finding(list([], 101)), 'unknown')
    assert.strictEqual(finding(list([row({ model_id: 1 })])), 'unknown', 'another Part’s row')
    assert.strictEqual(finding(Buffer.from('nope')), 'unknown')
  })

  test('a lock counts only when the Part’s detail says it', () => {
    assert.strictEqual(partLockFinding({ locked: true }), 'part_locked')
    assert.strictEqual(partLockFinding({ locked: false }), 'held')
    assert.strictEqual(partLockFinding({}), 'unknown')
  })

  test('the template must still take the value as it is', () => {
    const template = { pk: Number(change.template), checkbox: false, choices: '', units: '' }
    const finding = (fields: object, status = 200) =>
      templateFinding(change, status, bytes({ ...template, selectionlist: null, ...fields }))
    assert.strictEqual(finding({}), 'held')
    assert.strictEqual(finding({ choices: `1 kΩ, ${change.value}` }), 'held')
    assert.strictEqual(finding({ choices: '1 kΩ' }), 'parameter_value_refused')
    assert.strictEqual(finding({ checkbox: true }), 'parameter_value_refused')
    assert.strictEqual(finding({ units: 'ohm' }), 'held')
    assert.strictEqual(finding({ pk: 9 }), 'unknown')
    assert.strictEqual(finding({}, 500), 'unknown')
    const gone = bytes({ detail: 'No ParameterTemplate matches the given query.' })
    assert.strictEqual(templateFinding(change, 404, gone), 'gone')
    assert.strictEqual(templateFinding(change, 404, bytes({})), 'unknown')
  })

  test('names the row a conflict was recorded on', () => {
    assert.strictEqual(changedParameter(change, list([row({ data: 'x' })]))?.data, 'x')
    assert.isNull(changedParameter(change, list([])))
  })
})
